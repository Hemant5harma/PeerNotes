import {
  EditorSelection,
  Facet,
  StateEffect,
  StateField,
  Transaction,
  type EditorState,
  type Extension,
  type StateEffectType,
  type TransactionSpec
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type KeyBinding,
  type ViewUpdate
} from '@codemirror/view'
import type { Range } from '@codemirror/state'
import { isolateHistory } from '@codemirror/commands'
import { ySyncFacet } from 'y-codemirror.next'
import type { UndoManager } from 'yjs'
import { insideCode } from './autoformat.ts'
import { escapeLinkLabel, htmlToMarkdown, markdownDestination } from './html-to-markdown.ts'

/** A host-provided image, ready for scaling and upload. */
export interface ImageFile {
  name: string
  mime: string
  base64: string
  width: number
  height: number
  photoIndex?: number
  photoCount?: number
}

/** Host callback: receive an image, persist it, return the attachment hash. */
export type InsertImageCallback = (file: ImageFile) => Promise<string>

/** Host callback for non-image files. Return null when storage fails. */
export type InsertAttachmentCallback = (file: File) => Promise<string | null>

/** Options for {@link imagePasteAndDrop}. */
export interface PasteOptions {
  onInsertImage?: InsertImageCallback
  onInsertAttachment?: InsertAttachmentCallback
  originalImages?: boolean
  undoManager?: UndoManager
  onPendingChange?: () => void
}

// ---------------------------------------------------------------------------
// State: pending uploads and original-images setting
// ---------------------------------------------------------------------------

type ImageInput = ImageFile | (() => Promise<ImageFile>)

interface PendingUpload {
  input: ImageInput
  from: number
  to: number
  status: 'uploading' | 'error' | 'oversized'
}

const addPendingEffect = StateEffect.define<{ uuid: string; input: ImageInput; from: number; to: number }>()
const setPendingStatusEffect = StateEffect.define<{ uuid: string; status: 'error' | 'oversized' }>()
const retryPendingEffect = StateEffect.define<string>()
export const removePendingEffect = StateEffect.define<string>()

export const setOriginalImagesEffect: StateEffectType<boolean> = StateEffect.define<boolean>()

const originalImagesInit = Facet.define<boolean, boolean>({ combine: (vals) => vals.some(Boolean) })

const originalImagesField = StateField.define<boolean>({
  create: (state) => state.facet(originalImagesInit),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setOriginalImagesEffect)) return e.value
    return value
  }
})

const pendingImagesField = StateField.define<Map<string, PendingUpload>>({
  create: () => new Map(),
  update(value, tr) {
    let next: Map<string, PendingUpload> | null = null
    const ensure = (): Map<string, PendingUpload> => (next ??= new Map(value))
    if (tr.docChanged) {
      for (const [uuid, upload] of value) {
        const from = tr.changes.mapPos(upload.from, 1)
        const to = tr.changes.mapPos(upload.to, -1)
        if (to - from !== upload.to - upload.from || tr.newDoc.sliceString(from, to) !== pendingPlaceholder(uuid)) {
          ensure().delete(uuid)
        } else if (from !== upload.from) {
          ensure().set(uuid, { ...upload, from, to })
        }
      }
    }
    for (const e of tr.effects) {
      if (e.is(addPendingEffect)) {
        ensure().set(e.value.uuid, { ...e.value, status: 'uploading' })
      } else if (e.is(setPendingStatusEffect)) {
        const existing = (next ?? value).get(e.value.uuid)
        if (existing) ensure().set(e.value.uuid, { ...existing, status: e.value.status })
      } else if (e.is(retryPendingEffect)) {
        const uuid = e.value
        const existing = (next ?? value).get(uuid)
        if (existing?.status === 'error') {
          ensure().set(uuid, { ...existing, status: 'uploading' })
        }
      } else if (e.is(removePendingEffect)) {
        ensure().delete(e.value)
      }
    }
    return next ?? value
  }
})

