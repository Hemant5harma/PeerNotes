// Android WebView ↔ CodeMirror editor bridge.
//
// Framework-free and DOM-aware: `createBridge()` is pure enough to test in
// Node (it only touches `globalThis`), while `mountEditorBridge()` creates a
// CodeMirror instance inside a host element and wires it to the JSON postMessage
// protocol used by the React Native WebView.

import * as Y from 'yjs'
import { exportNoteAs } from './note-export.ts'
import { draftTitle, type EmbedAttachment } from './markdown.ts'
import { parseEditorPosition } from '../position.ts'
import { createEditor } from './editor.ts'
import type { EditorHandle, EditorMode } from './editor.ts'
import type { AiEdit, EditorSelection } from './ai-edit.ts'
import { isFormatCommand, runFormatCommand } from './commands.ts'
import type { ReportedContext } from './context.ts'
import { hasPendingUploads, setOriginalImagesEffect, type ImageFile, type InsertImageCallback } from './paste.ts'
import { drawingAnchor, drawingHash, drawingLinkChange, drawingRange } from './drawing-link.ts'
import { attachmentImageRange } from './live-preview.ts'
import { bindMobileEditorKeys } from './mobile-keyboard.ts'
import { slashInsertion } from './slash.ts'
import { defaultTypography, type Typography } from './mobile-typography.ts'

/** How long a flush waits for an animation frame that Android may never run. */
const FLUSH_FRAME_WAIT_MS = 100

export type BridgeMessageType =
  | 'open'
  | 'applyRemote'
  | 'localUpdate'
  | 'command'
  | 'theme'
  | 'typography'
  | 'find'
  | 'openFind'
  | 'findClose'
  | AiBridgeMessage['type']
  | 'findReplace'
  | 'findShortcut'
  | 'findResult'
  | 'scrollDir'
  | 'scrollPosition'
  | 'codeWrap'
  | 'keptPosition'
  | 'draftState'
  | 'toolbar'
  | 'webImages'
  | 'insets'
  | 'noteTitles'
  | 'noteHeadings'
  | 'noteHeadingsResult'
  | 'exportNote'
  | 'exportNoteResult'
  | 'exportAttachment'
  | 'exportAttachmentData'
  | 'pickPhoto'
  | 'pickFile'
  | 'focus'
  | 'blur'
  | 'ready'
  | 'openWikilink'
  | 'openTag'
  | 'openLink'
  | 'copyText'
  | 'copyTextResult'
  | 'context'
  | 'resolveAttachment'
  | 'attachmentData'
  | 'attachmentsChanged'
  | 'openImage'
  | 'openAttachment'
  | 'insertImage'
  | 'insertImageResult'
  | 'photoInserted'
  | 'drawingReply'
  | 'imageMenu'
  | 'originalImages'
  | 'flushed'
  | 'presence'
  | 'reloadReady'

/** Request IDs let the host match these replies to the open editor. */
export type AiBridgeMessage =
  | { type: 'getAiEditorState'; payload: { reqId: number } }
  | { type: 'aiEditorState'; payload: { reqId: number; text: string; selection: EditorSelection } }
  | { type: 'applyAiEdit'; payload: AiEdit & { reqId: number } }
  | { type: 'aiEditResult'; payload: { reqId: number; ok: boolean } }

export interface BridgeMessage {
  type: BridgeMessageType
  payload: unknown
  nonce?: number
}

export interface Bridge {
  post(msg: BridgeMessage): void
  receive(data: string): void
}

export interface BridgeController {
  handle(msg: BridgeMessage): void
  destroy(): void
  readonly editor: EditorHandle
}

const BRIDGE_TYPES: ReadonlySet<BridgeMessageType> = new Set([
  'open',
  'applyRemote',
  'localUpdate',
  'command',
  'theme',
  'typography',
  'find',
  'openFind',
  'findClose',
  'findReplace',
  'getAiEditorState',
  'aiEditorState',
  'applyAiEdit',
  'aiEditResult',
  'findShortcut',
  'findResult',
  'scrollDir',
  'scrollPosition',
  'codeWrap',
  'keptPosition',
  'draftState',
  'toolbar',
  'webImages',
  'insets',
  'noteTitles',
  'noteHeadings',
  'noteHeadingsResult',
  'exportNote',
  'exportNoteResult',
  'exportAttachment',
  'exportAttachmentData',
  'pickPhoto',
  'pickFile',
  'focus',
  'blur',
  'ready',
  'openWikilink',
  'openTag',
  'openLink',
  'copyText',
  'copyTextResult',
  'context',
  'resolveAttachment',
  'attachmentData',
  'attachmentsChanged',
  'openImage',
  'openAttachment',
  'insertImage',
  'insertImageResult',
  'photoInserted',
  'drawingReply',
  'imageMenu',
  'originalImages',
  'flushed',
  'presence',
  'reloadReady'
])

/** Transaction origin for remote / seed updates: never echoed, never undoable. */
const REMOTE_ORIGIN = 'peernotes-remote'

/** Local-update batching. */
const BATCH_MS = 50
const BATCH_MAX_OPS = 50

const TOOLBAR_SELECTOR = '[data-peernotes="toolbar"]'

