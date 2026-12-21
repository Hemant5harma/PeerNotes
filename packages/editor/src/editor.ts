// CodeMirror 6 editor factory for PeerNotes. Framework-free and DOM-aware: the desktop renderer mounts it
// in a Vite host, the Android WebView mounts it inside editor.html.
//
// The editor is ALWAYS Yjs-backed: the note text lives in the Y.Doc's
// 'md' Y.Text whether or not the host supplies its own doc (an internal Y.Doc
// is created when it doesn't). CodeMirror binds to the Y.Text via yCollab +
// Y.UndoManager, so typing, setText() and remote updates all flow through the
// same CRDT and converge between peers.
//
// Modes:
//   'live'    — editing with live-preview decorations (default).
//   'source'  — plain editing; markdown syntax highlighting only.
//   'reading' — the CodeMirror area is replaced by renderMarkdown() HTML in a
//               scrollable div. The view stays mounted but hidden (the Yjs
//               binding keeps running, so remote edits keep arriving and are
//               re-rendered, debounced, and switching back is instant).

import { autocompletion, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { ensureSyntaxTree, getIndentUnit, indentOnInput, syntaxTree } from '@codemirror/language'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { insertNewlineContinueMarkup, markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import {
  Compartment,
  countColumn,
  EditorState,
  MapMode,
  Prec,
  type Extension,
  type Text,
  type Transaction,
  type TransactionSpec
} from '@codemirror/state'
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightSpecialChars,
  keymap,
  rectangularSelection,
  ViewPlugin,
  type ViewUpdate
} from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { yCollab, ySyncAnnotation, yUndoManagerKeymap } from 'y-codemirror.next'
import * as Y from 'yjs'
import type { EditorPosition } from '../position.ts'
import { applyAiEdit, type AiEdit, type EditorSelection } from './ai-edit.ts'
import { autoformat } from './autoformat.ts'
import { computeContext, type EditorContext, type ReportedContext } from './context.ts'
import { highlightSyntax } from './live-preview-scan.ts'
import { frontMatterExtension } from './front-matter-parser.ts'
import { writingStatisticsReporting, type WritingStatistics } from './writing-statistics.ts'
import {
  calloutFolds,
  attachmentCacheField,
  livePreview,
  nextRetryDelay,
  openAttachmentLink,
  openEmbedAction,
  refreshAttachmentsEffect,
  refreshEmbedsEffect,
  setWebImagesEffect,
  type LivePreviewOptions
} from './live-preview.ts'
import { toggledTaskBox } from './live-preview-plan.ts'
import { spellCheckExtension } from './spellcheck.ts'
import { sourceModeExtensions } from './live-preview-theme.ts'
import { renderMarkdown, type EmbedResolvers } from './markdown.ts'
import { mountReadingDiagrams, observeDiagramTheme, renderDiagrams } from './mermaid-render.ts'
import { slashCompletion } from './slash.ts'
import { wikilinkCompletion, type HeadingProvider, type TitleProvider } from './wikilink-complete.ts'
import {
  imagePasteAndDrop,
  insertImageFile,
  pendingStatuses,
  plainPasteKeymap,
  readingPhotoCard,
  removePendingImage,
  retryPendingImage,
  setOriginalImagesEffect,
  smartPaste,
  type ImageFile,
  type InsertAttachmentCallback,
  type InsertImageCallback
} from './paste.ts'
import { beginImageResize, runFormatCommand, setImageSize, tableKeymap } from './commands.ts'
import { createPresence, type Presence } from './presence.ts'
import { presenceLabels } from './presence-labels.ts'
import {
  applyTypography,
  defaultTypography,
  focusParagraph,
  focusSentence,
  typewriterScrolling,
  type Typography,
  type WritingFocus
} from './mobile-typography.ts'
import { findMarks, NoteFind, type FindDirection, type FindOptions, type FindResult } from './note-find.ts'
import { bindReadingFootnotes } from './reading-footnotes.ts'
import { bindWikilinkHover, type WikilinkNote } from './wikilink-hover.ts'
import { readingLineAtTop, readingOutlineLine, watchReadingScroll, type ScrollDirection } from './reading-scroll.ts'

/** The Y.Text field inside the Y.Doc that holds the note body. */
const MD_KEY = 'md'

/** Debounce (ms) for re-rendering reading mode on text changes. */
const READING_REFRESH_MS = 100

const codeCopyTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>()

export async function copyReadingCode(
  button: HTMLButtonElement,
  copyInHost?: (text: string) => Promise<boolean>
): Promise<void> {
  const status = button.nextElementSibling
  if (!status || button.dataset.pnCopyCode === undefined) return
  let copied = false
  try {
    const text = JSON.parse(button.dataset.pnCopyCode) as string
    if (copyInHost) copied = await copyInHost(text)
    else {
      await navigator.clipboard.writeText(text)
      copied = true
    }
  } catch {
    copied = false
  }
  clearTimeout(codeCopyTimers.get(button))
  const feedback = copied ? 'Copied' : 'Copy failed'
  button.textContent = feedback
  status.textContent = feedback
  codeCopyTimers.set(
    button,
    setTimeout(() => {
      button.textContent = 'Copy'
      status.textContent = ''
      codeCopyTimers.delete(button)
    }, 1500)
  )
}

/** A Reading checkbox's source location is valid only for the rendered document. */
export function toggleReadingTask(
  view: Pick<EditorView, 'state' | 'dispatch'>,
  renderedDoc: Text | undefined,
  location: string
): boolean {
  const { doc, readOnly } = view.state
  const match = /^(\d+):(\d+)$/.exec(location)
  if (readOnly || renderedDoc !== doc || !match) return false
  const lineNumber = Number(match[1])
  const column = Number(match[2])
  if (lineNumber < 1 || lineNumber > doc.lines) return false
  const line = doc.line(lineNumber)
  const insert = toggledTaskBox(line.text.slice(column, column + 3))
  if (!insert) return false
  const from = line.from + column
  view.dispatch({ changes: { from, to: from + 3, insert }, userEvent: 'input.task' })
  return true
}

export type EditorMode = 'live' | 'source' | 'reading'

export interface EditorOptions {
  /** Installs the mobile WebView presentation and its host-driven controls. */
  mobile?: boolean
  onFindResult?: (result: FindResult) => void
  findTitleElement?: () => HTMLElement | null
  onReadingScroll?: (direction: ScrollDirection) => void
  /** Caret line in edit modes or the visible heading in Reading. */
  onOutlinePositionChange?: (line: number) => void
  onCodeWrap?: (line: number, wrapped: boolean) => void
  onCopyText?: (text: string) => Promise<boolean>
  /** Initial mode. Defaults to 'live'. */
  mode?: EditorMode
  /** Opt in to checking local transactions that empty a populated body. */
  allowBodyClear?: (transaction: Transaction) => boolean
  /**
   * Called with the full note text after it changes (typing, setText,
   * remote edits). Fired on a microtask — the Y.Text observer runs inside
   * CodeMirror's update cycle for local edits, and deferring lets hosts
   * safely call editor APIs (setText, dispatch, …) from the callback.
   */
  onChange?: (text: string) => void
  /**
   * Load `![](http(s)://...)` images (Live and Reading). Default false: a
   * placeholder chip is shown instead, so a shared note cannot phone home.
   * `data:` images always render. Change later with `setWebImages()`.
   */
  webImages?: boolean
  /**
   * Note titles offered by the `[[` autocomplete (fuzzy, accent-insensitive;
   * the last row is "Create 'X'"). Called every time the menu opens, so it can
   * return a fresh list. Without it `[[` has no menu.
   */
  getNoteTitles?: TitleProvider
  getNoteHeadings?: HeadingProvider
  onPickImage?: () => void
  onPickAttachment?: () => void
  /** Load the destination for desktop wikilink previews. */
  loadWikilinkPreview?: (target: string) => Promise<WikilinkNote | null>
  /**
   * Called when the cursor context (list kind and depth, heading, code,
   * selection, undo/redo availability) changes. Fired from an updateListener
   * at most once per animation frame, and only when the value changed
   * (shallow compare).
   */
  onContext?: (ctx: ReportedContext) => void
  onWritingStats?: (stats: WritingStatistics) => void
  /**
   * Called with a base64 awareness update whenever the local cursor/selection
   * changes. Hosts forward it through the core presence channel.
   */
  onPresence?: (update: string) => void
  /**
   * Resolve `attachment:<hash>` references in live preview and reading mode.
   * Return a displayable `data:` URL, or `null` while the attachment is still
   * syncing (a placeholder is shown and retried on `refreshAttachments`).
   */
  resolveAttachment?: (hash: string) => Promise<string | null>
  /** Look up an attachment by file name in the current space. */
  resolveAttachmentName?: EmbedResolvers['resolveAttachmentName']
  /**
   * Called for each image pasted or dropped into the editor after scaling.
   * Return the attachment hash that will be written into the document.
   */
  onInsertImage?: InsertImageCallback
  onInsertAttachment?: InsertAttachmentCallback
  /**
   * Keep pasted/dropped images at original resolution. Default false: large
   * images are scaled to 2560 px on the long side and re-encoded as JPEG/WebP.
   */
  originalImages?: boolean
  /**
   * Enable browser spell checking on the editor content. Default false keeps
   * CodeMirror's built-in `spellcheck="false"` behaviour unchanged.
   */
  spellCheck?: boolean
}

export function bodyClearFilter(allow: (transaction: Transaction) => boolean): Extension {
  return EditorState.changeFilter.of(
    (transaction) =>
      !transaction.docChanged ||
      transaction.changes.newLength > 0 ||
      // This change has already happened in Yjs and must reach CodeMirror.
      !!transaction.annotation(ySyncAnnotation) ||
      allow(transaction)
  )
}

export interface CreateEditorParams {
  /** Element the editor mounts into. Appended to, never replaces content. */
  parent: HTMLElement
  /**
   * Host-owned doc to bind. Its `getText('md')` Y.Text is the source of
   * truth and is NOT seeded from `initialText`. Omit (or pass null) to let
   * the editor create and own an internal Y.Doc seeded with `initialText`.
   */
  doc?: Y.Doc | null
  /** Seed text for an internally-created doc. Ignored when `doc` is given. */
  initialText?: string
  options?: EditorOptions
}

export interface EditorHandle {
  /** The live CodeMirror view (mounted but hidden while in reading mode). */
  readonly view: EditorView
  /** Replace the whole note text. */
  setText(text: string): void
  /** The current note text. */
  getText(): string
  /** Primary selection in UTF-16 note offsets. */
  getSelection(): EditorSelection
  /** Apply the checked range as one undo step. Returns false if the note cannot be edited or has changed there. */
  applyAiEdit(edit: AiEdit): boolean
  setWrappedCodeLines(lines: number[]): void
  /** Switch between 'live', 'source' and 'reading'. */
  setMode(mode: EditorMode): void
  setTypography(typography: Typography): void
  setWritingModes(focus: WritingFocus | null, typewriter: boolean): void
  find(query: string, direction: FindDirection, options?: FindOptions, title?: string): void
  replaceFind(replacement: string, all: boolean): void
  closeFind(restoreFocus?: boolean): void
  /** Focus the editor (or the reading pane in reading mode). */
  focus(): void
  /** Tear the editor down. Destroys the internal Y.Doc if it owns one. */
  destroy(): void
  /**
   * The Y.Doc the editor is bound to — the D2 accessor for the internal doc
   * (or the host-supplied doc passed to `createEditor`).
   */
  getYDoc(): Y.Doc
  /** Show or hide remote (http/https) images in Live and Reading mode. */
  setWebImages(on: boolean): void
  /**
   * Toggle browser spell checking on the editor content. When on, the editor
   * sets `spellcheck="true"`, `autocorrect="on"` and
   * `autocapitalize="sentences"`; when off, all three are disabled.
   */
  setSpellCheck(on: boolean): void
  /** Replace the `[[` autocomplete's title source (null removes the menu). */
  setNoteTitles(provider: TitleProvider | null): void
  /**
   * Apply a remote awareness update (base64). Ignored when remote cursors are
   * disabled or the editor is destroyed.
   */
  applyPresence(update: string): void
  /** Set the local user's name and stable person id for remote cursor labels. */
  setPresenceUser(name: string, personId: string): void
  /** Toggle whether remote cursors and selections are shown (and sent). */
  setShowCursors(show: boolean): void
  /**
   * Keep the caret clear of overlays: extra scroll margin (px) at the edges
   * of the editor, e.g. the height of the mobile toolbar / keyboard. The
   * selection is re-scrolled into view.
   */
  setScrollMargins(margins: { top?: number; bottom?: number }): void
  /**
   * Apply a remote Yjs update. While an IME composition is running the update
   * is queued and applied right after `compositionend`, so a peer's edit never
   * lands mid-composition. Hosts should prefer this over `Y.applyUpdate`.
   */
  applyRemoteUpdate(update: Uint8Array, origin?: unknown): void
  /** Merge a refreshed document in place if it includes the editor's current history. */
  mergeReloadState(doc: Y.Doc, origin?: unknown): boolean
  /**
   * Retry resolving any missing `attachment:<hash>` references and refresh the
   * reading pane placeholders. Called by hosts when attachment data may have
   * arrived (e.g. after sync).
   */
  refreshAttachments(): void
  /** Refresh embeds after the space's attachment names or note titles change. */
  refreshEmbeds(): void
  /** Insert a host-provided image through the same pending/scaling/upload path. */
  insertImageFile(file: ImageFile): void
  /** Remove every `!(attachment:<hash>)` reference from the document. */
  removeAttachment(hash: string): void
  /** Toggle whether pasted/dropped images are kept at original resolution. */
  setOriginalImages(value: boolean): void
  /** Make the document read-only (commands and typing are refused) or editable again. */
  setReadOnly(value: boolean): void
  /** Move the selection to the start of `line` (1-based) and scroll it into view. */
  scrollToLine(line: number): void
  getPosition(): EditorPosition
  restorePosition(position: EditorPosition): void
  topVisibleLine(): number
  /** Remove a stored `|W` / `|WxH` size suffix from the image at `pos`. */
  resetImageSize(pos: number): void
  /** Show touch resize handles on the image at `pos` (mobile host entry point). */
  startImageResize(pos: number): void
}

/**
 * Minimal editing setup shared by live and source modes: basicSetup without
 * the line-number / fold / active-line gutters, without CodeMirror history
 * (Yjs' UndoManager provides undo) and without autocompletion.
 */
function baseExtensions(hooks: {
  undoManager: Y.UndoManager
  getTitles: () => TitleProvider | undefined
  margins: { top: number; bottom: number }
  getNoteHeadings?: HeadingProvider
  onPickImage?: () => void
  onPickAttachment?: () => void
}): Extension[] {
  return [
    // `/` insert menu and `[[` note-title menu (both do their own filtering).
    autocompletion({
      override: [slashCompletion(hooks), wikilinkCompletion(hooks.getTitles, hooks.getNoteHeadings)],
      icons: false,
      defaultKeymap: true,
      closeOnBlur: true
    }),
    // Room for overlays (mobile toolbar) when scrolling the caret into view.
    EditorView.scrollMargins.of(() => ({ top: hooks.margins.top, bottom: hooks.margins.bottom })),
    keepCaretVisible(),
    highlightSpecialChars({
      render(code, description, placeholder) {
        const span = document.createElement('span')
        if (code === 13) {
          // A retained CR belongs to the line ending and takes up no space.
          span.hidden = true
        } else {
          span.className = 'cm-specialChar'
          span.textContent = placeholder
          if (description !== null) {
            span.title = description
            span.setAttribute('aria-label', description)
          }
        }
        return span
      }
    }),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    closeBrackets(),
    rectangularSelection(),
    crosshairCursor(),
    highlightSelectionMatches(),
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap.filter(({ scope }) => scope !== 'editor search-panel'),
      indentWithTab
    ]),
    EditorView.lineWrapping
  ]
}