const undoManagerFacet = Facet.define<UndoManager, UndoManager | undefined>({
  combine: (values) => values[0]
})

const startPasteEffect = StateEffect.define<{ id: symbol; pos: number }>()
const endPasteEffect = StateEffect.define<symbol>()
const pastePositions = StateField.define<Map<symbol, number>>({
  create: () => new Map(),
  update(value, tr) {
    if (!value.size && !tr.effects.some((e) => e.is(startPasteEffect))) return value
    const next = tr.docChanged
      ? new Map(Array.from(value, ([id, pos]) => [id, tr.changes.mapPos(pos, 1)]))
      : new Map(value)
    for (const e of tr.effects) {
      if (e.is(startPasteEffect)) next.set(e.value.id, e.value.pos)
      if (e.is(endPasteEffect)) next.delete(e.value)
    }
    return next
  }
})

const insertAttachmentCallback = Facet.define<InsertAttachmentCallback, InsertAttachmentCallback | undefined>({
  combine: (values) => values[0]
})

const insertImageCallbackFacet = Facet.define<InsertImageCallback | null, InsertImageCallback | null>({
  combine: (vals) => vals.find((v) => v != null) ?? null
})

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

/** The placeholder markdown for a pending image upload. */
export function pendingPlaceholder(uuid: string): string {
  return `![Uploading…](pending:${uuid})`
}

/** Escape a string for use inside a RegExp. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** File name → Markdown image alt text (strip extension, strip brackets). */
export function imageAlt(name: string): string {
  const base = name.replace(/\.[^.]+$/, '').trim()
  return (base || 'Image').replace(/[\[\]\n\r]/g, '').slice(0, 200) || 'Image'
}

/**
 * Build one undoable replacement for every `![Uploading…](pending:<uuid>)`
 * occurrence, swapping it for `![<name>](attachment:<hash>)`.
 * The name (file name without extension, or "Image") is preserved as alt text.
 */
export function replacePendingWithAttachment(
  doc: string,
  uuid: string,
  hash: string,
  name: string
): { from: number; to: number; insert: string }[] {
  const re = new RegExp(String.raw`!\[Uploading…\]\(pending:${escapeRegExp(uuid)}\)`, 'g')
  const changes: { from: number; to: number; insert: string }[] = []
  const insert = `![${imageAlt(name)}](attachment:${hash})`
  let match: RegExpExecArray | null
  while ((match = re.exec(doc)) !== null) {
    changes.push({ from: match.index, to: match.index + match[0].length, insert })
  }
  return changes
}

/** Decide whether to copy or scale an image before uploading. */
export function scalePlan(
  width: number,
  height: number,
  mime: string,
  keepOriginal: boolean
): {
  action: 'copy' | 'scale'
  targetWidth: number
  targetHeight: number
  targetMime: string
} {
  const longSide = Math.max(width, height)
  const wantOriginal = keepOriginal || mime === 'image/gif' || longSide <= 2560
  const targetMime = mime === 'image/webp' ? 'image/webp' : 'image/jpeg'
  if (wantOriginal) {
    return { action: 'copy', targetWidth: width, targetHeight: height, targetMime }
  }
  const ratio = 2560 / longSide
  return {
    action: 'scale',
    targetWidth: Math.max(1, Math.round(width * ratio)),
    targetHeight: Math.max(1, Math.round(height * ratio)),
    targetMime
  }
}

// ---------------------------------------------------------------------------
// File extraction from clipboard / drag-and-drop
// ---------------------------------------------------------------------------

interface TransferItemLike {
  kind: string
  type: string
  getAsFile?: () => File | null
}

interface TransferSource {
  items?: (Iterable<TransferItemLike> | ArrayLike<TransferItemLike>) | undefined
  files?: (Iterable<{ type: string }> | ArrayLike<{ type: string }>) | undefined
}

const MAX_UPLOAD_FILES = 10