export const bridgeProtocol = `
PeerNotes WebView bridge protocol (JSON over postMessage)
========================================================

 Direction: RN host → editor (call bridge.receive(data))
 ---------------------------------------------------------
  open      { stateB64?: string, textB64?: string, pendingUpdates?: string[], draft?: boolean, wrappedCodeLines?: number[] }
                                             Open a note. stateB64 is the backend's
                                             Yjs state (preferred: edits then merge
                                             with backend history); textB64 (UTF-8
                                             text) is a legacy fallback.
                                             pendingUpdates are unsaved local
                                             deltas replayed after a reload.
                                             wrappedCodeLines are the source lines of
                                             code blocks wrapped in Reading.
  applyRemote { updateB64: string }            Apply a remote Yjs update.
  command   { name: string, arg?: string }     Known names:
                                             - mode:live|source|reading
                                             - readonly:true|false
                                             - flush (commit IME and emit pending localUpdate;
                                               arg 'leave' also freezes input)
                                             - prepareReload (freeze and flush after IME)
                                             - cancelLeave / cancelReload (cancel preparation and unlock)
                                             - focus, blur
                                             - bold, italic, heading, list,
                                               checklist, link, code, undo, redo
                                             - indent, outdent, numbered, strike,
                                               highlight, quote, divider, date,
                                               table, codeblock, callout, linkNote,
                                               insertText (uses 'arg')
                                             - tableAddRow, tableAddColumn,
                                               tableDeleteRow, tableDeleteColumn,
                                               tableFormat (act on the table
                                               holding the caret)
                                             - removeImage { arg: hash, pos: Markdown offset }
                                             - insertImage { arg: JSON ImageFile }
                                              - scrollToLine { arg: line } (1-based)
                                              - restorePosition { arg: JSON }
                                              - getKeptPosition (sample the visible Markdown line)
                                              - resetImageSize { arg: pos }
                                              - startImageResize { arg: pos }
                                              - setSpellCheck { arg: true|false }
                                              - applyPresence { arg: base64 awareness update }
                                              - setPresenceUser { arg: JSON {"name","personId"} }
                                              - setShowCursors { arg: true|false }
                                              'arg' carries an optional argument
                                             (e.g. the text for 'insertText').
  theme     { [tokenName]: string }          Sets CSS variables on <html>.
  typography { font: 'serif'|'sans'|'mono', sizeSp: number, lineHeight: number,
               marginsDp: number, typewriter: boolean, focus: boolean }
                                             Apply WebView typography. Reading adds 1 sp and 0.1 leading.
  find      { query: string, direction: 'next'|'prev'|'none', title?: string,
              caseSensitive?: boolean, wholeWord?: boolean, regex?: boolean }
                                             Highlight matches and reveal the current one.
  findReplace { replacement: string, all: boolean } Replace the current or all body matches.
  getAiEditorState { reqId }                       Get note text and the current selection in one reply.
  applyAiEdit { reqId, from, to, expected, insert } Apply one checked edit using UTF-16 offsets.
  findClose { restoreFocus?: boolean }        Clear the query and optionally focus the current match.
  toolbar   { visible: boolean }             Toggle toolbar sibling class.
  webImages { on: boolean }                  Show remote http(s) images (default off:
                                             a "hidden" placeholder chip is drawn).
  insets    { top?: number, bottom?: number } Extra scroll margin in CSS px (e.g. the
                                             native toolbar height) so the caret stays
                                             above overlays; also re-scrolls the caret.
  exportNote { id: string, format: 'md'|'txt'|'pdf', name: string, body: string,
               attachments, noteTitles?: string[], webImages?: boolean }
                                             Export a note independently of the open editor.
  exportAttachmentData { id: string, hash: string, dataUrl: string|null }
                                             Attachment bytes for an export. Reply within 30 seconds.
  noteTitles { titles: string[] }            Note titles for the [[ autocomplete.
  focus     {}                               Focus the editor.
  blur      {}                               Blur the active editor element.
  originalImages { on: boolean }             Toggle the "keep original image quality"
                                             setting at runtime.

 Direction: editor → RN host (bridge.post(msg))
 --------------------------------------------
  ready       {}                                   Editor is mounted; host may send 'open'.
  exportAttachment { id: string, hash: string }    Request attachment bytes for an export.
  exportNoteResult { id: string, content: string, missing: number } or { id: string, error: string }
                                                   PDF content is standalone printable HTML.
  localUpdate { updateB64: string, text?: string } Incremental Yjs update (local edits batched
                                                   50 ms / 50 ops, merged into one).
                                                   The Android WebView only sends the update.
  openTag      { tag: string }                     User tapped a tag in mobile Reading mode.
  openWikilink { target: string }                  User opened a [[wikilink]] (Ctrl/Cmd+click in
                                                   live mode, plain click in reading mode); the
                                                   host should open (or create) that note. The
                                                   target may carry a "#heading" suffix.
  openLink    { href: string }                     User opened an external http(s) link; the host
                                                   should open it outside the editor.
  findResult  { count: number, index: number, invalid?: boolean, inTitle?: boolean, bodyCount?: number }
                                             Current match is 1-based; index is 0 when there are no matches.
  findShortcut { action: 'open'|'close'|'next'|'prev' } Hardware keyboard action from the WebView.
  scrollDir   { dir: 'up'|'down' }                  Reading scroll changed direction, at most once every 150 ms.
  aiEditorState { reqId, text, selection: { from, to, text } } Current note and selection.
  aiEditResult { reqId, ok }                        Whether the checked edit was applied.
  scrollPosition { position: EditorPosition }       Visible line and selection for restoring a mobile renderer.
  codeWrap    { line: number, wrapped: boolean }  A Reading code block's wrap setting changed.
  keptPosition { line: number, excerpt: string }    Top visible Markdown line and its first sentence.
  draftState  { hasText: boolean, firstLine: string } Body metadata for an open draft.

  context    { hasSelection, list, listDepth,     The cursor context changed (list kind and depth,
                heading, inCode, canUndo, canRedo }  heading level, code, selection, undo/redo
                                                    availability). Fired at most once per animation
                                                    frame, only when the value changed.

 All messages may carry nonce?: number for request/response correlation.

  resolveAttachment { reqId, hash }            Ask the host to resolve an \`attachment:<hash>\` to a
                                                    displayable \`data:\` URL. The host replies with
                                                    \`attachmentData { reqId, dataUrl | null }\`.
  openAttachment { hash }                           User opened a file link or card.
  openImage    { hash }                             User tapped/clicked an inline attachment image;
                                                    the host should open the image viewer.
  imageMenu    { hash, x?, y? }                     User right-clicked/long-pressed an inline
                                                     attachment image; the host should show the
                                                     image context menu.
  insertImage  { reqId, name, mime, base64,          Ask the host to persist a pasted/dropped image
                 width, height }                     and return its attachment hash. The host
                                                     replies with \`insertImageResult\`.
  photoInserted { reqId, ok }                       Acknowledges handing a picked photo to the editor.
   flushed      { reqId?, position? }                Acknowledges a \`flush\` command, sent after any
                                                      \`localUpdate\` that the flush produced. Echoes the
                                                      command's reqId when supplied.
   presence     { update: string }                   Local awareness update for the core presence channel.
   reloadReady  { reqId?, uploadsPending? }          Reload preparation finished. Active uploads prevent freezing.

  Direction: RN host → editor (call bridge.receive(data))
  ---------------------------------------------------------
  attachmentData  { reqId, dataUrl: string? }      Reply to \`resolveAttachment\`; null means the
                                                    attachment is not available yet.
  attachmentsChanged  { attachments? }              Optional space file metadata for wiki embeds.
                                                    Attachment data may have changed; the editor
                                                    retries any missing references.
  insertImageResult { reqId, hash?: string | null,  Reply to \`insertImage\`.
                      error?: string }
`.trim()