const quotePrefix = /^(?:[ \t]*>[ \t]?)*/

function listLine(doc: Text, item: SyntaxNode) {
  const from = item.getChild('ListMark')!.from
  const line = doc.lineAt(from)
  const prefix = doc.sliceString(line.from, from)
  const quote = quotePrefix.exec(prefix)![0]
  const text = doc.sliceString(from, line.to).replace(/\r$/, '')
  const [, marker, gap] = /^([-+*]|\d+[.)])([ \t]*)/.exec(text)!
  const task = /^\[[ xX]\](?:[ \t]+|$)/.exec(text.slice(marker.length + gap.length))?.[0] ?? ''
  return { item, from, line, prefix, quote, marker, gap, task, text }
}

function listLineAt(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  const quote = quotePrefix.exec(line.text)![0]
  const from = line.from + quote.length + /^[ \t]*/.exec(line.text.slice(quote.length))![0].length
  const tree = ensureSyntaxTree(state, line.to) ?? syntaxTree(state)
  const item = listItemAtMarker(tree, from)
  return item && listLine(state.doc, item)
}

function listItemAtMarker(tree: ReturnType<typeof syntaxTree>, from: number): SyntaxNode | null {
  for (let node: SyntaxNode | null = tree.resolveInner(from, 1); node; node = node.parent) {
    if (node.name === 'ListItem' && node.getChild('ListMark')?.from === from) return node
  }
  return null
}