/** Collect image files from a DataTransfer / ClipboardEvent source. */
export function extractImageFiles(source: TransferSource, limit = MAX_UPLOAD_FILES): { type: string }[] {
  const files: { type: string }[] = []
  if (source.items) {
    for (const item of Array.from(source.items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile?.()
        if (file) files.push(file)
        else files.push(item as unknown as { type: string })
      }
    }
  }
  if (files.length === 0 && source.files) {
    for (const file of Array.from(source.files)) {
      if (file.type.startsWith('image/')) files.push(file)
    }
  }
  return files.slice(0, limit)
}

function transferFiles(data: DataTransfer | null, attachments: boolean): { type: string }[] {
  if (!data) return []
  if (!attachments) return extractImageFiles(data)
  const files = Array.from(data.files)
  if (files.length) return files.slice(0, MAX_UPLOAD_FILES)
  return Array.from(data.items)
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((file) => file !== null)
    .slice(0, MAX_UPLOAD_FILES)
}

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${(((bytes[6] ?? 0) & 0x3f) | 0x80).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function readFileAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result ?? '')
      const idx = result.indexOf(',')
      resolve(idx >= 0 ? result.slice(idx + 1) : result)
    }
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

async function imageDimensions(file: File, base64: string): Promise<{ width: number; height: number }> {
  if (typeof createImageBitmap !== 'undefined') {
    try {
      const bitmap = await createImageBitmap(file)
      return { width: bitmap.width, height: bitmap.height }
    } catch {
      // fall through
    }
  }
  return new Promise((resolve, reject) => {
    const img = document.createElement('img')
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
    img.onerror = reject
    img.src = `data:${file.type || 'image/png'};base64,${base64}`
  })
}

/** Read a browser File into the shape the editor's image path expects (base64 + dimensions). */
export async function fileToImageFile(file: File): Promise<ImageFile> {
  const base64 = await readFileAsBase64(file)
  const { width, height } = await imageDimensions(file, base64)
  return {
    name: file.name,
    mime: file.type || 'image/png',
    base64,
    width,
    height
  }
}

// ---------------------------------------------------------------------------
// Scaling and encoding
// ---------------------------------------------------------------------------

function base64ToUint8Array(base64: string): Uint8Array {
  const normalized = base64.replace(/\s/g, '')
  const binary = atob(normalized)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

async function decodeImage(file: ImageFile): Promise<ImageBitmap | HTMLImageElement> {
  const bytes = base64ToUint8Array(file.base64)
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: file.mime })
  if (typeof createImageBitmap !== 'undefined') {
    try {
      return await createImageBitmap(blob)
    } catch {
      // fall through to image element
    }
  }
  return new Promise((resolve, reject) => {
    const img = document.createElement('img')
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = `data:${file.mime};base64,${file.base64}`
  })
}

function createCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

async function exportCanvas(canvas: HTMLCanvasElement | OffscreenCanvas, mime: string, quality: number): Promise<Blob> {
  if (canvas instanceof OffscreenCanvas) return canvas.convertToBlob({ type: mime, quality })
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Canvas encoding failed'))), mime, quality)
  })
}

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result ?? '')
      const idx = result.indexOf(',')
      resolve(idx >= 0 ? result.slice(idx + 1) : result)
    }
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

const OVERSIZED_MARKER = 'OVERSIZED'
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
const MAX_IMAGE_BASE64_LEN = Math.ceil(MAX_ATTACHMENT_BYTES * (4 / 3))

async function scaleImage(file: ImageFile, keepOriginal: boolean): Promise<ImageFile> {
  const plan = scalePlan(file.width, file.height, file.mime, keepOriginal)
  if (plan.action === 'copy') return file
  const source = await decodeImage(file)
  try {
    const canvas = createCanvas(plan.targetWidth, plan.targetHeight)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Could not get canvas context')
    ctx.drawImage(source as unknown as CanvasImageSource, 0, 0, plan.targetWidth, plan.targetHeight)
    const blob = await exportCanvas(canvas, plan.targetMime, 0.85)
    const base64 = await blobToBase64(blob)
    if (base64.length > MAX_IMAGE_BASE64_LEN) throw new Error(OVERSIZED_MARKER)
    return { ...file, mime: plan.targetMime, base64, width: plan.targetWidth, height: plan.targetHeight }
  } finally {
    if ('close' in source && typeof (source as { close?: () => void }).close === 'function') {
      ;(source as { close: () => void }).close()
    }
  }
}