// ---------------------------------------------------------------------------
// Bridge transport
// ---------------------------------------------------------------------------

type Sender = (data: string) => void

function nativeWebView() {
  return (
    globalThis as typeof globalThis & {
      ReactNativeWebView?: { postMessage: (data: string) => void }
    }
  ).ReactNativeWebView
}

function findSender(): Sender {
  const native = nativeWebView()
  if (native?.postMessage) {
    return (data: string) => native.postMessage(data)
  }

  // Use a plain Window view for the cross-frame fallback so the comparison to
  // `globalThis` type-checks without losing the runtime check.
  const host = globalThis as unknown as Window
  if (typeof host.parent?.postMessage === 'function' && host.parent !== host) {
    return (data: string) => host.parent!.postMessage(data, '*')
  }

  // No-op fallback when loaded outside a WebView host (e.g. unit tests).
  return () => {}
}

function parseMessage(data: unknown): BridgeMessage {
  const parsed: unknown = typeof data === 'string' ? JSON.parse(data) : data
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid bridge message')
  }
  const msg = parsed as Record<string, unknown>
  const type = msg.type as BridgeMessageType
  if (typeof msg.type !== 'string' || !BRIDGE_TYPES.has(type)) {
    throw new Error(`Invalid bridge message type: ${String(msg.type)}`)
  }
  return {
    type,
    payload: msg.payload ?? {},
    nonce: typeof msg.nonce === 'number' ? msg.nonce : undefined
  }
}

export function createBridge({ onMessage }: { onMessage: (msg: BridgeMessage) => void }): Bridge {
  const send = findSender()
  return {
    post(msg: BridgeMessage) {
      send(JSON.stringify(msg))
    },
    receive(data: string) {
      onMessage(parseMessage(data))
    }
  }
}

// ---------------------------------------------------------------------------
// Editor mount
// ---------------------------------------------------------------------------

const EXPORT_ATTACHMENT_TIMEOUT_MS = 30000