function parentListItem(item: SyntaxNode): SyntaxNode | null {
  for (let node = item.parent; node && node.name !== 'Blockquote'; node = node.parent) {
    if (node.name === 'ListItem') return node
  }
  return null
}

function orderedMarks(doc: Text, list: SyntaxNode) {
  return list.getChildren('ListItem').map((item) => {
    const mark = item.getChild('ListMark')!
    return { item, from: mark.from, to: mark.to - 1, number: Number(doc.sliceString(mark.from, mark.to - 1)) }
  })
}

function nextListMarker(doc: Text, item: SyntaxNode, marker: string): string {
  if (item.parent?.name !== 'OrderedList') return marker
  const marks = orderedMarks(doc, item.parent)
  const repeated = marks.length > 1 && marks.every((mark) => mark.number === 1)
  return String(repeated ? 1 : Number(marker.slice(0, -1)) + 1) + marker.slice(-1)
}

function continueList({ state, dispatch }: EditorView): boolean {
  const { main, ranges } = state.selection
  if (state.readOnly || ranges.length !== 1 || !main.empty) return false
  const list = listLineAt(state, main.head)
  if (!list) return false

  const { doc } = state
  const { item, from, line, quote, marker, gap, task, text } = list
  const end = from + (marker + gap + task).trimEnd().length
  if (main.head < end) return false
  let change: { from: number; to: number; insert: string } | undefined
  if (text.trimEnd() === (marker + gap + task).trimEnd()) {
    const parent = parentListItem(item)
    let insert = quote.trimEnd()
    if (parent) {
      const outer = listLine(doc, parent)
      const next = nextListMarker(doc, parent, outer.marker)
      insert = outer.prefix + next + (outer.gap || ' ') + (outer.task ? '[ ] ' : '')
    }
    change = { from: line.from, to: from + text.length, insert }
  } else if (item.parent?.name === 'OrderedList') {
    // Reuse CodeMirror's continuation layout and calculate numbering from the whole old list.
    insertNewlineContinueMarkup({
      state,
      dispatch(tr) {
        tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
          if (inserted.lines === 1) return
          const next = nextListMarker(doc, item, marker)
          const checkbox = task ? '[ ] ' : ''
          const insert = inserted.toString().replace(/\d+[.)]([ \t]*)$/, (_, space) => next + space + checkbox)
          change = { from, to, insert }
        }, true)
      }
    })
  }
  if (!change) return false
  dispatch(
    state.update({
      changes: change,
      selection: { anchor: change.from + change.insert.length },
      scrollIntoView: true,
      userEvent: 'input.list'
    })
  )
  return true
}

type ListIndent = { from: number; to: number; column: number; base: number }

function shiftListBody(doc: Text, item: SyntaxNode, delta: number, indents: Map<number, ListIndent>) {
  if (!delta) return
  const { line, quote, prefix, marker, gap } = listLine(doc, item)
  const depth = (quote.match(/>/g) ?? []).length
  const leading = new RegExp('^((?:[ \\t]*>[ \\t]?){' + depth + '})([ \\t]*)(?=\\S)')
  const contentColumn = countColumn(prefix + marker + gap, 4)
  for (let number = line.number + 1, last = doc.lineAt(item.to).number; number <= last; number++) {
    const body = doc.line(number)
    const match = leading.exec(body.text)
    if (!match || countColumn(match[0], 4) < contentColumn) continue
    const from = body.from + match[1].length
    const indent = indents.get(from) ?? {
      from,
      to: body.from + match[0].length,
      column: countColumn(match[0], 4),
      base: countColumn(match[1], 4)
    }
    indent.column += delta
    indents.set(from, indent)
  }
}

function listIndentChanges(indents: Map<number, ListIndent>) {
  return [...indents.values()].map(({ from, to, column, base }) => ({
    from,
    to,
    insert: ' '.repeat(Math.max(0, column - base))
  }))
}

function changeListNesting({ state, dispatch }: EditorView, outdent: boolean): boolean {
  const { main, ranges } = state.selection
  if (
    state.readOnly ||
    ranges.length !== 1 ||
    state.doc.lineAt(main.from).number !== state.doc.lineAt(main.to).number
  ) {
    return false
  }
  const list = listLineAt(state, main.from)
  if (!list) return false

  const { doc } = state
  const { item, from, line, prefix, quote, marker, gap } = list
  const relative = outdent ? parentListItem(item) : item.prevSibling
  if (relative?.name !== 'ListItem' && !quote) return false

  const quoteColumn = countColumn(quote, 4)
  let column = Math.max(quoteColumn, countColumn(prefix, 4) + getIndentUnit(state) * (outdent ? -1 : 1))
  let next = marker
  if (relative?.name === 'ListItem') {
    const outer = listLine(doc, relative)
    column = countColumn(outdent ? outer.prefix : outer.prefix + outer.marker + (outer.gap || ' '), 4)
    if (item.parent?.name === 'OrderedList') {
      const neighbor = outdent ? relative : relative.lastChild?.lastChild
      const neighborList = neighbor?.parent
      const sibling =
        neighbor?.name === 'ListItem' && neighborList?.name === 'OrderedList' ? listLine(doc, neighbor) : null
      next =
        sibling && sibling.marker.slice(-1) === marker.slice(-1)
          ? nextListMarker(doc, sibling.item, sibling.marker)
          : '1' + marker.slice(-1)
    }
  }
  const indent = ' '.repeat(Math.max(0, column - quoteColumn))
  if (quote + indent === prefix && next === marker) return false

  const indents = new Map<number, ListIndent>()
  const delta = countColumn(quote + indent + next + gap, 4) - countColumn(prefix + marker + gap, 4)
  shiftListBody(doc, item, delta, indents)
  dispatch(
    state.update({
      changes: [
        { from: line.from + quote.length, to: from, insert: indent },
        ...(next === marker ? [] : [{ from, to: from + marker.length, insert: next }]),
        ...listIndentChanges(indents)
      ],
      scrollIntoView: true,
      userEvent: 'input.list'
    })
  )
  return true
}

function renumberOrderedLists(tr: Transaction): TransactionSpec | readonly TransactionSpec[] {
  if (!tr.docChanged || !['input', 'delete'].some((event) => tr.isUserEvent(event))) return tr
  const { startState, newDoc, changes } = tr
  const oldDoc = startState.doc
  let oldTree: ReturnType<typeof syntaxTree> | undefined
  const oldLists = new Map<number, SyntaxNode>()
  changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    const first = oldDoc.lineAt(from)
    const last = oldDoc.lineAt(to)
    const removedMarker = tr.isUserEvent('delete') && /\d+[.)]/.test(oldDoc.sliceString(from, to))
    if (!removedMarker && !tr.isUserEvent('input.list') && inserted.lines === 1 && first.number === last.number) return
    const before = (oldTree ??= ensureSyntaxTree(startState, oldDoc.length) ?? syntaxTree(startState))
    before.iterate({
      from: first.from,
      to: last.to,
      enter: ({ node, name }) => {
        if (name === 'OrderedList' && (node.to < before.length || before.length === oldDoc.length)) {
          oldLists.set(node.from, node)
        }
      }
    })
  })
  if (!oldLists.size) return tr

  // Check both complete sequences because the first changed line can precede a custom marker.
  const end = Math.max(...[...oldLists.values()].map((list) => changes.mapPos(list.to, 1)))
  const tree = ensureSyntaxTree(tr.state, end)
  if (!tree) return tr
  const numberChanges = []
  const indents = new Map<number, ListIndent>()
  const handled = new Set<number>()
  for (const oldList of oldLists.values()) {
    const oldMarks = orderedMarks(oldDoc, oldList)
    const firstNumber = oldMarks[0].number
    if (!oldMarks.every(({ number }, i) => number === firstNumber + i)) continue

    const retained = new Set(
      oldMarks.flatMap(({ from }) => {
        const pos = changes.mapPos(from, 1, MapMode.TrackAfter)
        return pos === null ? [] : [pos]
      })
    )
    let list: SyntaxNode | null = null
    for (const from of retained) {
      const item = listItemAtMarker(tree, from)
      if (item?.parent?.name === 'OrderedList') {
        list = item.parent
        break
      }
    }
    if (!list || handled.has(list.from)) continue
    // Removing a separator can join distinct lists, each with its own numbering.
    const start = changes.mapPos(oldList.from, -1)
    const end = changes.mapPos(oldList.to, 1)
    const newMarks = orderedMarks(newDoc, list).filter(({ from }) => from >= start && from < end)
    if (oldMarks.length === newMarks.length && newMarks.every(({ from }) => retained.has(from))) continue
    handled.add(list.from)
    for (const [index, { item, from, to, number }] of newMarks.entries()) {
      if (number === firstNumber + index) continue
      const insert = String(firstNumber + index)
      numberChanges.push({ from, to, insert })
      shiftListBody(newDoc, item, insert.length - (to - from), indents)
    }
  }

  if (!numberChanges.length) return tr
  return [tr, { changes: [...numberChanges, ...listIndentChanges(indents)], sequential: true }]
}