// ---------------------------------------------------------------------------
// Placeholder insertion / replacement
// ---------------------------------------------------------------------------

/** Clamp an insert position into `[0, docLength]` (stale drop positions, NaN). */
export function clampPos(pos: number, docLength: number): number {
  if (!Number.isFinite(pos)) return 0
  return Math.min(Math.max(Math.trunc(pos), 0), Math.max(0, docLength))
}

export function hasPendingUploads(state: EditorState): boolean {
  return (
    state.field(pastePositions).size > 0 ||
    [...state.field(pendingImagesField).values()].some((upload) => upload.status === 'uploading')
  )
}

/** Pending-upload status per uuid (for tests and hosts). */
export function pendingStatuses(state: EditorState): Map<string, PendingUpload['status']> {
  const out = new Map<string, PendingUpload['status']>()
  for (const [uuid, item] of state.field(pendingImagesField)) out.set(uuid, item.status)
  return out
}

function insertUploads(view: EditorView, files: (ImageInput | string)[], pos?: number): void {
  if (view.state.readOnly || files.length === 0) return
  const { state } = view
  const insertAt = clampPos(pos ?? state.selection.main.head, state.doc.length)
  let to = insertAt
  const markers: string[] = []
  const effects = files.flatMap((input) => {
    if (typeof input === 'string') {
      markers.push(input)
      to += input.length
      return []
    }
    const uuid = generateUuid()
    const marker = pendingPlaceholder(uuid)
    const from = to
    to += marker.length
    markers.push(marker)
    const add = addPendingEffect.of({ uuid, input, from, to })
    return typeof input === 'function' || !input.base64
      ? [add, setPendingStatusEffect.of({ uuid, status: 'error' })]
      : [add]
  })
  dispatchUploadEdit(view, {
    changes: { from: insertAt, insert: markers.join('') },
    selection: insertAt === state.selection.main.head ? { anchor: to } : undefined,
    effects,
    userEvent: 'input.paste'
  })
}

function dispatchUploadEdit(view: EditorView, spec: TransactionSpec): void {
  const undo = view.state.facet(undoManagerFacet)
  undo?.stopCapturing()
  view.dispatch({ ...spec, annotations: isolateHistory.of('full') })
  undo?.stopCapturing()
}

function replacePlaceholder(view: EditorView, uuid: string, hash: string, pending: PendingUpload, name: string): void {
  const { state } = view
  const { from, to } = pending
  const prefix = from === state.doc.lineAt(from).from ? '' : '\n'
  const suffix = to === state.doc.lineAt(to).to ? '' : '\n'
  const insert = `${prefix}![${imageAlt(name)}](attachment:${hash})${suffix}`
  const selection = state.selection.map(state.changes({ from, to, insert }))

  // Record only the attachment insertion. Undoing a replacement would restore
  // the upload marker after its file and upload state have been discarded.
  const undo = state.facet(undoManagerFacet)
  const origin = state.facet(ySyncFacet)
  const trackedUndo = origin && undo?.trackedOrigins.has(origin) ? undo : undefined
  trackedUndo?.removeTrackedOrigin(origin)
  try {
    view.dispatch({
      changes: { from, to },
      effects: removePendingEffect.of(uuid),
      annotations: Transaction.addToHistory.of(false)
    })
  } finally {
    trackedUndo?.addTrackedOrigin(origin)
  }
  dispatchUploadEdit(view, { changes: { from, insert }, selection })
}