function standalonePrintHtml(name: string, article: string): string {
  const title = document.createElement('title')
  title.textContent = name
  const styles = ['pn-print-css', 'pn-source-serif']
  if (/\bclass="math-(?:inline|block)\b/.test(article)) styles.push('pn-katex-css')
  const css = styles.map((id) => document.getElementById(id)?.textContent ?? '').join('\n')
  return (
    '<!doctype html>\n<html><head><meta charset="utf-8">' +
    title.outerHTML +
    '<style>@page { margin: 18mm }\n' +
    css +
    '</style></head><body style="margin:0">' +
    article +
    '</body></html>'
  )
}

export function createNoteExportHandler(
  post: (msg: BridgeMessage) => void,
  scheduleTimeout = (callback: () => void, delay: number) => {
    const timer = setTimeout(callback, delay)
    return () => clearTimeout(timer)
  }
): (msg: BridgeMessage) => boolean {
  const exports = new Map<string, Map<string, (url: string | null) => void>>()
  return (msg) => {
    if (msg.type !== 'exportNote' && msg.type !== 'exportAttachmentData') return false
    const id = readOptionalString(msg.payload, 'id')
    if (id === undefined) return true
    if (msg.type === 'exportAttachmentData') {
      const hash = readString(msg.payload, 'hash')
      exports.get(id)?.get(hash)?.(readOptionalString(msg.payload, 'dataUrl') ?? null)
      return true
    }
    if (exports.has(id)) return true
    const format = readString(msg.payload, 'format')
    const name = readString(msg.payload, 'name')
    const pending = new Map<string, (url: string | null) => void>()
    exports.set(id, pending)
    const loadAttachment = (hash: string) =>
      new Promise<string | null>((resolve) => {
        const finish = (url: string | null) => {
          cancelTimeout()
          pending.delete(hash)
          resolve(url)
        }
        const cancelTimeout = scheduleTimeout(() => finish(null), EXPORT_ATTACHMENT_TIMEOUT_MS)
        pending.set(hash, finish)
        post({ type: 'exportAttachment', payload: { id, hash } })
      })
    const attachments = (msg.payload as { attachments?: unknown }).attachments
    const run = async () => {
      if (format !== 'md' && format !== 'txt' && format !== 'pdf') throw new Error('Unknown note export format')
      const { content, missing } = await exportNoteAs(format, {
        name,
        body: readString(msg.payload, 'body'),
        attachments: Array.isArray(attachments)
          ? attachments.filter(
              (file): file is EmbedAttachment =>
                typeof file?.hash === 'string' && typeof file.name === 'string' && typeof file.mime === 'string'
            )
          : [],
        noteTitles: readStringArray(msg.payload, 'noteTitles'),
        webImages: readBoolean(msg.payload, 'webImages'),
        loadAttachment
      })
      return { content: format === 'pdf' ? standalonePrintHtml(name, content) : content, missing }
    }
    void run()
      .then(
        (result) => post({ type: 'exportNoteResult', payload: { id, ...result } }),
        (error: unknown) =>
          post({
            type: 'exportNoteResult',
            payload: { id, error: error instanceof Error ? error.message : String(error) }
          })
      )
      .finally(() => exports.delete(id))
    return true
  }
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function decodeBase64(b64: string): Uint8Array {
  const normalized = b64.replace(/\s/g, '')
  const binary = atob(normalized)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function decodeTextBase64(b64: string): string {
  const binary = atob(b64.replace(/\s/g, ''))
  return decodeURIComponent(
    Array.from(binary)
      .map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`)
      .join('')
  )
}

function readString(payload: unknown, key: string, fallback = ''): string {
  if (!payload || typeof payload !== 'object') return fallback
  const value = (payload as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : fallback
}

function readOptionalString(payload: unknown, key: string): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const value = (payload as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : undefined
}

function readNumber(payload: unknown, key: string): number | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const value = (payload as Record<string, unknown>)[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readStringArray(payload: unknown, key: string): string[] {
  if (!payload || typeof payload !== 'object') return []
  const value = (payload as Record<string, unknown>)[key]
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function readBoolean(payload: unknown, key: string, fallback = false): boolean {
  if (!payload || typeof payload !== 'object') return fallback
  const value = (payload as Record<string, unknown>)[key]
  return typeof value === 'boolean' ? value : fallback
}

interface BridgeCoreOptions {
  editor: EditorHandle
  onLocalUpdate: (updateB64: string, text: string) => void
  onLocalDelta?: (updateB64: string) => void
  postToHost: (msg: BridgeMessage) => void
  applyTheme: (tokens: Record<string, unknown>) => void
  setToolbar: (visible: boolean) => void
  blurActive: () => void
  findTitleInput?: () => HTMLInputElement | null
  uploadsPending?: () => boolean
  setNoteTitles: (titles: string[]) => void
  setAttachments?: (attachments: EmbedAttachment[]) => void
}

/**
 * The DOM-free bridge core: Yjs update batching, command dispatch and message
 * handling. Exported so the flush/flush-ack path can be unit-tested without a
 * full CodeMirror view.
 */
export function createBridgeCore(opts: BridgeCoreOptions): {
  handle: (msg: BridgeMessage) => void
  destroy: () => void
} {
  const editor = opts.editor
  const ydoc = editor.getYDoc()
  let destroyed = false

  // Emit the incremental update for local edits only; remote / seed updates
  // carry REMOTE_ORIGIN and are never echoed back to the host.
  // Local updates are batched (50 ms or 50 ops), merged with
  // Y.mergeUpdates and emitted as ONE incremental update.
  let pending: Uint8Array[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let freezeTimer: ReturnType<typeof setTimeout> | null = null
  let freezeRequest = 0
  let frozen = false
  let readOnly = false
  const flushListeners = new AbortController()
  let watchDraft = false
  let lastDraftState = ''

  const reportDraft = () => {
    if (!watchDraft) return
    const text = editor.getText()
    const firstLine = draftTitle(text)
    const hasText = text !== ''
    const key = `${hasText}:${firstLine}`
    if (key === lastDraftState) return
    lastDraftState = key
    opts.postToHost({ type: 'draftState', payload: { hasText, firstLine } })
  }

  const flushPending = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (destroyed || pending.length === 0) return
    const batch = pending
    pending = []
    const merged = batch.length === 1 ? batch[0] : Y.mergeUpdates(batch)
    const updateB64 = encodeBase64(merged)
    if (opts.onLocalDelta) opts.onLocalDelta(updateB64)
    else opts.onLocalUpdate(updateB64, editor.getText())
  }

  const updateHandler = (update: Uint8Array, origin: unknown) => {
    if (destroyed) return
    reportDraft()
    if (origin === REMOTE_ORIGIN) return
    pending.push(update)
    if (pending.length >= BATCH_MAX_OPS) flushPending()
    else if (timer === null) timer = setTimeout(flushPending, BATCH_MS)
  }
  ydoc.on('update', updateHandler)

  const applyReadOnly = () => {
    const locked = readOnly || frozen
    const title = opts.findTitleInput?.()
    if (title) title.readOnly = locked
    editor.setReadOnly(locked)
    editor.view.contentDOM.contentEditable = locked ? 'false' : 'true'
  }

  const cancelFreeze = () => {
    freezeRequest += 1
    if (freezeTimer !== null) clearTimeout(freezeTimer)
    freezeTimer = null
    if (frozen) {
      frozen = false
      applyReadOnly()
    }
  }

  const freezeAndReply = (type: 'flushed' | 'reloadReady', reqId?: number) => {
    cancelFreeze()
    const request = freezeRequest
    const view = editor.view
    const composing = () => view.compositionStarted || opts.findTitleInput?.()?.hasAttribute('data-pn-composing')
    const reply = () => {
      if (destroyed || request !== freezeRequest) return
      if (composing()) {
        freezeTimer = setTimeout(waitForComposition, 20)
        return
      }
      const uploadsPending = opts.uploadsPending?.() === true
      if (!uploadsPending) {
        frozen = true
        applyReadOnly()
      }
      flushPending()
      const position = type === 'flushed' ? editor.getPosition?.() : undefined
      opts.postToHost({
        type,
        payload: {
          ...(reqId !== undefined && { reqId }),
          ...(position && { position }),
          ...(uploadsPending && { uploadsPending })
        }
      })
    }
    const waitForComposition = () => {
      freezeTimer = null
      if (composing()) {
        freezeTimer = setTimeout(waitForComposition, 20)
      } else if (view.requestMeasure) {
        view.requestMeasure({ read: () => null, write: () => queueMicrotask(reply) })
      } else {
        reply()
      }
    }
    if (type === 'flushed') flushPending()
    opts.blurActive()
    waitForComposition()
  }

  const runCommand = (name: string, arg?: string, pos?: number, reqId?: number) => {
    if (name.startsWith('mode:')) {
      const mode = name.slice(5) as EditorMode
      if (mode === 'live' || mode === 'source' || mode === 'reading') {
        editor.setMode(mode)
      }
      return
    }
    if (name === 'flush' && arg === 'leave') {
      freezeAndReply('flushed', reqId)
      return
    }
    if (name === 'flush') {
      const reply = () => {
        if (destroyed) return
        flushPending()
        const position = editor.getPosition?.()
        opts.postToHost({
          type: 'flushed',
          payload: { ...(reqId !== undefined && { reqId }), ...(position && { position }) }
        })
      }
      const view = editor.view
      if (view?.requestMeasure) {
        // Send edits already in Yjs even if Android pauses animation frames.
        flushPending()
        // Android CodeMirror can defer the final composition edit to its next frame.
        // CodeMirror throws if the reply reads the scroll position while it is still measuring.
        const afterComposition = () => view.requestMeasure({ read: () => null, write: () => queueMicrotask(reply) })
        if (view.compositionStarted) {
          const content = view.contentDOM as HTMLElement & { editContext?: EventTarget | null }
          const target = content.editContext ?? content
          target.addEventListener('compositionend', afterComposition, { once: true, signal: flushListeners.signal })
          opts.blurActive()
        } else {
          // A backgrounded or covered WebView might not run its next animation frame.
          flushPending()
          let replied = false
          const once = () => {
            if (replied) return
            replied = true
            reply()
          }
          view.requestMeasure({ read: () => null, write: () => queueMicrotask(once) })
          setTimeout(once, FLUSH_FRAME_WAIT_MS)
        }
      } else {
        reply()
      }
      return
    }
    if (name === 'prepareReload') {
      freezeAndReply('reloadReady', reqId)
      return
    }
    if (name === 'cancelLeave' || name === 'cancelReload') {
      cancelFreeze()
      return
    }
    if (name.startsWith('readonly:')) {
      readOnly = name.slice(9) === 'true'
      applyReadOnly()
      return
    }
    if (name === 'insertImage') {
      if (editor.view.state.readOnly) {
        if (reqId !== undefined) opts.postToHost({ type: 'photoInserted', payload: { reqId, ok: false } })
        return
      }
      const payload = arg ? (JSON.parse(arg) as unknown) : null
      if (payload && typeof payload === 'object') {
        const p = payload as Record<string, unknown>
        const file: ImageFile = {
          name: typeof p.name === 'string' ? p.name : '',
          mime: typeof p.mime === 'string' ? p.mime : 'image/png',
          base64: typeof p.base64 === 'string' ? p.base64 : '',
          width: typeof p.width === 'number' && Number.isFinite(p.width) ? p.width : 0,
          height: typeof p.height === 'number' && Number.isFinite(p.height) ? p.height : 0
        }
        if (
          typeof p.photoIndex === 'number' &&
          typeof p.photoCount === 'number' &&
          Number.isInteger(p.photoIndex) &&
          Number.isInteger(p.photoCount) &&
          p.photoIndex > 0 &&
          p.photoIndex <= p.photoCount
        ) {
          file.photoIndex = p.photoIndex
          file.photoCount = p.photoCount
        }
        editor.insertImageFile(file)
      }
      if (reqId !== undefined) opts.postToHost({ type: 'photoInserted', payload: { reqId, ok: Boolean(payload) } })
      editor.focus()
      return
    }
    if (name === 'scrollToLine') {
      const line = Number.parseInt(arg ?? '', 10)
      if (Number.isFinite(line)) editor.scrollToLine(line)
      return
    }
    if (name === 'restorePosition') {
      const position = parseEditorPosition(arg ?? '')
      if (position) editor.restorePosition(position)
      return
    }
    if (name === 'getKeptPosition') {
      const doc = editor.view.state.doc
      const line = Math.min(doc.lines, editor.topVisibleLine())
      const text = doc
        .line(line)
        .text.trim()
        .replace(/^(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, '')
        .replace(/^\[[ xX]\]\s*/, '')
      const excerpt =
        new Intl.Segmenter(undefined, { granularity: 'sentence' })
          .segment(text)
          [Symbol.iterator]()
          .next()
          .value?.segment.trim() ?? ''
      opts.postToHost({ type: 'keptPosition', payload: { line, excerpt } })
      return
    }
    if (name === 'insertBlock' && (arg === 'math' || arg === 'mermaid')) {
      const { view } = editor
      if (view.state.readOnly) return
      const { from, to } = view.state.selection.main
      const line = view.state.doc.lineAt(from)
      const atLineStart = view.state.sliceDoc(line.from, from).trim() === ''
      const insertion = slashInsertion(arg, { atLineStart, prevBlank: false })
      if (!insertion) return
      const suffix = to < view.state.doc.lineAt(to).to ? '\n' : ''
      view.dispatch({
        changes: { from, to, insert: insertion.text + suffix },
        selection: { anchor: from + insertion.cursor },
        scrollIntoView: true,
        userEvent: 'input'
      })
      editor.focus()
      return
    }
    if ((name === 'drawingAnchor' || name === 'drawingSave') && reqId !== undefined) {
      const reply = (value?: object) => opts.postToHost({ type: 'drawingReply', payload: { reqId, value } })
      const { view } = editor
      if (view.state.readOnly || !arg || arg.length > 2400) return reply()
      try {
        const input = JSON.parse(arg) as { hash: string; pos: number; target?: { hash: string; anchor: string } }
        if (typeof input.hash !== 'string' || !drawingHash.test(input.hash)) return reply()
        const text = ydoc.getText('md')
        if (name === 'drawingAnchor') {
          const range = attachmentImageRange(view.state, input.pos, input.hash, true)
          return reply(
            range ? { hash: input.hash, anchor: drawingAnchor(text, range) } : { hash: input.hash, anchor: '' }
          )
        }
        const oldHash = input.target?.hash ?? ''
        const original = typeof input.target?.anchor === 'string' ? drawingRange(text, input.target.anchor) : null
        const match = original && attachmentImageRange(view.state, original.from, oldHash, true)
        const range = match?.to === original?.to ? (match ?? null) : null
        const selection = view.state.selection.main.to
        const at = view.state.doc.lineAt(selection).to
        const source = range ? view.state.sliceDoc(range.from, range.to) : ''
        const change = drawingLinkChange(range, source, oldHash, input.hash, at, view.state.doc.length === 0)
        if (!change) return reply()
        const start = range?.from ?? at + (view.state.doc.length === 0 ? 0 : 2)
        const end = range ? range.to - (change.to - change.from) + change.insert.length : at + change.insert.length - 1
        if (source && oldHash === input.hash) return reply({ hash: input.hash, anchor: drawingAnchor(text, range!) })
        view.dispatch({ changes: change, userEvent: 'input', scrollIntoView: true })
        flushPending()
        return reply({
          hash: input.hash,
          anchor: drawingAnchor(text, { from: start, to: end }),
          fallback: Boolean(input.target && !range)
        })
      } catch {
        return reply()
      }
    }
    if (isFormatCommand(name)) {
      if (name !== 'removeImage' || (pos !== undefined && !editor.view.state.readOnly)) {
        runFormatCommand(editor.view, name, arg, pos)
      }
      editor.focus()
      return
    }
    switch (name) {
      case 'focus':
        editor.focus()
        break
      case 'blur':
        opts.blurActive()
        break
      case 'resetImageSize': {
        const pos = Number.parseInt(arg ?? '-1', 10)
        if (!Number.isNaN(pos) && pos >= 0) editor.resetImageSize(pos)
        editor.focus()
        break
      }
      case 'startImageResize': {
        const pos = Number.parseInt(arg ?? '-1', 10)
        if (!Number.isNaN(pos) && pos >= 0) editor.startImageResize(pos)
        editor.focus()
        break
      }
      case 'setSpellCheck': {
        editor.setSpellCheck(arg === 'true')
        break
      }
      case 'applyPresence': {
        if (arg) editor.applyPresence(arg)
        break
      }
      case 'setPresenceUser': {
        try {
          const payload = JSON.parse(arg ?? '{}') as unknown
          if (payload && typeof payload === 'object') {
            const p = payload as Record<string, unknown>
            const name = typeof p.name === 'string' ? p.name : ''
            const personId = typeof p.personId === 'string' ? p.personId : ''
            editor.setPresenceUser(name, personId)
          }
        } catch {
          // Ignore malformed JSON.
        }
        break
      }
      case 'setShowCursors': {
        editor.setShowCursors(arg === 'true')
        break
      }
    }
  }

  const handle = (msg: BridgeMessage) => {
    if (destroyed) return
    switch (msg.type) {
      case 'open': {
        watchDraft = false
        const wrappedCodeLines: unknown = (msg.payload as { wrappedCodeLines?: unknown } | null | undefined)
          ?.wrappedCodeLines
        editor.setWrappedCodeLines?.(
          Array.isArray(wrappedCodeLines)
            ? wrappedCodeLines.filter((line) => Number.isSafeInteger(line) && line > 0)
            : []
        )
        const stateB64 = readString(msg.payload, 'stateB64')
        if (stateB64) {
          Y.applyUpdate(ydoc, decodeBase64(stateB64), REMOTE_ORIGIN)
        } else {
          editor.setText(decodeTextBase64(readString(msg.payload, 'textB64')))
        }
        for (const update of readStringArray(msg.payload, 'pendingUpdates')) {
          Y.applyUpdate(ydoc, decodeBase64(update), REMOTE_ORIGIN)
        }
        watchDraft = readBoolean(msg.payload, 'draft')
        lastDraftState = ''
        reportDraft()
        break
      }
      case 'applyRemote': {
        // Queued by the editor while an IME composition is running.
        editor.applyRemoteUpdate(decodeBase64(readString(msg.payload, 'updateB64')), REMOTE_ORIGIN)
        break
      }
      case 'command':
        runCommand(
          readString(msg.payload, 'name'),
          readOptionalString(msg.payload, 'arg'),
          readNumber(msg.payload, 'pos'),
          readNumber(msg.payload, 'reqId')
        )
        break
      case 'theme':
        opts.applyTheme(msg.payload as Record<string, unknown>)
        break
      case 'typography': {
        const font = readString(msg.payload, 'font')
        const size = readNumber(msg.payload, 'sizeSp')
        const leading = readNumber(msg.payload, 'lineHeight')
        const gutter = readNumber(msg.payload, 'marginsDp')
        const typography: Typography = {
          font: font === 'sans' || font === 'mono' ? font : defaultTypography.font,
          sizeSp: size !== undefined && size > 0 ? size : defaultTypography.sizeSp,
          lineHeight: leading !== undefined && leading > 0 ? leading : defaultTypography.lineHeight,
          marginsDp: gutter !== undefined && gutter >= 0 ? gutter : defaultTypography.marginsDp,
          typewriter: readBoolean(msg.payload, 'typewriter'),
          focus: readBoolean(msg.payload, 'focus')
        }
        editor.setTypography(typography)
        break
      }
      case 'find': {
        const direction = readString(msg.payload, 'direction')
        editor.find(
          readString(msg.payload, 'query'),
          direction === 'next' || direction === 'prev' ? direction : 'none',
          {
            caseSensitive: readBoolean(msg.payload, 'caseSensitive'),
            wholeWord: readBoolean(msg.payload, 'wholeWord'),
            regex: readBoolean(msg.payload, 'regex')
          },
          readString(msg.payload, 'title')
        )
        break
      }
      case 'getAiEditorState': {
        const reqId = readNumber(msg.payload, 'reqId')
        if (reqId !== undefined) {
          opts.postToHost({
            type: 'aiEditorState',
            payload: { reqId, text: editor.getText(), selection: editor.getSelection() }
          })
        }
        break
      }
      case 'applyAiEdit': {
        const reqId = readNumber(msg.payload, 'reqId')
        if (reqId === undefined) break
        const from = readNumber(msg.payload, 'from')
        const to = readNumber(msg.payload, 'to')
        const expected = readOptionalString(msg.payload, 'expected')
        const insert = readOptionalString(msg.payload, 'insert')
        const expectedLength = readNumber(msg.payload, 'expectedLength')
        const ok =
          from !== undefined &&
          to !== undefined &&
          expected !== undefined &&
          insert !== undefined &&
          editor.applyAiEdit({ from, to, expected, insert, expectedLength })
        opts.postToHost({ type: 'aiEditResult', payload: { reqId, ok } })
        break
      }
      case 'findReplace':
        editor.replaceFind(readString(msg.payload, 'replacement'), readBoolean(msg.payload, 'all'))
        break
      case 'findClose':
        editor.closeFind(readBoolean(msg.payload, 'restoreFocus'))
        break
      case 'toolbar':
        opts.setToolbar(readBoolean(msg.payload, 'visible'))
        break
      case 'webImages':
        editor.setWebImages(readBoolean(msg.payload, 'on'))
        break
      case 'insets':
        editor.setScrollMargins({ top: readNumber(msg.payload, 'top'), bottom: readNumber(msg.payload, 'bottom') })
        break
      case 'noteTitles':
        opts.setNoteTitles(readStringArray(msg.payload, 'titles'))
        break
      case 'focus':
        editor.focus()
        break
      case 'blur':
        opts.blurActive()
        break
      case 'attachmentsChanged': {
        const attachments = (msg.payload as { attachments?: unknown } | null | undefined)?.attachments
        if (Array.isArray(attachments)) opts.setAttachments?.(attachments)
        editor.refreshAttachments()
        break
      }
      case 'originalImages':
        editor.view.dispatch({ effects: setOriginalImagesEffect.of(readBoolean(msg.payload, 'on')) })
        break
    }
  }

  const destroy = () => {
    if (destroyed) return
    flushPending()
    destroyed = true
    if (freezeTimer !== null) clearTimeout(freezeTimer)
    flushListeners.abort()
    ydoc.off('update', updateHandler)
  }

  return { handle, destroy }
}

/**
 * The `mountEditorBridge` callbacks of the WebView shell that only forward an
 * editor event to the host as a bridge message. Pure so the wiring (notably
 * `onPresence`, without which the host never sees the phone's cursor) is
 * unit-testable.
 */
export function shellCallbacks(post: (msg: BridgeMessage) => void): {
  onLocalUpdate: (updateB64: string, text: string) => void
  onLocalDelta?: (updateB64: string) => void
  onOpenWikilink: (target: string) => void
  onOpenLink: (href: string) => void
  onContext: (ctx: ReportedContext) => void
  onOpenImage: (hash: string) => void
  onPickImage: () => void
  onPickAttachment: () => void
  onPresence: (update: string) => void
} {
  return {
    onLocalUpdate: (updateB64, text) => post({ type: 'localUpdate', payload: { updateB64, text } }),
    onLocalDelta: nativeWebView()?.postMessage
      ? (updateB64) => post({ type: 'localUpdate', payload: { updateB64 } })
      : undefined,
    onOpenWikilink: (target) => post({ type: 'openWikilink', payload: { target } }),
    onOpenLink: (href) => post({ type: 'openLink', payload: { href } }),
    onContext: (ctx) => post({ type: 'context', payload: ctx }),
    onOpenImage: (hash) => post({ type: 'openImage', payload: { hash } }),
    onPickImage: () => post({ type: 'pickPhoto', payload: {} }),
    onPickAttachment: () => post({ type: 'pickFile', payload: {} }),
    onPresence: (update) => post({ type: 'presence', payload: { update } })
  }
}

export function mountEditorBridge(opts: {
  root: HTMLElement
  onLocalUpdate: (updateB64: string, text: string) => void
  onLocalDelta?: (updateB64: string) => void
  onOpenWikilink?: (target: string) => void
  onOpenLink?: (href: string) => void
  onCopyText?: (text: string) => Promise<boolean>
  onContext?: (ctx: ReportedContext) => void
  onResolveAttachment?: (hash: string) => Promise<string | null>
  onOpenImage?: (hash: string) => void
  onInsertImage?: InsertImageCallback
  onPickImage?: () => void
  onPickAttachment?: () => void
  getNoteHeadings?: import('./wikilink-complete.ts').HeadingProvider
  onImageMenu?: (hash: string, detail?: { x?: number; y?: number }) => void
  onPresence?: (update: string) => void
}): BridgeController {
  const ydoc = new Y.Doc()
  let attachments = new Map<string, EmbedAttachment>()
  let bridgePost: (msg: BridgeMessage) => void = () => {}

  const editor = createEditor({
    parent: opts.root,
    doc: ydoc,
    options: {
      mobile: true,
      onFindResult: (result) => bridgePost({ type: 'findResult', payload: result }),
      findTitleElement: () => opts.root.querySelector('.pn-document-title > :is(input, h1)'),
      onReadingScroll: (dir) => bridgePost({ type: 'scrollDir', payload: { dir } }),
      onCodeWrap: (line, wrapped) => bridgePost({ type: 'codeWrap', payload: { line, wrapped } }),
      onCopyText: nativeWebView()?.postMessage ? opts.onCopyText : undefined,
      getNoteTitles: () => [],
      resolveAttachmentName: (name) => attachments.get(name),
      getNoteHeadings: opts.getNoteHeadings,
      onPickImage: opts.onPickImage,
      onPickAttachment: opts.onPickAttachment,
      onContext: opts.onContext,
      resolveAttachment: opts.onResolveAttachment,
      onInsertImage: opts.onInsertImage,
      onPresence: opts.onPresence
    }
  })

  const toolbarEl = opts.root.parentElement?.querySelector<HTMLElement>(TOOLBAR_SELECTOR)

  // The editor dispatches bubbling CustomEvents on its own DOM (a child of
  // opts.root) when the user opens a link: Ctrl/Cmd+click in live mode, plain
  // click in reading mode. Forward detail.target / detail.href to the host.
  const onWikilinkEvent = (event: Event) => {
    const detail = (event as CustomEvent<{ target?: string }>).detail
    if (detail && typeof detail.target === 'string') opts.onOpenWikilink?.(detail.target)
  }
  const onTagEvent = (event: Event) => {
    const detail = (event as CustomEvent<{ tag?: string }>).detail
    if (detail && typeof detail.tag === 'string') bridgePost({ type: 'openTag', payload: { tag: detail.tag } })
  }
  const onLinkEvent = (event: Event) => {
    const detail = (event as CustomEvent<{ href?: string }>).detail
    if (detail && typeof detail.href === 'string') opts.onOpenLink?.(detail.href)
  }
  const onOpenImageEvent = (event: Event) => {
    const detail = (event as CustomEvent<{ hash?: string; drawingPosition?: () => number | undefined }>).detail
    if (!detail || typeof detail.hash !== 'string') return
    if (detail.drawingPosition) {
      bridgePost({ type: 'openImage', payload: { hash: detail.hash, pos: detail.drawingPosition() } })
    } else opts.onOpenImage?.(detail.hash)
  }
  const onOpenAttachmentEvent = (event: Event) => {
    const detail = (event as CustomEvent<{ hash?: string }>).detail
    if (detail && typeof detail.hash === 'string') {
      bridgePost({ type: 'openAttachment', payload: { hash: detail.hash } })
    }
  }
  const onImageMenuEvent = (event: Event) => {
    const detail = (
      event as CustomEvent<{
        hash?: string
        x?: number
        y?: number
        pos?: number
        removePos?: number
        hasSize?: boolean
      }>
    ).detail
    if (detail && typeof detail.hash === 'string') {
      bridgePost({
        type: 'imageMenu',
        payload: {
          hash: detail.hash,
          x: detail.x,
          y: detail.y,
          pos: detail.pos,
          removePos: detail.removePos,
          hasSize: detail.hasSize === true
        }
      })
      opts.onImageMenu?.(detail.hash, { x: detail.x, y: detail.y })
    }
  }
  opts.root.addEventListener('peernotes:open-wikilink', onWikilinkEvent)
  opts.root.addEventListener('peernotes:open-tag', onTagEvent)
  opts.root.addEventListener('peernotes:open-link', onLinkEvent)
  opts.root.addEventListener('peernotes:open-image', onOpenImageEvent)
  opts.root.addEventListener('peernotes:open-attachment', onOpenAttachmentEvent)
  opts.root.addEventListener('peernotes:image-menu', onImageMenuEvent)

  const applyTheme = (tokens: Record<string, unknown>) => {
    const rootStyle = document.documentElement.style
    for (const [key, value] of Object.entries(tokens)) {
      if (typeof value === 'string') {
        rootStyle.setProperty(`--${key}`, value)
      }
    }
  }

  const setToolbar = (visible: boolean) => {
    if (!toolbarEl) return
    toolbarEl.classList.toggle('peernotes-toolbar-hidden', !visible)
    toolbarEl.classList.toggle('peernotes-toolbar-visible', visible)
  }

  const blurActive = () => {
    const active = editor.view.dom.ownerDocument.activeElement as HTMLElement | null
    if (active && (editor.view.dom.contains(active) || toolbarEl?.contains(active))) {
      active.blur()
    }
  }

  const core = createBridgeCore({
    editor,
    onLocalUpdate: opts.onLocalUpdate,
    onLocalDelta: opts.onLocalDelta,
    postToHost: (msg) => bridgePost(msg),
    applyTheme,
    setToolbar,
    blurActive,
    findTitleInput: () => opts.root.querySelector('.pn-document-title > input'),
    uploadsPending: () => hasPendingUploads(editor.view.state),
    setNoteTitles: (titles) => editor.setNoteTitles(() => titles),
    setAttachments: (list) => {
      attachments = new Map(list.filter((file) => file && !file.deleted).map((file) => [file.name, file]))
      editor.refreshEmbeds()
    }
  })

  const bridge = createBridge({
    onMessage: (msg) => {
      core.handle(msg)
    }
  })
  bridgePost = bridge.post
  let scrollTimer: ReturnType<typeof setTimeout> | undefined
  const onScroll = (event: Event) => {
    const target = event.target
    if (target !== editor.view.scrollDOM && !(target instanceof Element && target.matches('.peernotes-reading'))) return
    scrollTimer ??= setTimeout(() => {
      scrollTimer = undefined
      bridgePost({ type: 'scrollPosition', payload: { position: editor.getPosition() } })
    }, 100)
  }
  if (nativeWebView()) opts.root.addEventListener('scroll', onScroll, true)
  const unbindKeys = nativeWebView()
    ? bindMobileEditorKeys(opts.root, editor, () => bridgePost({ type: 'openFind', payload: {} }))
    : undefined

  let destroyed = false
  const destroy = () => {
    if (destroyed) return
    destroyed = true
    core.destroy()
    unbindKeys?.()
    opts.root.removeEventListener('peernotes:open-wikilink', onWikilinkEvent)
    opts.root.removeEventListener('peernotes:open-tag', onTagEvent)
    opts.root.removeEventListener('peernotes:open-link', onLinkEvent)
    opts.root.removeEventListener('peernotes:open-image', onOpenImageEvent)
    opts.root.removeEventListener('peernotes:open-attachment', onOpenAttachmentEvent)
    opts.root.removeEventListener('peernotes:image-menu', onImageMenuEvent)
    editor.destroy()
    clearTimeout(scrollTimer)
    opts.root.removeEventListener('scroll', onScroll, true)
    ydoc.destroy()
  }

  return { handle: core.handle, destroy, editor }
}

export { encodeBase64 as __encodeBase64ForTests, decodeBase64 as __decodeBase64ForTests }