export function listEditing(): Extension {
  return [
    Prec.high(
      keymap.of([
        { key: 'Enter', run: continueList },
        { key: 'Tab', run: (view) => changeListNesting(view, false), shift: (view) => changeListNesting(view, true) }
      ])
    ),
    EditorState.transactionFilter.of(renumberOrderedLists)
  ]
}

/** Mode-specific look: live preview, or plain source (also used while reading). */
function modeExtensions(mode: EditorMode, options: LivePreviewOptions): Extension {
  return mode === 'live' ? livePreview(options) : sourceModeExtensions(options.mobile === true)
}

/**
 * Zero-specificity guard rules for the reading pane so that nothing in the
 * rendered note can widen it: long words wrap, code blocks and tables scroll
 * inside themselves. Hosts can still override (`:where` adds no specificity).
 */
function ensureReadingBaseStyles(): void {
  if (typeof document === 'undefined' || document.getElementById('peernotes-reading-base')) return
  const style = document.createElement('style')
  style.id = 'peernotes-reading-base'
  style.textContent = [
    ':where(.peernotes-reading){overflow-x:hidden;overflow-wrap:anywhere;min-width:0}',
    ':where(.peernotes-reading) :where(pre){max-width:100%;overflow-x:auto}',
    ':where(.peernotes-reading) :where(table){display:block;max-width:100%;overflow-x:auto}',
    // A full-width table stretches across the page instead of scrolling.
    ':where(.peernotes-reading) :where(table.table-full){display:table;width:100%}',
    ':where(.peernotes-reading) :where(img,video,svg){max-width:100%;height:auto}',
    ':where(.peernotes-reading) :where(.peernotes-mermaid){display:block;max-width:100%;margin:12px 0;overflow-x:auto;text-align:center}',
    ':where(.peernotes-reading) :where(.peernotes-mermaid-graphic){margin-inline:auto}',
    ':where(.peernotes-reading) :where(.peernotes-mermaid-failed,.peernotes-mermaid-pending){text-align:left}',
    ':where(.peernotes-reading) :where(.peernotes-mermaid-pending,.peernotes-mermaid-stale .peernotes-mermaid-graphic){opacity:.6}',
    ':where(.peernotes-reading) :where(.peernotes-mermaid-error){font-size:.85em;color:var(--pn-danger,var(--danger,#cf222e));margin-top:4px}',
    ':where(.peernotes-reading) :where(.image-blocked){display:inline-block;max-width:100%;padding:1px 10px;border:1px dashed currentColor;border-radius:10px;opacity:.7;font-size:.85em}'
  ].join('\n')
  document.head.appendChild(style)
}

/** Window deactivation can leave the editor's DOM element focused. */
function presenceFocus(presence: Presence): Extension {
  return ViewPlugin.fromClass(
    class {
      private readonly window: Window | null
      private readonly onBlur = () => presence.setFocused(false)
      private readonly onFocus: () => void

      constructor(view: EditorView) {
        this.window = view.dom.ownerDocument.defaultView
        this.onFocus = () => {
          if (view.hasFocus) view.dispatch({})
        }
        this.window?.addEventListener('blur', this.onBlur)
        this.window?.addEventListener('focus', this.onFocus)
      }

      update(update: { view: { hasFocus: boolean } }) {
        presence.setFocused(update.view.hasFocus)
      }

      destroy() {
        this.window?.removeEventListener('blur', this.onBlur)
        this.window?.removeEventListener('focus', this.onFocus)
      }
    }
  )
}

/**
 * Re-scroll the caret into view when the visual viewport resizes (the soft
 * keyboard opening on Android / iOS shrinks it without resizing the layout).
 */
function keepCaretVisible(): Extension {
  return ViewPlugin.fromClass(
    class {
      private raf = 0
      private readonly onResize: () => void
      private readonly vv: VisualViewport | null
      private readonly view: EditorView
      constructor(view: EditorView) {
        this.view = view
        this.vv = typeof window !== 'undefined' ? (window.visualViewport ?? null) : null
        this.onResize = () => {
          if (this.raf) cancelAnimationFrame(this.raf)
          this.raf = requestAnimationFrame(() => {
            this.raf = 0
            if (!this.view.hasFocus) return
            this.view.dispatch({ effects: EditorView.scrollIntoView(this.view.state.selection.main, { y: 'nearest' }) })
          })
        }
        this.vv?.addEventListener('resize', this.onResize)
      }
      destroy(): void {
        this.vv?.removeEventListener('resize', this.onResize)
        if (this.raf) cancelAnimationFrame(this.raf)
      }
    }
  )
}

function contextEqual(a: ReportedContext, b: ReportedContext): boolean {
  return (
    a.hasSelection === b.hasSelection &&
    a.list === b.list &&
    a.listDepth === b.listDepth &&
    a.heading === b.heading &&
    a.inCode === b.inCode &&
    a.canUndo === b.canUndo &&
    a.canRedo === b.canRedo &&
    a.bodyFocused === b.bodyFocused &&
    Object.keys(a.formatting).length === Object.keys(b.formatting).length &&
    (Object.keys(a.formatting) as (keyof EditorContext['formatting'])[]).every(
      (id) => a.formatting[id] === b.formatting[id]
    )
  )
}

/**
 * Report the cursor context via `onContext` whenever it changes, coalescing
 * updates within one animation frame so a burst of transactions costs one call.
 */
function contextReporting(undo: Y.UndoManager, onContext?: (ctx: ReportedContext) => void): Extension {
  if (!onContext) return []
  return ViewPlugin.fromClass(
    class {
      private last: ReportedContext | null = null
      private raf = 0
      private disposed = false
      private readonly view: EditorView
      constructor(view: EditorView) {
        this.view = view
        this.schedule()
      }
      update(update: ViewUpdate): void {
        if (
          update.docChanged ||
          update.focusChanged ||
          !update.startState.selection.main.eq(update.state.selection.main) ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.schedule()
        }
      }
      destroy(): void {
        this.disposed = true
        if (this.raf) cancelAnimationFrame(this.raf)
      }
      private schedule(): void {
        if (this.raf !== 0) return
        this.raf = requestAnimationFrame(() => {
          this.raf = 0
          if (this.disposed) return
          const ctx = { ...computeContext(this.view.state, undo), bodyFocused: this.view.hasFocus }
          if (this.last && contextEqual(this.last, ctx)) return
          this.last = ctx
          onContext(ctx)
        })
      }
    }
  )
}