async function processImageFile(view: EditorView, uuid: string, input: ImageInput): Promise<void> {
  if ((view as unknown as { destroyed?: boolean }).destroyed || !view.state.field(pendingImagesField).has(uuid)) return
  try {
    if (view.state.readOnly) throw new Error('Editor is read-only')
    const file = typeof input === 'function' ? await input() : input
    if (!file.base64) throw new Error('Image could not be read')
    const keepOriginal = view.state.field(originalImagesField)
    const scaled = await scaleImage(file, keepOriginal)
    if ((view as unknown as { destroyed?: boolean }).destroyed || !view.state.field(pendingImagesField).has(uuid))
      return
    if (view.state.readOnly) throw new Error('Editor is read-only')
    if (scaled.base64.length > MAX_IMAGE_BASE64_LEN) throw new Error(OVERSIZED_MARKER)
    const callback = view.state.facet(insertImageCallbackFacet)
    if (!callback) throw new Error('No onInsertImage callback configured')
    const hash = await callback(scaled)
    if ((view as unknown as { destroyed?: boolean }).destroyed) return
    const pending = view.state.field(pendingImagesField).get(uuid)
    if (!pending) return
    if (view.state.readOnly) throw new Error('Editor is read-only')
    replacePlaceholder(view, uuid, hash, pending, file.name)
  } catch (err) {
    if ((view as unknown as { destroyed?: boolean }).destroyed) return
    const oversized = err instanceof Error && err.message === OVERSIZED_MARKER
    try {
      view.dispatch({ effects: setPendingStatusEffect.of({ uuid, status: oversized ? 'oversized' : 'error' }) })
    } catch {
      // view is unusable; nothing left to report to
    }
  }
}

/** Insert a host-provided image through the same pending/scaling/upload path. */
export function insertImageFile(view: EditorView, file: ImageFile): void {
  insertUploads(view, [file])
}

// ---------------------------------------------------------------------------
// Widget rendering retry chips
// ---------------------------------------------------------------------------

export const UPLOAD_ERROR_TEXT = "Couldn't add image · Try again"
export const UPLOAD_OVERSIZED_TEXT = 'Image too large (max 25 MB)'
export const INTERRUPTED_UPLOAD_TEXT = "Image didn't finish uploading"

export function retryPendingImage(view: EditorView, uuid: string): void {
  if (!view.state.readOnly) view.dispatch({ effects: retryPendingEffect.of(uuid) })
}

export function removePendingImage(view: EditorView, uuid: string): boolean {
  if (view.state.readOnly) return false
  const changes = findPendingRanges(view.state.doc, 0, view.state.doc.length).filter((match) => match.uuid === uuid)
  if (!changes.length) return false
  view.dispatch({ changes, userEvent: 'delete.upload' })
  return true
}

class PendingImageWidget extends WidgetType {
  readonly uuid: string
  readonly status: PendingUpload['status'] | 'interrupted'
  readonly readOnly: boolean
  private readonly photo?: ImageFile

  constructor(uuid: string, status: PendingImageWidget['status'], readOnly: boolean, photo?: ImageFile) {
    super()
    this.uuid = uuid
    this.status = status
    this.readOnly = readOnly
    this.photo = photo
  }

  eq(other: PendingImageWidget): boolean {
    return (
      other.uuid === this.uuid &&
      other.status === this.status &&
      other.readOnly === this.readOnly &&
      other.photo === this.photo
    )
  }

