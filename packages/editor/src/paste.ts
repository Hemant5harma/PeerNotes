import {
  Facet,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type StateEffectType
} from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import type { Range } from '@codemirror/state'

/** A host-provided image, ready for scaling and upload. */
export interface ImageFile {
  name: string
  mime: string
  base64: string
  width: number
  height: number
}

/** Host callback: receive an image, persist it, return the attachment hash. */
export type InsertImageCallback = (file: ImageFile) => Promise<string>

/** Options for {@link imagePasteAndDrop}. */
export interface PasteOptions {
  onInsertImage?: InsertImageCallback
  originalImages?: boolean
}

// ---------------------------------------------------------------------------
// State: pending uploads and original-images setting
// ---------------------------------------------------------------------------

interface PendingUpload {
  file: ImageFile
  status: 'uploading' | 'error' | 'oversized'
}

const addPendingEffect = StateEffect.define<{ uuid: string; file: ImageFile }>()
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
    for (const e of tr.effects) {
      if (e.is(addPendingEffect)) {
        ensure().set(e.value.uuid, { file: e.value.file, status: 'uploading' })
      } else if (e.is(setPendingStatusEffect)) {
        const existing = (next ?? value).get(e.value.uuid)
        if (existing) ensure().set(e.value.uuid, { ...existing, status: e.value.status })
      } else if (e.is(retryPendingEffect)) {
        const uuid = e.value
        const existing = (next ?? value).get(uuid)
        if (existing && existing.status !== 'oversized') ensure().set(uuid, { ...existing, status: 'uploading' })
      } else if (e.is(removePendingEffect)) {
        ensure().delete(e.value)
      }
    }
    return next ?? value
  }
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
const MAX_IMAGE_BASE64_LEN = Math.ceil(25 * 1024 * 1024 * (4 / 3))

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

/** Pending-upload status per uuid (for tests and hosts). */
export function pendingStatuses(state: EditorState): Map<string, PendingUpload['status']> {
  const out = new Map<string, PendingUpload['status']>()
  for (const [uuid, item] of state.field(pendingImagesField)) out.set(uuid, item.status)
  return out
}

function insertPendingImages(view: EditorView, files: ImageFile[], pos?: number, failed: boolean[] = []): string[] {
  const insertAt = clampPos(pos ?? view.state.selection.main.head, view.state.doc.length)
  const line = view.state.doc.lineAt(insertAt)
  const atLineStart = insertAt === line.from
  const atLineEnd = insertAt === line.to
  const uuids = files.map(() => generateUuid())
  const block = uuids.map((uuid) => pendingPlaceholder(uuid)).join('\n')
  const prefix = atLineStart ? '' : '\n'
  const suffix = atLineEnd ? '' : '\n'
  view.dispatch({
    changes: { from: insertAt, to: insertAt, insert: `${prefix}${block}${suffix}` },
    effects: uuids.flatMap((uuid, i) => {
      const add = addPendingEffect.of({ uuid, file: files[i]! })
      return failed[i] ? [add, setPendingStatusEffect.of({ uuid, status: 'error' as const })] : [add]
    }),
    userEvent: 'input.paste'
  })
  return uuids
}

function replacePlaceholder(view: EditorView, uuid: string, hash: string, name: string): void {
  const changes = replacePendingWithAttachment(view.state.doc.toString(), uuid, hash, name)
  if (changes.length) view.dispatch({ changes })
}

async function processImageFile(view: EditorView, uuid: string, file: ImageFile): Promise<void> {
  if ((view as unknown as { destroyed?: boolean }).destroyed) return
  try {
    if (!file.base64) throw new Error('Image could not be read')
    const keepOriginal = view.state.field(originalImagesField)
    const scaled = await scaleImage(file, keepOriginal)
    if (scaled.base64.length > MAX_IMAGE_BASE64_LEN) throw new Error(OVERSIZED_MARKER)
    const callback = view.state.facet(insertImageCallbackFacet)
    if (!callback) throw new Error('No onInsertImage callback configured')
    const hash = await callback(scaled)
    if ((view as unknown as { destroyed?: boolean }).destroyed) return
    replacePlaceholder(view, uuid, hash, file.name)
    view.dispatch({ effects: removePendingEffect.of(uuid) })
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
  insertPendingImages(view, [file])
}

// ---------------------------------------------------------------------------
// Widget rendering retry chips
// ---------------------------------------------------------------------------

export const UPLOAD_ERROR_TEXT = "Couldn't add image · Try again"
export const UPLOAD_OVERSIZED_TEXT = 'Image too large (max 25 MB)'

class PendingImageWidget extends WidgetType {
  readonly uuid: string

  constructor(uuid: string) {
    super()
    this.uuid = uuid
  }

  eq(other: PendingImageWidget): boolean {
    return other.uuid === this.uuid
  }

  toDOM(view: EditorView): HTMLElement {
    const pending = view.state.field(pendingImagesField).get(this.uuid)
    if (pending?.status === 'oversized') {
      const el = document.createElement('span')
      el.className = 'peernotes-image-upload-error peernotes-image-upload-error-oversized'
      el.textContent = UPLOAD_OVERSIZED_TEXT
      return el
    }
    if (pending?.status === 'error') {
      const el = document.createElement('span')
      el.className = 'peernotes-image-upload-error'
      el.textContent = UPLOAD_ERROR_TEXT
      el.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        view.dispatch({ effects: retryPendingEffect.of(this.uuid) })
      })
      return el
    }
    const el = document.createElement('span')
    el.className = 'peernotes-image-uploading'
    el.textContent = 'Uploading…'
    return el
  }

  ignoreEvent(event: Event): boolean {
    return event.type === 'mousedown' || event.type === 'click' || event.type === 'touchstart'
  }
}