export class Editor implements EditorHandle {
  private positionRestore = 0
  readonly view: EditorView
  private readonly parent: HTMLElement
  private readonly ydoc: Y.Doc
  private readonly ownsDoc: boolean
  private readonly ytext: Y.Text
  private readonly undoManager: Y.UndoManager
  private readonly readingEl: HTMLDivElement
  private wrappedCodeLines = new Set<number>()
  private readonly mobile: boolean
  private readonly noteFind?: NoteFind
  private readonly readingScroll?: ReturnType<typeof watchReadingScroll>
  private readonly onOutlinePositionChange?: (line: number) => void
  private readingOutlineTop = 0
  private readonly onReadingOutlineScroll = () => {
    if (this.readingEl.scrollTop !== this.readingOutlineTop) this.reportReadingOutline()
  }
  private readonly typographyCompartment = new Compartment()
  private writingFocus: WritingFocus | null = null
  private typewriter = false
  private findRefreshQueued = false
  private readonly modeCompartment = new Compartment()
  private readonly spellCheckCompartment = new Compartment()
  private readonly readOnlyCompartment = new Compartment()
  private readonly presenceClassCompartment = new Compartment()
  private readonly observer: (event: Y.YTextEvent) => void
  private readonly presence: Presence
  private readonly readingFootnotes: ReturnType<typeof bindReadingFootnotes>
  private readonly wikilinkHover?: ReturnType<typeof bindWikilinkHover>
  private readonly onReadingClick: (event: MouseEvent) => void
  private onChange: ((text: string) => void) | undefined
  private onContext: ((ctx: ReportedContext) => void) | undefined
  private webImages: boolean
  private titleProvider: TitleProvider | undefined
  private embedTitles = new Map<string, string>()
  private embedTitleRequest = 0
  private hasEmbeds = false
  private readonly embedResolvers: EmbedResolvers
  private showCursors: boolean
  private readonly margins = { top: 0, bottom: 0 }
  private readonly remoteQueue: { update: Uint8Array; origin: unknown }[] = []
  private remoteTimer: ReturnType<typeof setTimeout> | null = null
  private readonly onCompositionEnd: () => void
  private mode: EditorMode
  private readingTimer: ReturnType<typeof setTimeout> | null = null
  private readingTaskDoc?: Text
  private stopReadingDiagramTheme?: () => void
  private notifyQueued = false
  private destroyed = false
  private readonly resolveAttachment?: (hash: string) => Promise<string | null>
  private readonly readingPending = new Set<string>()
  private readonly readingPlaceholders = new Map<string, HTMLElement[]>()
  // Reading-mode retry bookkeeping: the pending per-hash automatic retry
  // timers (same bounded delays as live preview), cleared on destroy.
  private readonly readingTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(params: CreateEditorParams) {
    if (!params.parent) throw new Error('createEditor: `parent` is required')

    const options = params.options ?? {}
    this.onChange = options.onChange
    this.onOutlinePositionChange = options.onOutlinePositionChange
    this.onContext = options.onContext
    this.resolveAttachment = options.resolveAttachment
    this.embedResolvers = {
      resolveAttachmentName: options.resolveAttachmentName,
      resolveNoteTitle: (name) => this.embedTitles.get(name.trim().toLowerCase())
    }
    this.parent = params.parent
    this.mode = options.mode ?? 'live'
    this.webImages = options.webImages === true
    const spellCheckOn = options.spellCheck === true
    this.titleProvider = options.getNoteTitles
    this.mobile = options.mobile === true
    if (this.mobile) {
      this.parent.classList.add('pn-mobile-editor')
      this.parent.classList.toggle('pn-source', this.mode === 'source')
      applyTypography(this.parent, defaultTypography)
    }

    // --- Yjs side ------------------------------------------------------
    this.ownsDoc = !params.doc
    this.ydoc = params.doc ?? new Y.Doc()
    this.ytext = this.ydoc.getText(MD_KEY)
    // Seed before the UndoManager exists, so Ctrl+Z right after opening a
    // note can't wipe the seeded content (pre-attach changes aren't tracked).
    if (this.ownsDoc && params.initialText) this.ytext.insert(0, params.initialText)
    this.undoManager = new Y.UndoManager(this.ytext)

    // --- Presence / live cursors --------------------------------------------
    this.presence = createPresence(this.ydoc, { onPresence: options.onPresence })
    this.showCursors = true

    // --- CodeMirror side ----------------------------------------------------
    this.view = new EditorView({
      parent: params.parent,
      // ySync pushes changes into the view but never performs an initial
      // pull, so the CM doc must start from the same snapshot as the Y.Text
      // (seeded internal doc or already-populated host doc).
      state: EditorState.create({
        doc: this.ytext.toString(),
        extensions: [
          // y-codemirror uses raw Y.Text offsets. Split only on LF so CRLF
          // retains both characters, including in updates received after binding.
          // CodeMirror inserts LF when typing, so edited notes may have mixed endings.
          EditorState.lineSeparator.of('\n'),
          calloutFolds,
          ...baseExtensions({
            undoManager: this.undoManager,
            getTitles: () => this.titleProvider,
            margins: this.margins,
            getNoteHeadings: options.getNoteHeadings,
            onPickImage: options.onPickImage,
            onPickAttachment: options.onPickAttachment
          }),
          listEditing(),
          markdown({
            base: markdownLanguage,
            codeLanguages: languages,
            extensions: [frontMatterExtension, highlightSyntax],
            // Smart paste is the only URL-over-selection
            // handler; the built-in one also rewrites `www.` / `mailto:`.
            pasteURLAsLink: false
          }),
          autoformat(this.undoManager),
          Prec.high(smartPaste(this.undoManager)),
          ...(this.mobile ? [] : [Prec.high(keymap.of(plainPasteKeymap))]),
          Prec.high(
            imagePasteAndDrop({
              onInsertImage: options.onInsertImage,
              onInsertAttachment: options.onInsertAttachment,
              originalImages: options.originalImages,
              undoManager: this.undoManager,
              onPendingChange: () => {
                if (this.mode === 'reading') this.scheduleReadingRender()
              }
            })
          ),
          // Yjs undo owns Ctrl+Z / Ctrl+Y (no CodeMirror history extension is
          // installed); give it priority over the default keymap.
          Prec.high(keymap.of(yUndoManagerKeymap)),
          // Table cell navigation; each binding falls through outside a table.
          Prec.high(keymap.of(tableKeymap)),
          options.allowBodyClear ? bodyClearFilter(options.allowBodyClear) : [],
          yCollab(this.ytext, this.presence.awareness, { undoManager: this.undoManager }),
          this.presenceClassCompartment.of(EditorView.editorAttributes.of({ class: 'peernotes-show-cursors' })),
          presenceLabels(this.presence.awareness),
          presenceFocus(this.presence),
          this.modeCompartment.of(modeExtensions(this.mode, this.liveOptions())),
          this.spellCheckCompartment.of(spellCheckExtension(spellCheckOn)),
          this.readOnlyCompartment.of(EditorState.readOnly.of(false)),
          this.typographyCompartment.of([]),
          EditorView.contentAttributes.of({ 'aria-label': 'Note body' }),
          ...(options.onFindResult
            ? [
                findMarks,
                EditorView.updateListener.of((update) => {
                  if (update.docChanged && this.mode !== 'reading') this.scheduleFindRefresh()
                })
              ]
            : []),
          ...(this.onOutlinePositionChange
            ? [
                EditorView.updateListener.of(({ docChanged, selectionSet }) => {
                  if (this.mode !== 'reading' && (docChanged || selectionSet)) this.reportCaretLine()
                })
              ]
            : []),
          contextReporting(this.undoManager, this.onContext),
          options.onWritingStats ? writingStatisticsReporting(options.onWritingStats) : []
        ]
      })
    })

    // Remote updates queued during an IME composition are applied just after
    // it ends (CodeMirror finishes its own compositionend work first).
    this.onCompositionEnd = () => this.scheduleRemoteFlush()
    this.view.contentDOM.addEventListener('compositionend', this.onCompositionEnd)

    // --- Reading pane ---------------------------------------------------------
    this.readingEl = document.createElement('div')
    this.readingEl.className = 'peernotes-reading'
    ensureReadingBaseStyles()
    this.readingEl.style.overflow = 'auto'
    // Focusable via focus() only, not in the tab order.
    this.readingEl.tabIndex = -1
    if (this.onOutlinePositionChange) {
      this.readingEl.addEventListener('scroll', this.onReadingOutlineScroll, { passive: true })
    }
    if (options.onFindResult) {
      this.noteFind = new NoteFind(
        this.view,
        this.readingEl,
        () => this.mode === 'reading',
        options.onFindResult,
        options.findTitleElement,
        this.undoManager
      )
    }
    if (this.mobile && options.onReadingScroll) {
      this.readingScroll = watchReadingScroll(this.readingEl, options.onReadingScroll)
    }

    this.readingFootnotes = bindReadingFootnotes(this.readingEl, this.mobile)
    if (options.loadWikilinkPreview && !this.mobile) {
      this.wikilinkHover = bindWikilinkHover(this.parent, this.view, () => this.mode, options.loadWikilinkPreview, {
        ...this.embedResolvers,
        imageUrl: (hash) =>
          this.view.state.field(attachmentCacheField, false)?.get(hash)?.url ??
          this.readingEl.querySelector<HTMLImageElement>(`img[data-peernotes-attachment="${hash}"]`)?.src
      })
    }
    this.readingEl.addEventListener(
      'toggle',
      (event) => {
        const details = event.target
        if (details instanceof HTMLDetailsElement && details.hasAttribute('data-callout-fold')) {
          details.firstElementChild?.setAttribute('aria-expanded', String(details.open))
        }
      },
      true
    )
    this.onReadingClick = (event: MouseEvent) => {
      if (this.readingFootnotes.click(event)) return
      if (openEmbedAction(event) || (this.mobile && openAttachmentLink(event))) return
      const target = event.target
      const wrap = target instanceof Element ? target.closest<HTMLButtonElement>('button[data-pn-wrap-code]') : null
      if (wrap) {
        const line = Number(wrap.dataset.pnWrapCode)
        const wrapped = !this.wrappedCodeLines.has(line)
        if (wrapped) this.wrappedCodeLines.add(line)
        else this.wrappedCodeLines.delete(line)
        wrap.closest('.pn-code-block')?.classList.toggle('pn-code-wrapped', wrapped)
        wrap.setAttribute('aria-pressed', String(wrapped))
        options.onCodeWrap?.(line, wrapped)
        return
      }
      const copy = target instanceof Element ? target.closest<HTMLButtonElement>('button[data-pn-copy-code]') : null
      if (copy) {
        void copyReadingCode(copy, options.onCopyText)
        return
      }
      if (target instanceof HTMLElement && target.dataset.pnRetryImage) {
        event.preventDefault()
        retryPendingImage(this.view, target.dataset.pnRetryImage)
        return
      }
      if (target instanceof HTMLElement && target.dataset.pnPendingImage) {
        event.preventDefault()
        removePendingImage(this.view, target.dataset.pnPendingImage)
        return
      }
      if (this.mobile && target instanceof HTMLInputElement && target.dataset.pnTask) {
        if (toggleReadingTask(this.view, this.readingTaskDoc, target.dataset.pnTask)) {
          // Toggling a marker keeps all source locations valid for the next tap.
          this.readingTaskDoc = this.view.state.doc
        } else event.preventDefault()
        return
      }
      const a = target instanceof Element ? target.closest('a') : null
      if (!a) {
        const img = target instanceof HTMLElement ? target.closest<HTMLElement>('.pn-attachment-open') : null
        if (img?.dataset.peernotesAttachment) {
          event.preventDefault()
          this.readingEl.dispatchEvent(
            new CustomEvent('peernotes:open-image', {
              detail: { hash: img.dataset.peernotesAttachment, trigger: img },
              bubbles: true
            })
          )
        }
        return
      }
      if (a.hasAttribute('data-wikilink')) {
        event.preventDefault()
        this.readingEl.dispatchEvent(
          new CustomEvent('peernotes:open-wikilink', {
            detail: { target: a.getAttribute('data-wikilink')! },
            bubbles: true
          })
        )
        return
      }
      if (this.mobile && a.dataset.tag) {
        event.preventDefault()
        this.readingEl.dispatchEvent(
          new CustomEvent('peernotes:open-tag', { detail: { tag: a.dataset.tag }, bubbles: true })
        )
        return
      }
      const href = a.getAttribute('href')
      if (href !== null) {
        event.preventDefault()
        if (/^https?:\/\//i.test(href)) {
          this.readingEl.dispatchEvent(new CustomEvent('peernotes:open-link', { detail: { href }, bubbles: true }))
        }
        return
      }
      event.preventDefault()
    }
    this.readingEl.addEventListener('click', this.onReadingClick)

    // --- Text-change fan-out: onChange + reading refresh ----------------------
    this.observer = (event) => {
      if (this.destroyed) return
      if (event.transaction.local && this.view.hasFocus) this.presence.markTyping()
      if (this.onChange && !this.notifyQueued) {
        this.notifyQueued = true
        queueMicrotask(() => {
          this.notifyQueued = false
          if (!this.destroyed) this.onChange?.(this.ytext.toString())
        })
      }
      if (this.mode === 'reading') this.scheduleReadingRender()
      if (!this.hasEmbeds) this.loadEmbedTitles()
    }
    this.ytext.observe(this.observer)
    this.loadEmbedTitles()

    if (this.mode === 'reading') this.enterReading()
    else this.reportCaretLine()
  }