  toDOM(view: EditorView, focus = () => view.focus()): HTMLElement {
    if (this.photo) return this.photoCard(view, this.photo, focus)
    if (this.status === 'interrupted') {
      const el = document.createElement(this.readOnly ? 'span' : 'button')
      el.className = 'peernotes-image-upload-error'
      el.textContent = this.readOnly ? INTERRUPTED_UPLOAD_TEXT : `${INTERRUPTED_UPLOAD_TEXT} · Remove`
      if (!this.readOnly) el.setAttribute('type', 'button')
      if (!this.readOnly) {
        el.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          removePendingImage(view, this.uuid)
        })
      }
      return el
    }
    if (this.status === 'oversized') {
      const el = document.createElement('span')
      el.className = 'peernotes-image-upload-error peernotes-image-upload-error-oversized'
      el.textContent = UPLOAD_OVERSIZED_TEXT
      return el
    }
    if (this.status === 'error') {
      const el = document.createElement(this.readOnly ? 'span' : 'button')
      el.className = 'peernotes-image-upload-error'
      el.textContent = this.readOnly ? "Couldn't add image" : UPLOAD_ERROR_TEXT
      if (!this.readOnly) {
        el.setAttribute('type', 'button')
        el.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          retryPendingImage(view, this.uuid)
        })
      }
      return el
    }
    const el = document.createElement('span')
    el.className = 'peernotes-image-uploading'
    el.textContent = 'Uploading…'
    return el
  }

  private photoCard(view: EditorView, photo: ImageFile, focus: () => void): HTMLElement {
    const card = document.createElement('span')
    card.className = 'pn-photo-upload'
    const thumbnail = document.createElement('img')
    thumbnail.alt = ''
    thumbnail.src = `data:${photo.mime};base64,${photo.base64}`
    card.appendChild(thumbnail)

    const description = `photo ${photo.photoIndex} of ${photo.photoCount}`
    const label = document.createElement('span')
    label.setAttribute('role', 'status')
    label.textContent =
      this.status === 'uploading'
        ? `Uploading ${description}`
        : this.status === 'oversized'
          ? UPLOAD_OVERSIZED_TEXT
          : `Couldn't add ${description}`
    card.appendChild(label)
    if (this.status === 'uploading') {
      const progress = document.createElement('progress')
      progress.setAttribute('aria-label', `Uploading ${description}`)
      card.appendChild(progress)
    } else if (!this.readOnly) {
      const action = (text: string, run: () => void) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = text
        button.setAttribute('aria-label', `${text} ${description}`)
        button.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          focus()
          run()
        })
        card.appendChild(button)
      }
      if (this.status === 'error') action('Retry', () => retryPendingImage(view, this.uuid))
      action('Remove', () => removePendingImage(view, this.uuid))
    }
    return card
  }

  ignoreEvent(event: Event): boolean {
    return event.type === 'mousedown' || event.type === 'click' || event.type === 'touchstart'
  }
}

export function readingPhotoCard(view: EditorView, uuid: string, focus: () => void): HTMLElement | undefined {
  const pending = view.state.field(pendingImagesField).get(uuid)
  const input = pending?.input
  if (pending && typeof input === 'object' && input.photoIndex !== undefined) {
    return new PendingImageWidget(uuid, pending.status, view.state.readOnly, input).toDOM(view, focus)
  }
}

function findPendingRanges(
  doc: { sliceString: (from: number, to: number) => string },
  from: number,
  to: number
): { uuid: string; from: number; to: number }[] {
  const text = doc.sliceString(from, to)
  const re = /!\[Uploading…\]\(pending:([\da-f-]+)\)/gi
  const out: { uuid: string; from: number; to: number }[] = []
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    out.push({ uuid: match[1] as string, from: from + match.index, to: from + match.index + match[0].length })
  }
  return out
}

class PendingImagesPlugin {
  decorations: DecorationSet = Decoration.none

  constructor(view: EditorView) {
    this.updateDecorations(view)
  }

  update(update: ViewUpdate): void {
    const prevPending = update.startState.field(pendingImagesField)
    const nextPending = update.state.field(pendingImagesField)
    if (
      update.docChanged ||
      update.viewportChanged ||
      prevPending !== nextPending ||
      update.startState.readOnly !== update.state.readOnly
    ) {
      this.updateDecorations(update.view)
    }
    for (const [uuid, item] of nextPending) {
      if (item.status === 'uploading' && prevPending.get(uuid)?.status !== 'uploading') {
        queueMicrotask(() => processImageFile(update.view, uuid, item.input))
      }
    }
  }