function findPendingRanges(
  doc: { sliceString: (from: number, to: number) => string },
  from: number,
  to: number
): { uuid: string; from: number; to: number }[] {
  const text = doc.sliceString(from, to)
  const re = /!\[([^\]]*)\]\(pending:([^)]+)\)/g
  const out: { uuid: string; from: number; to: number }[] = []
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    out.push({ uuid: match[2] as string, from: from + match.index, to: from + match.index + match[0].length })
  }
  return out
}

class PendingImagesPlugin {
  decorations: DecorationSet = Decoration.none

  constructor(view: EditorView) {
    this.updateDecorations(view)
  }

  update(update: ViewUpdate): void {
    const relevantEffect = (e: { is: (t: StateEffectType<unknown>) => boolean }) =>
      e.is(addPendingEffect) || e.is(setPendingStatusEffect) || e.is(retryPendingEffect) || e.is(removePendingEffect)
    if (
      update.docChanged ||
      update.viewportChanged ||
      update.transactions.some((tr) => tr.effects.some(relevantEffect))
    ) {
      this.updateDecorations(update.view)
    }
    const prevPending = update.startState.field(pendingImagesField)
    const nextPending = update.state.field(pendingImagesField)
    for (const [uuid, item] of nextPending) {
      if (item.status === 'uploading' && prevPending.get(uuid)?.status !== 'uploading') {
        queueMicrotask(() => processImageFile(update.view, uuid, item.file))
      }
    }
  }

  private updateDecorations(view: EditorView): void {
    const pending = view.state.field(pendingImagesField)
    const ranges: Range<Decoration>[] = []
    for (const { from, to } of view.visibleRanges) {
      for (const match of findPendingRanges(view.state.doc, from, to)) {
        if (pending.has(match.uuid)) {
          ranges.push(Decoration.replace({ widget: new PendingImageWidget(match.uuid) }).range(match.from, match.to))
        }
      }
    }
    this.decorations = Decoration.set(ranges, true)
  }
}

const pendingImagesPlugin = ViewPlugin.fromClass(PendingImagesPlugin, { decorations: (p) => p.decorations })

// ---------------------------------------------------------------------------
// Public extension
// ---------------------------------------------------------------------------

export async function handlePastedFiles(
  view: EditorView,
  rawFiles: { type: string }[],
  pos?: number,
  convert: (file: File) => Promise<ImageFile> = fileToImageFile
): Promise<void> {
  const imageFiles: ImageFile[] = []
  const failed: boolean[] = []
  for (const raw of rawFiles) {
    if (!(raw instanceof File)) continue
    try {
      imageFiles.push(await convert(raw))
      failed.push(false)
    } catch {
      // Undecodable image: still insert a placeholder, already in the failure state.
      imageFiles.push({ name: raw.name, mime: raw.type || 'image/png', base64: '', width: 0, height: 0 })
      failed.push(true)
    }
  }
  if (imageFiles.length === 0) return
  if ((view as unknown as { destroyed?: boolean }).destroyed) return
  insertPendingImages(view, imageFiles, pos, failed)
}

/**
 * Enables image paste/drop in the editor and wires it to the host's
 * `onInsertImage` callback. Returns `false` when the clipboard/drop data
 * contains no image files, allowing CodeMirror's default handlers to run.
 */
export function imagePasteAndDrop(options: PasteOptions = {}): Extension {
  return [
    originalImagesInit.of(options.originalImages === true),
    originalImagesField,
    insertImageCallbackFacet.of(options.onInsertImage ?? null),
    pendingImagesField,
    pendingImagesPlugin,
    EditorView.domEventHandlers({
      paste(event, view) {
        const files = extractImageFiles(event.clipboardData ?? ({} as TransferSource))
        if (files.length === 0) return false
        event.preventDefault()
        handlePastedFiles(view, files).catch(() => {})
        return true
      },
      drop(event, view) {
        const files = extractImageFiles(event.dataTransfer ?? ({} as TransferSource))
        if (files.length === 0) return false
        event.preventDefault()
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
        handlePastedFiles(view, files, pos ?? undefined).catch(() => {})
        return true
      }
    })
  ]
}