  getText(): string {
    return this.ytext.toString()
  }

  getSelection(): EditorSelection {
    const { state } = this.view
    const { from, to } = state.selection.main
    return { from, to, text: state.sliceDoc(from, to) }
  }

  applyAiEdit(edit: AiEdit): boolean {
    if (this.destroyed || this.view.state.readOnly || this.view.compositionStarted) return false
    return applyAiEdit(this.ydoc, this.ytext, this.undoManager, edit)
  }

  setText(text: string): void {
    // One transaction → one CM update, one onChange. The default (null)
    // origin is tracked by the UndoManager, so a setText is undoable.
    this.ydoc.transact(() => {
      const len = this.ytext.length
      if (len > 0) this.ytext.delete(0, len)
      if (text) this.ytext.insert(0, text)
    })
  }

  setMode(mode: EditorMode): void {
    if (this.mode === mode) return
    const prev = this.mode
    const position = prev === 'reading' || mode === 'reading' ? this.getPosition() : undefined
    this.wikilinkHover?.clear()
    this.mode = mode
    if (this.mobile) this.parent.classList.toggle('pn-source', mode === 'source')
    if (prev === 'reading') this.exitReading()
    if (mode === 'reading') this.enterReading()
    // Reconfigure only when the live <-> source/reading flavour changed.
    if ((prev === 'live') !== (mode === 'live')) {
      this.view.dispatch({
        effects: this.modeCompartment.reconfigure(modeExtensions(mode, this.liveOptions()))
      })
    }
    if (mode !== 'reading') this.reportCaretLine()
    if (this.mobile || ((this.writingFocus || this.typewriter) && (prev === 'reading') !== (mode === 'reading'))) {
      this.updateTypographyExtensions()
    }
    if (position) {
      if (mode === 'reading') this.restorePosition(position, this.noteFind ? { revealFind: true } : undefined)
      else this.restorePosition(position, { keepSelectionInView: true })
    }
    if (prev === 'reading') this.noteFind?.refresh(true)
  }

  setTypography(typography: Typography): void {
    if (this.destroyed || !this.mobile) return
    applyTypography(this.parent, typography)
    this.setWritingModes(typography.focus ? 'paragraph' : null, typography.typewriter)
    this.view.requestMeasure()
  }

  setWritingModes(focus: WritingFocus | null, typewriter: boolean): void {
    if (this.destroyed || (focus === this.writingFocus && typewriter === this.typewriter)) return
    this.writingFocus = focus
    this.typewriter = typewriter
    this.updateTypographyExtensions()
  }

  find(query: string, direction: FindDirection, options?: FindOptions, title?: string): void {
    if (!this.destroyed) this.noteFind?.search(query, direction, options, title)
  }

  replaceFind(replacement: string, all: boolean): void {
    if (!this.destroyed) this.noteFind?.replace(replacement, all)
  }

  closeFind(restoreFocus?: boolean): void {
    if (!this.destroyed) this.noteFind?.close(restoreFocus)
  }

  private updateTypographyExtensions(): void {
    const extensions: Extension[] = []
    if (this.mode !== 'reading') {
      if (this.typewriter) extensions.push(typewriterScrolling)
      if (this.writingFocus) extensions.push(this.writingFocus === 'sentence' ? focusSentence : focusParagraph)
    }
    this.view.dispatch({ effects: this.typographyCompartment.reconfigure(extensions) })
  }

  private scheduleFindRefresh(): void {
    if (this.findRefreshQueued) return
    this.findRefreshQueued = true
    queueMicrotask(() => {
      this.findRefreshQueued = false
      if (!this.destroyed && this.mode !== 'reading') this.noteFind?.refresh()
    })
  }

  setWebImages(on: boolean): void {
    if (this.webImages === on) return
    this.webImages = on
    // No-op in source mode (the live field is not installed); live picks the
    // value up from the effect, and a later switch to live from the option.
    if (!this.destroyed) this.view.dispatch({ effects: setWebImagesEffect.of(on) })
    if (this.mode === 'reading') this.renderReading()
  }

  setSpellCheck(on: boolean): void {
    if (this.destroyed) return
    this.view.dispatch({ effects: this.spellCheckCompartment.reconfigure(spellCheckExtension(on)) })
  }

  setNoteTitles(provider: TitleProvider | null): void {
    this.titleProvider = provider ?? undefined
    this.loadEmbedTitles()
  }

  private liveOptions(): LivePreviewOptions {
    return {
      ...this.embedResolvers,
      mobile: this.mobile,
      webImages: this.webImages,
      undoManager: this.undoManager,
      resolveAttachment: this.resolveAttachment
    }
  }