  private updateDecorations(view: EditorView): void {
    const pending = view.state.field(pendingImagesField)
    const ranges: Range<Decoration>[] = []
    for (const { from, to } of view.visibleRanges) {
      for (const match of findPendingRanges(view.state.doc, from, to)) {
        const item = pending.get(match.uuid)
        const input = item?.input
        const photo = typeof input === 'object' && input.photoIndex !== undefined ? input : undefined
        const widget = new PendingImageWidget(match.uuid, item?.status ?? 'interrupted', view.state.readOnly, photo)
        ranges.push(Decoration.replace({ widget }).range(match.from, match.to))
      }
    }
    this.decorations = Decoration.set(ranges, true)
  }
}

const pendingImagesPlugin = ViewPlugin.fromClass(PendingImagesPlugin, {
  decorations: (p) => p.decorations,
  provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.decorations ?? Decoration.none)
})

// ---------------------------------------------------------------------------
// Public extension
// ---------------------------------------------------------------------------

const plainPasteTimers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>()

export const plainPasteKeymap: KeyBinding[] = [
  {
    key: 'Mod-Shift-v',
    run(view) {
      // Chromium provides the clipboard data through its native paste shortcut.
      clearTimeout(plainPasteTimers.get(view))
      plainPasteTimers.set(
        view,
        setTimeout(() => plainPasteTimers.delete(view), 1000)
      )
      return false
    }
  }
]

