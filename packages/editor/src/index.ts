// @peernotes/editor — CodeMirror live-preview editor + reading renderer.
// Builds:
//   - an ESM library consumed by the desktop renderer (Vite),
//   - a single-file editor.html bundle for the Android WebView.
//
// This file is the single entry point.

// CodeMirror editor factory (Yjs-backed) + live preview.
export { createEditor } from './editor'
export type { CreateEditorParams, EditorHandle, EditorMode, EditorOptions } from './editor'
export type { EditorPosition } from '../position'
export type { AiEdit, EditorSelection } from './ai-edit'
export type { FindDirection, FindOptions, FindResult } from './note-find'
export { livePreview, nextRetryDelay } from './live-preview'
export { calloutTypeClass, livePreviewClasses, scanDecorations } from './live-preview'
export type { DecorationSpec, DecorationSpecType } from './live-preview'

// Reading view renderer.
export { renderMarkdown, splitWikilinkTarget } from './markdown'
export type { EmbedAttachment, FrontMatter, RenderMarkdownResult, RenderOptions } from './markdown'

export { exportNoteAs } from './note-export'
export type { NoteExportFormat, NoteExportInput, NoteExportResult } from './note-export'

// Android WebView bridge + single-file bundle.
export { bridgeProtocol, createBridge, mountEditorBridge } from './bridge'
export type { AiBridgeMessage, Bridge, BridgeController, BridgeMessage, BridgeMessageType } from './bridge'

// Desktop formatting commands (Ctrl+B, Ctrl+L, headings, ...).
export { applyFormat, planFormat, FORMAT_KINDS } from './format'
export type { FormatKind, FormatPlan } from './format'

// Mobile / palette commands: runFormatCommand + the command set.
export { FORMAT_COMMANDS, isFormatCommand, planCommand, runFormatCommand } from './commands'
export type { FormatCommand } from './commands'

// Cursor context reported to the host (mobile keyboard bar).
export { computeContext } from './context'
export type { EditorContext, ListKind } from './context'

// Obsidian-style editor additions.
export type { LivePreviewOptions } from './live-preview'
export { scanTables, scanFrontMatter, calloutHeader, calloutKind, renderCellHtml } from './live-preview-blocks'
export type { TableBlock, FrontMatterBlock, CalloutKind } from './live-preview-blocks'
export { SLASH_ITEMS, filterSlash, slashInsertion } from './slash'
export { rankTitles, normalizeTitle } from './wikilink-complete'
export type { HeadingProvider, TitleProvider } from './wikilink-complete'

// Image paste, drop, and upload.
export {
  fileToImageFile,
  imagePasteAndDrop,
  insertImageFile,
  MAX_ATTACHMENT_BYTES,
  setOriginalImagesEffect,
  scalePlan
} from './paste'
export type { ImageFile, InsertAttachmentCallback, InsertImageCallback, PasteOptions } from './paste'

export type { WritingFocus } from './mobile-typography'
export type { WritingStatistics } from './writing-statistics'