  private loadEmbedTitles(): void {
    this.hasEmbeds = this.getText().includes('![[')
    if (!this.hasEmbeds) return
    const request = ++this.embedTitleRequest
    const provider = this.titleProvider
    void Promise.resolve()
      .then(() => provider?.() ?? [])
      .then((titles) => {
        if (this.destroyed || request !== this.embedTitleRequest) return
        const next = new Map(titles.map((title) => [title.trim().toLowerCase(), title]))
        if (
          next.size === this.embedTitles.size &&
          [...next].every(([key, title]) => this.embedTitles.get(key) === title)
        )
          return
        this.embedTitles = next
        this.redrawEmbeds()
      })
      .catch(() => {})
  }

  private redrawEmbeds(): void {
    if (this.mode === 'live') this.view.dispatch({ effects: refreshEmbedsEffect.of() })
    if (this.mode === 'reading') this.scheduleReadingRender()
  }

  refreshEmbeds(): void {
    if (this.destroyed) return
    this.loadEmbedTitles()
    if (this.hasEmbeds) this.redrawEmbeds()
  }

  setScrollMargins(margins: { top?: number; bottom?: number }): void {
    if (margins.top !== undefined) this.margins.top = Math.max(0, margins.top)
    if (margins.bottom !== undefined) this.margins.bottom = Math.max(0, margins.bottom)
    if (this.destroyed) return
    this.view.requestMeasure()
    if (this.view.hasFocus) {
      this.view.dispatch({ effects: EditorView.scrollIntoView(this.view.state.selection.main, { y: 'nearest' }) })
    }
  }

  applyRemoteUpdate(update: Uint8Array, origin: unknown = 'peernotes-remote'): void {
    if (this.destroyed) return
    if (this.view.compositionStarted || this.remoteQueue.length > 0) {
      // Keep arrival order: nothing jumps the queue while one is pending.
      this.remoteQueue.push({ update, origin })
      if (!this.view.compositionStarted) this.scheduleRemoteFlush()
      return
    }
    Y.applyUpdate(this.ydoc, update, origin)
  }

  mergeReloadState(doc: Y.Doc, origin: unknown = 'peernotes-remote'): boolean {
    if (this.destroyed) return false
    // A membership reload can revoke deletions as well as inserts.
    if (!Y.snapshotContainsUpdate(Y.snapshot(doc), Y.encodeStateAsUpdate(this.ydoc))) return false

    // Queued live updates can predate the refresh and include rejected edits.
    this.remoteQueue.length = 0
    if (this.remoteTimer !== null) {
      clearTimeout(this.remoteTimer)
      this.remoteTimer = null
    }
    this.applyRemoteUpdate(Y.encodeStateAsUpdate(doc), origin)
    return true
  }

  private scheduleRemoteFlush(): void {
    if (this.remoteTimer !== null) clearTimeout(this.remoteTimer)
    this.remoteTimer = setTimeout(() => {
      this.remoteTimer = null
      if (this.destroyed) return
      if (this.view.compositionStarted) return this.scheduleRemoteFlush()
      const queued = this.remoteQueue.splice(0)
      for (const { update, origin } of queued) Y.applyUpdate(this.ydoc, update, origin)
    }, 60)
  }

  focus(): void {
    if (this.mode === 'reading') this.readingEl.focus({ preventScroll: true })
    else this.view.focus()
  }

  getYDoc(): Y.Doc {
    return this.ydoc
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    if (this.readingTimer !== null) {
      clearTimeout(this.readingTimer)
      this.readingTimer = null
    }
    for (const timer of this.readingTimers.values()) clearTimeout(timer)
    this.readingTimers.clear()
    this.readingPending.clear()
    this.readingPlaceholders.clear()
    if (this.remoteTimer !== null) clearTimeout(this.remoteTimer)
    this.remoteQueue.length = 0
    this.view.contentDOM.removeEventListener('compositionend', this.onCompositionEnd)
    this.ytext.unobserve(this.observer)
    this.stopReadingDiagramTheme?.()
    this.readingEl.removeEventListener('click', this.onReadingClick)
    this.noteFind?.destroy()
    this.readingScroll?.destroy()
    this.wikilinkHover?.destroy()
    this.readingEl.removeEventListener('scroll', this.onReadingOutlineScroll)
    this.readingEl.remove()
    this.view.destroy()
    this.undoManager.destroy()
    this.presence.destroy()
    // Only the internal doc is ours to destroy; a host-supplied doc may be
    // bound to other editors / sync providers.
    if (this.ownsDoc) this.ydoc.destroy()
  }

  private enterReading(): void {
    // Attach first: diagrams pick their theme from the pane's background.
    if (!this.readingEl.isConnected) this.parent.appendChild(this.readingEl)
    // CodeMirror's base theme sets `display: flex !important`, so a plain inline
    // `display: none` loses; the editor would stay visible above the reading pane.
    this.view.dom.style.setProperty('display', 'none', 'important')
    this.renderReading()
    this.stopReadingDiagramTheme = observeDiagramTheme(this.readingEl, () => {
      void renderDiagrams(this.readingEl, this.mobile)
    })
    this.readingScroll?.reset()
  }

  private exitReading(): void {
    this.stopReadingDiagramTheme?.()
    this.stopReadingDiagramTheme = undefined
    this.readingScroll?.reset()
    this.readingPlaceholders.clear()
    this.readingEl.remove()
    this.readingFootnotes.clear()
    this.readingEl.replaceChildren()
    this.view.dom.style.removeProperty('display')
    this.view.requestMeasure()
  }

  setWrappedCodeLines(lines: number[]): void {
    this.wrappedCodeLines = new Set(lines)
    if (this.mode === 'reading') this.renderReading()
  }

  private renderReading(): void {
    this.readingFootnotes.clear()
    this.wikilinkHover?.clear()
    const doc = this.view.state.doc
    const active = this.readingEl.ownerDocument.activeElement
    const activeTask =
      doc === this.readingTaskDoc && active instanceof HTMLInputElement && this.readingEl.contains(active)
        ? active.dataset.pnTask
        : undefined
    const content = this.readingEl.ownerDocument.createElement('template')
    content.innerHTML = renderMarkdown(doc.toString(), {
      ...this.embedResolvers,
      webImages: this.webImages,
      mobileReading: this.mobile,
      wrappedCodeLines: this.wrappedCodeLines,
      // Line anchors let scrollToLine / topVisibleLine work in Reading mode.
      lineAnchors: true,
      editableTasks: this.mobile && !this.view.state.readOnly,
      editablePendingImages: !this.view.state.readOnly,
      pendingImageStatuses: pendingStatuses(this.view.state)
    }).html
    if (this.wikilinkHover) {
      content.content.querySelectorAll<HTMLAnchorElement>('a[data-wikilink]').forEach((link) => {
        link.href = '#'
        link.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter')
      })
    }
    if (this.mobile) {
      for (const tag of Array.from(content.content.querySelectorAll<HTMLAnchorElement>('a[data-tag]'))) tag.href = '#'
    }
    for (const placeholder of Array.from(content.content.querySelectorAll<HTMLElement>('[data-pn-active-upload]'))) {
      const card = readingPhotoCard(this.view, placeholder.dataset.pnActiveUpload!, () =>
        this.readingEl.focus({ preventScroll: true })
      )
      if (card) placeholder.replaceWith(card)
    }
    mountReadingDiagrams(this.readingEl, content.content)
    this.readingTaskDoc = doc
    if (activeTask) {
      this.readingEl.querySelector<HTMLInputElement>(`[data-pn-task="${activeTask}"]`)?.focus({ preventScroll: true })
    }
    this.noteFind?.refresh()
    this.indexReadingPlaceholders()
    this.fillAttachmentPlaceholders()
    void renderDiagrams(this.readingEl, this.mobile)
    this.reportReadingOutline()
  }

  private indexReadingPlaceholders(): void {
    this.readingPlaceholders.clear()
    if (!this.resolveAttachment) return
    for (const el of Array.from(this.readingEl.querySelectorAll<HTMLElement>('.peernotes-attachment-placeholder'))) {
      const hash = el.dataset.peernotesAttachment
      if (!hash) continue
      const placeholders = this.readingPlaceholders.get(hash)
      if (placeholders) placeholders.push(el)
      else this.readingPlaceholders.set(hash, [el])
    }
  }

  private fillAttachmentPlaceholders(): void {
    for (const hash of this.readingPlaceholders.keys()) {
      if (!this.readingTimers.has(hash)) void this.resolveReadingAttachment(hash, 0)
    }
  }