function singlePastedUrl(text: string): string | null {
  const url = text.trim()
  if (!/^https?:\/\/[^/\s?#]+(?:[/?#][^\r\n\t]*)?$/i.test(url) || /\shttps?:\/\//i.test(url)) return null
  try {
    new URL(url)
    return url
  } catch {
    return null
  }
}

export function smartPaste(undo: UndoManager): Extension {
  return [
    EditorView.domEventHandlers({
      paste(event, view) {
        const timer = plainPasteTimers.get(view)
        clearTimeout(timer)
        plainPasteTimers.delete(view)
        const data = event.clipboardData
        if (view.state.readOnly) return true
        if (!data) return false
        const text = data.getData('text/plain')
        const html = data.getData('text/html')
        const url = timer === undefined ? singlePastedUrl(text) : null
        const { state } = view
        const files = state.facet(insertAttachmentCallback) ? transferFiles(data, true) : undefined
        if (timer === undefined && files?.some((file) => !file.type.startsWith('image/'))) return false

        // Keep CodeMirror's linewise and multi-cursor behavior for plain text.
        if (
          !html &&
          (!url || state.selection.ranges.every((range) => range.empty)) &&
          (timer === undefined || (files ?? extractImageFiles(data)).length === 0)
        ) {
          if (text || data.getData('text/uri-list')) undo.stopCapturing()
          return false
        }

        const code = new Set(
          state.selection.ranges.filter(
            (range) =>
              timer === undefined &&
              (html || url) &&
              (insideCode(state, range.from, false) || insideCode(state, range.to, false))
          )
        )
        let markdown = ''
        if (
          html &&
          timer === undefined &&
          state.selection.ranges.some((range) => !code.has(range) && (!url || range.empty))
        ) {
          try {
            markdown = htmlToMarkdown(html, view.dom.ownerDocument)
          } catch {
            // A clipboard fragment that cannot be converted still has a plain-text fallback.
          }
        }
        if (!text && !markdown) return true
        const block =
          markdown.includes('\n\n') || /^(?:#{1,6} |(?:-|\d{1,9}\.) |>+|---$|\|.*\||`{3,}[^`]*$)/m.test(markdown)
        const replacement = state.changeByRange((range) => {
          const inCode = code.has(range)
          if (inCode && !text) return { range }
          let content = inCode ? text : markdown || text
          if (!inCode && url && !range.empty) {
            content = `[${escapeLinkLabel(state.sliceDoc(range.from, range.to))}](${markdownDestination(url)})`
          } else if (!inCode && block) {
            if (range.from > state.doc.lineAt(range.from).from) content = '\n\n' + content
            if (range.to < state.doc.lineAt(range.to).to) content += '\n\n'
          }
          const insert = state.toText(content)
          return {
            changes: { from: range.from, to: range.to, insert },
            range: EditorSelection.cursor(range.from + insert.length, -1)
          }
        })
        undo.stopCapturing()
        view.dispatch({
          ...replacement,
          annotations: isolateHistory.of('full'),
          userEvent: 'input.paste',
          scrollIntoView: true
        })
        return true
      }
    }),
    EditorView.updateListener.of(({ docChanged, transactions }) => {
      // Update listeners run after yCollab has applied the CodeMirror transaction.
      if (docChanged && transactions.some((tr) => tr.isUserEvent('input.paste'))) undo.stopCapturing()
    })
  ]
}

export async function handlePastedFiles(
  view: EditorView,
  rawFiles: { type: string }[],
  pos?: number,
  convert: (file: File) => Promise<ImageFile> = fileToImageFile
): Promise<void> {
  if (view.state.readOnly) return
  const id = Symbol()
  const start = clampPos(pos ?? view.state.selection.main.head, view.state.doc.length)
  view.dispatch({ effects: startPasteEffect.of({ id, pos: start }) })
  const storeAttachment = view.state.facet(insertAttachmentCallback)
  const uploads: (ImageInput | string)[] = []
  try {
    for (const raw of rawFiles) {
      if (view.state.readOnly || (view as unknown as { destroyed?: boolean }).destroyed) break
      if (!(raw instanceof File)) continue
      if (storeAttachment && !raw.type.startsWith('image/')) {
        try {
          const hash = await storeAttachment(raw)
          if (hash) uploads.push(`[${escapeLinkLabel(raw.name)}](attachment:${hash})`)
        } catch {
          // The host reports upload errors. Keep processing the rest of the drop.
        }
      } else {
        try {
          uploads.push(await convert(raw))
        } catch {
          uploads.push(() => convert(raw))
        }
      }
    }
    if (!(view as unknown as { destroyed?: boolean }).destroyed) {
      insertUploads(view, uploads, view.state.field(pastePositions).get(id))
    }
  } finally {
    if (!(view as unknown as { destroyed?: boolean }).destroyed) view.dispatch({ effects: endPasteEffect.of(id) })
  }
}

/**
 * Handles transferred images and, when the host supports them, other files.
 * Text transfers fall through to CodeMirror.
 */
export function imagePasteAndDrop(options: PasteOptions = {}): Extension {
  return [
    originalImagesInit.of(options.originalImages === true),
    originalImagesField,
    insertImageCallbackFacet.of(options.onInsertImage ?? null),
    ...(options.onInsertAttachment ? [insertAttachmentCallback.of(options.onInsertAttachment)] : []),
    pendingImagesField,
    pastePositions,
    ...(options.undoManager ? [undoManagerFacet.of(options.undoManager)] : []),
    pendingImagesPlugin,
    EditorView.updateListener.of(({ startState, state }) => {
      if (startState.field(pendingImagesField) !== state.field(pendingImagesField)) options.onPendingChange?.()
    }),
    EditorView.domEventHandlers({
      paste(event, view) {
        const files = transferFiles(event.clipboardData, Boolean(options.onInsertAttachment))
        if (files.length === 0) return false
        event.preventDefault()
        handlePastedFiles(view, files).catch(() => {})
        return true
      },
      dragover(event, view) {
        if (!options.onInsertAttachment || view.state.readOnly || !event.dataTransfer?.types.includes('Files')) {
          return false
        }
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        return true
      },
      drop(event, view) {
        const files = transferFiles(event.dataTransfer, Boolean(options.onInsertAttachment))
        if (files.length === 0) return false
        event.preventDefault()
        const coords = { x: event.clientX, y: event.clientY }
        const pos = view.posAtCoords(coords) ?? (options.onInsertAttachment ? view.posAtCoords(coords, false) : null)
        handlePastedFiles(view, files, pos ?? undefined).catch(() => {})
        return true
      }
    })
  ]
}