  private async resolveReadingAttachment(hash: string, attempt: number): Promise<void> {
    if (this.destroyed || !this.resolveAttachment || this.readingPending.has(hash)) return
    this.readingPending.add(hash)
    let url: string | null
    try {
      url = await this.resolveAttachment(hash)
    } catch {
      url = null
    } finally {
      this.readingPending.delete(hash)
    }
    if (this.destroyed || this.mode !== 'reading') return

    // A render may have replaced the pane's contents while the read was pending.
    const placeholders = this.readingPlaceholders.get(hash)
    if (!placeholders) return
    if (!url) {
      for (const el of placeholders) el.textContent = 'Image not available yet'
      this.scheduleReadingRetry(hash, attempt)
      return
    }
    this.readingPlaceholders.delete(hash)
    for (const el of placeholders) {
      const img = document.createElement('img')
      img.className = 'peernotes-reading-image'
      img.src = url
      const caption = el.dataset.pnEmbedImage ?? el.closest('figure')?.querySelector('figcaption')?.textContent
      img.alt = caption ?? el.textContent ?? ''
      img.loading = 'lazy'
      img.dataset.peernotesAttachment = hash
      const dw = el.dataset.w
      const dh = el.dataset.h
      if (dw) {
        const width = Number.parseInt(dw, 10)
        const height = dh ? Number.parseInt(dh, 10) : undefined
        img.style.width = `${width}px`
        img.style.height = 'auto'
        img.style.aspectRatio = height === undefined ? '' : `${width} / ${height}`
        img.style.maxWidth = '100%'
      }
      const button = document.createElement('button')
      button.type = 'button'
      button.className =
        el.dataset.pnEmbedImage === undefined ? 'pn-attachment-open' : 'pn-attachment-open pn-embed-image'
      button.dataset.peernotesAttachment = hash
      button.setAttribute('aria-label', caption ? `Open image: ${caption}` : 'Open image')
      button.appendChild(img)
      el.replaceWith(button)
    }
  }

  private scheduleReadingRetry(hash: string, attempt: number): void {
    const delay = nextRetryDelay(attempt)
    if (delay === null) return
    const timer = setTimeout(() => {
      this.readingTimers.delete(hash)
      if (this.destroyed || this.mode !== 'reading' || !this.readingPlaceholders.has(hash)) return
      void this.resolveReadingAttachment(hash, attempt + 1)
    }, delay)
    this.readingTimers.set(hash, timer)
  }

  refreshAttachments(): void {
    if (this.destroyed) return
    this.view.dispatch({ effects: refreshAttachmentsEffect.of() })
    if (this.mode === 'reading') this.fillAttachmentPlaceholders()
  }

  insertImageFile(file: ImageFile): void {
    if (this.destroyed) return
    insertImageFile(this.view, file)
  }

  removeAttachment(hash: string): void {
    if (this.destroyed) return
    runFormatCommand(this.view, 'removeImage', hash)
  }

  setReadOnly(value: boolean): void {
    if (this.destroyed || this.view.state.readOnly === value) return
    this.view.dispatch({ effects: this.readOnlyCompartment.reconfigure(EditorState.readOnly.of(value)) })
    if (this.mode === 'reading') this.renderReading()
  }

  setOriginalImages(value: boolean): void {
    if (this.destroyed) return
    this.view.dispatch({ effects: setOriginalImagesEffect.of(value === true) })
  }

  applyPresence(update: string): void {
    if (this.destroyed) return
    this.presence.apply(update)
  }

  setPresenceUser(name: string, personId: string): void {
    if (this.destroyed) return
    this.presence.setUser(name, personId)
  }

  setShowCursors(show: boolean): void {
    if (this.destroyed || this.showCursors === show) return
    this.showCursors = show
    this.presence.setEnabled(show)
    this.view.dispatch({
      effects: this.presenceClassCompartment.reconfigure(
        EditorView.editorAttributes.of({ class: show ? 'peernotes-show-cursors' : 'peernotes-hide-cursors' })
      )
    })
  }

  private reportCaretLine(): void {
    const { state } = this.view
    this.onOutlinePositionChange?.(state.doc.lineAt(state.selection.main.head).number)
  }

  private reportReadingOutline(): void {
    this.readingOutlineTop = this.readingEl.scrollTop
    this.onOutlinePositionChange?.(readingOutlineLine(this.readingEl))
  }

  scrollToLine(line: number): void {
    if (this.destroyed) return
    this.positionRestore++
    if (this.mode === 'reading') {
      this.scrollReadingToLine(line)
      // A heading near the end may be unable to align with the top of the pane.
      this.readingOutlineTop = this.readingEl.scrollTop
      this.onOutlinePositionChange?.(line)
    } else {
      runFormatCommand(this.view, 'scrollToLine', String(Math.max(1, line)))
    }
  }

  private scrollReadingToLine(line: number): void {
    const blocks = this.readingEl.querySelectorAll<HTMLElement>('[data-pn-line]')
    let target = blocks[0]
    for (const block of Array.from(blocks)) {
      if (Number(block.dataset.pnLine) > line) break
      target = block
    }
    target?.scrollIntoView({ block: 'start', inline: 'nearest' })
  }

  getPosition(): EditorPosition {
    const { anchor, head } = this.view.state.selection.main
    return { line: this.topVisibleLine(), anchor, head }
  }

  restorePosition(position: EditorPosition, options?: { keepSelectionInView?: boolean; revealFind?: boolean }): void {
    if (this.destroyed) return
    const restore = ++this.positionRestore
    const { doc } = this.view.state
    const line = Math.min(position.line, doc.lines)
    const anchor = Math.min(position.anchor, doc.length)
    const head = Math.min(position.head, doc.length)
    const win = this.view.dom.ownerDocument.defaultView
    if (this.mode === 'reading') {
      this.view.dispatch({ selection: { anchor, head } })
      const scroll = () => {
        if (this.destroyed || restore !== this.positionRestore) return
        if (line === 1) this.readingEl.scrollTop = 0
        else this.scrollReadingToLine(line)
        // Reveal an active match after restoring the viewport, including on Android's next frame.
        if (options?.revealFind) this.noteFind?.refresh(true)
        this.readingScroll?.reset()
        if (this.onOutlinePositionChange) this.reportReadingOutline()
      }
      // Android moves the title into the new scroll surface after changing modes.
      if (this.mobile && win) win.requestAnimationFrame(scroll)
      else scroll()
      return
    }
    this.view.dispatch({
      selection: { anchor, head },
      effects: EditorView.scrollIntoView(doc.line(line).from, { y: 'start', yMargin: 0 })
    })
    if (!options?.keepSelectionInView) return
    const selection = this.view.state.selection
    // CodeMirror measures and scrolls the newly visible editor on its next frame.
    win?.requestAnimationFrame(() => {
      const { view } = this
      if (this.destroyed || restore !== this.positionRestore || view.state.selection !== selection) return
      const caret = view.coordsAtPos(head)
      const scroller = view.scrollDOM
      const top = scroller.getBoundingClientRect().top + scroller.clientTop
      if (caret && caret.bottom > top && caret.top < top + scroller.clientHeight) return
      view.dispatch({ selection: { anchor: view.state.doc.line(this.topVisibleLine()).from } })
    })
  }

  topVisibleLine(): number {
    if (this.mode === 'reading') return readingLineAtTop(this.readingEl)
    const { scrollDOM, state } = this.view
    const top = scrollDOM.getBoundingClientRect().top + scrollDOM.clientTop
    const block = this.view.lineBlockAtHeight(top - this.view.documentTop)
    return state.doc.lineAt(block.from).number
  }

  resetImageSize(pos: number): void {
    if (this.destroyed) return
    setImageSize(this.view, pos, null)
  }

  startImageResize(pos: number): void {
    if (this.destroyed) return
    beginImageResize(this.view, pos)
  }

  private scheduleReadingRender(): void {
    if (this.readingTimer !== null) return
    this.readingTimer = setTimeout(() => {
      this.readingTimer = null
      if (!this.destroyed && this.mode === 'reading') this.renderReading()
    }, READING_REFRESH_MS)
  }
}

/**
 * Create a Yjs-backed CodeMirror 6 Markdown editor inside `parent`.
 *
 * With `doc` the editor binds to that doc's `getText('md')` (source of truth,
 * not seeded from `initialText`); without it the editor creates an internal
 * Y.Doc seeded with `initialText` — the handle is always Yjs-backed, which
 * keeps undo, `setText` and the reading view uniform across both paths.
 */
export function createEditor(params: CreateEditorParams): EditorHandle {
  return new Editor(params)
}
