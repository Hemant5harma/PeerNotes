// CodeMirror live-preview extension (Obsidian-style "Live Preview").
//
// The live syntax tree drives visible inline decorations and block widgets.
// Marker replacements are atomic, and reveal their source near the selection.

import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import {
  Facet,
  MapMode,
  Prec,
  StateEffect,
  StateField,
  type ChangeDesc,
  type EditorState,
  type Extension,
  type Range,
  type Text,
  type TransactionSpec
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  keymap,
  type DecorationSet,
  type ViewUpdate
} from '@codemirror/view'
import { TreeFragment, type ChangedRange, type SyntaxNode } from '@lezer/common'
import {
  CALLOUT_ICONS,
  frontMatterTouched,
  imagePlaceholderText,
  isRemoteImageUrl,
  renderCellHtml,
  scanFrontMatter,
  scanTables,
  mermaidFromSyntax,
  tableFromSyntax,
  type CalloutKind,
  type FrontMatterBlock,
  type MermaidBlock,
  type TableBlock,
  type TableCell,
  type TableMeta
} from './live-preview-blocks.ts'
import { yUndoManagerKeymap } from 'y-codemirror.next'
import type { UndoManager } from 'yjs'
import {
  MIN_COLUMN_WIDTH,
  planMoveColumn,
  planMoveRow,
  planSetCell,
  planSetWidths,
  planTableOp,
  tableAt,
  type TableOp
} from './table-edit.ts'
import type { FormatPlan } from './format.ts'
import { findMarks, findRangesIn, markTableCellMatches, type FindRange } from './note-find.ts'
import {
  cachedDiagram,
  diagramHeight,
  fillDiagram,
  fillPending,
  observeDiagramTheme,
  pickTheme,
  rememberHeight,
  renderDiagram,
  type DiagramResult,
  type DiagramTheme
} from './mermaid-render.ts'
import {
  FRONT_MATTER_RE,
  nodeSource,
  parsedCallout,
  parseLiveMarkdown,
  syntaxDecorations,
  taskBox,
  type DecorationSpec,
  type LiveSyntax
} from './live-preview-scan.ts'
import {
  decodeMarkdownText,
  embedTarget,
  previewImage,
  renderEmbedSource,
  renderPreviewCell,
  resolveEmbedAttachment,
  type EmbedResolvers,
  type LiveFootnote,
  type PreviewReferences
} from './markdown.ts'
import { inlineMath, MathWidget, type LiveMath } from './live-preview-math.ts'
import {
  highlightMarkers,
  isAttachmentUrl,
  isPreviewableImageUrl,
  linkAtPosition,
  parsedLink,
  selectionTouches,
  toggledTaskBox,
  wikilinkMarkers,
  type Span
} from './live-preview-plan.ts'
import {
  chromeTheme,
  desktopChromeTheme,
  desktopLiveTheme,
  liveHighlighting,
  liveTheme,
  LIVE_ROOT_CLASS
} from './live-preview-theme.ts'
import { clamp, formatImageAlt, parseImageAlt, type ImageSize } from './image-size.ts'

export { calloutTypeClass, livePreviewClasses, scanDecorations } from './live-preview-scan.ts'
export type { DecorationSpec, DecorationSpecType } from './live-preview-scan.ts'

// ---------------------------------------------------------------------------
// Layer 1: scanner spans -> class decorations
// ---------------------------------------------------------------------------

// Decoration instances are immutable and compared by value, and the scan only
// ever produces a handful of distinct (type, class) pairs - share them.
const decorationCache = new Map<string, Decoration>()

function decorationFor(spec: Pick<DecorationSpec, 'type' | 'class'>): Decoration {
  const key = `${spec.type}:${spec.class}`
  let deco = decorationCache.get(key)
  if (!deco) {
    deco = spec.type === 'line' ? Decoration.line({ class: spec.class }) : Decoration.mark({ class: spec.class })
    decorationCache.set(key, deco)
  }
  return deco
}

// ---------------------------------------------------------------------------
// Options state: web images
// ---------------------------------------------------------------------------

/** Effect that switches remote (http/https) image previews on or off. */
export const setWebImagesEffect = StateEffect.define<boolean>()

const tableUndo = Facet.define<Pick<UndoManager, 'stopCapturing'>>()
const mobileLinks = Facet.define<boolean, boolean>({ combine: (values) => values[0] ?? false })
const mathEnabled = Facet.define<boolean, boolean>({ combine: (values) => values[0] ?? true })

const webImagesInit = Facet.define<boolean, boolean>({ combine: (v) => (v.length ? v[0] : false) })

const webImagesField = StateField.define<boolean>({
  create: (state) => state.facet(webImagesInit),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setWebImagesEffect)) return e.value
    return value
  }
})

// ---------------------------------------------------------------------------
// Attachment image resolution (live preview)
// ---------------------------------------------------------------------------

/** Host-supplied resolver: returns a data URL for an `attachment:<hash>` or null. */
const attachmentResolverFacet = Facet.define<
  ((hash: string) => Promise<string | null>) | null,
  ((hash: string) => Promise<string | null>) | null
>({ combine: (vals) => vals.find((v) => v !== null) ?? null })

/** Effect that updates the in-editor attachment cache with a resolved (or missing) URL. */
const attachmentCacheEffect = StateEffect.define<{ hash: string; url: string | null; height?: number }>()

/** Effect that tells the resolver to retry any currently-missing entries. */
export const refreshAttachmentsEffect = StateEffect.define<void>()
export const refreshEmbedsEffect = StateEffect.define<void>()

const embedResolversFacet = Facet.define<EmbedResolvers, EmbedResolvers>({ combine: (values) => values[0] ?? {} })

/**
 * Bounded automatic retry schedule for an attachment lookup that has failed
 * (resolved to null or rejected). The first automatic retry fires after 1 s,
 * the second after 3 s, the third after 10 s, then the editor gives up — a
 * later `refreshAttachments()` (e.g. after sync) still retries. `attempt` is
 * the 0-based retry index.
 */
export function nextRetryDelay(attempt: number): number | null {
  if (attempt === 0) return 1000
  if (attempt === 1) return 3000
  if (attempt === 2) return 10000
  return null
}

interface AttachmentCacheEntry {
  url: string | null
  height?: number
}

const ATTACHMENT_CACHE_LIMIT = 50

function attachmentCacheSet(
  map: Map<string, AttachmentCacheEntry>,
  hash: string,
  entry: AttachmentCacheEntry
): Map<string, AttachmentCacheEntry> {
  if (map.size >= ATTACHMENT_CACHE_LIMIT && !map.has(hash)) {
    const first = map.keys().next().value as string | undefined
    if (first !== undefined) map.delete(first)
  }
  map.set(hash, entry)
  return map
}

// Exported (with AttachmentResolverPlugin below) so the headless tests can
// exercise the resolve → refresh → resolve-again state machine without a DOM.
export const attachmentCacheField = StateField.define<Map<string, AttachmentCacheEntry>>({
  create: () => new Map(),
  update(value, tr) {
    let next: Map<string, AttachmentCacheEntry> | null = null
    for (const e of tr.effects) {
      if (e.is(attachmentCacheEffect)) {
        next ??= new Map(value)
        attachmentCacheSet(next, e.value.hash, { url: e.value.url, height: e.value.height })
      } else if (e.is(refreshAttachmentsEffect)) {
        // Drop missing entries so the resolver tries them again.
        for (const [hash, entry] of value) {
          if (entry.url === null || entry.url === undefined) {
            next ??= new Map(value)
            next.delete(hash)
          }
        }
      }
    }
    return next ?? value
  }
})

// Exported so tests can drive it headless (see attachmentCacheField above).
export class AttachmentResolverPlugin {
  private readonly pending = new Set<string>()
  private readonly attempts = new Map<string, number>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()

  update(update: ViewUpdate): void {
    const resolver = update.state.facet(attachmentResolverFacet)
    if (!resolver) return
    const cache = update.state.field(attachmentCacheField)
    const view = update.view
    if ((view as unknown as { destroyed?: boolean }).destroyed) return
    const { tree, references } = view.state.field(blockField).scan.syntax
    const read = (from: number, to: number) => view.state.sliceDoc(from, to)
    const embedResolvers = update.state.facet(embedResolversFacet)
    for (const { from, to } of view.visibleRanges) {
      tree.iterate({
        from,
        to,
        enter: (ref) => {
          let hash: string | undefined
          if (ref.name === 'Image') {
            const image = previewImage(nodeSource(ref.node, read), references)
            if (image && isAttachmentUrl(image.url)) hash = image.url.slice('attachment:'.length)
          } else if (ref.name === 'Embed') {
            let source = read(ref.from, ref.to)
            for (let parent = ref.node.parent; parent; parent = parent.parent) {
              if (parent.name !== 'TableCell' && parent.name !== 'TableHeader') continue
              // Remove the table's pipe escapes before interpreting the wiki link.
              source = source.replace(/\\\|/g, '|')
              break
            }
            const attachment = resolveEmbedAttachment(embedTarget(source), embedResolvers)
            if (attachment?.mime.startsWith('image/')) hash = attachment.hash
          }
          if (!hash || cache.has(hash) || this.pending.has(hash)) return
          this.pending.add(hash)
          this.lookup(view, resolver, hash)
        }
      })
    }
  }

  private lookup(view: EditorView, resolver: (hash: string) => Promise<string | null>, hash: string): void {
    resolver(hash).then(
      (dataUrl) => {
        // A settled lookup leaves `pending` so the next refresh really retries.
        this.pending.delete(hash)
        if (dataUrl) {
          this.attempts.delete(hash)
          this.clearTimer(hash)
        }
        if (!(view as unknown as { destroyed?: boolean }).destroyed) {
          view.dispatch({ effects: attachmentCacheEffect.of({ hash, url: dataUrl, height: undefined }) })
        }
        if (!dataUrl) this.scheduleRetry(view, hash)
      },
      () => {
        this.pending.delete(hash)
        if (!(view as unknown as { destroyed?: boolean }).destroyed) {
          view.dispatch({ effects: attachmentCacheEffect.of({ hash, url: null, height: undefined }) })
        }
        this.scheduleRetry(view, hash)
      }
    )
  }

  private scheduleRetry(view: EditorView, hash: string): void {
    if ((view as unknown as { destroyed?: boolean }).destroyed) {
      this.attempts.delete(hash)
      return
    }
    const attempt = this.attempts.get(hash) ?? 0
    const delay = nextRetryDelay(attempt)
    if (delay === null) {
      this.attempts.delete(hash)
      return
    }
    this.attempts.set(hash, attempt + 1)
    const existing = this.timers.get(hash)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.timers.delete(hash)
      if (!(view as unknown as { destroyed?: boolean }).destroyed) {
        view.dispatch({ effects: refreshAttachmentsEffect.of() })
      }
    }, delay)
    this.timers.set(hash, timer)
  }

  private clearTimer(hash: string): void {
    const timer = this.timers.get(hash)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.timers.delete(hash)
    }
  }

  destroy(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }
}

const attachmentResolver = ViewPlugin.fromClass(AttachmentResolverPlugin)

// ---------------------------------------------------------------------------
// Layer 4: block widgets (tables, front-matter chip)
// ---------------------------------------------------------------------------

/** Focus changes reach the block field through this effect (exported for tests). */
export const setFocusEffect = StateEffect.define<boolean>()

const setCalloutFold = StateEffect.define<{ from: number; expanded: boolean }>()

// The editor keeps this field across mode switches for the lifetime of the note.
export const calloutFolds = StateField.define<ReadonlyMap<number, boolean>>({
  create: () => new Map(),
  update(value, tr) {
    const effects = tr.effects.filter((effect) => effect.is(setCalloutFold))
    if ((!tr.docChanged || !value.size) && !effects.length) return value
    const next = new Map<number, boolean>()
    for (const [from, expanded] of value) {
      const pos = tr.changes.mapPos(from, 1, MapMode.TrackAfter)
      if (pos !== null) next.set(pos, expanded)
    }
    for (const {
      value: { from, expanded }
    } of effects)
      next.set(from, expanded)
    return next
  }
})

interface FoldableCallout {
  marker: number
  body: Span
  expanded: boolean
}

function calloutExpanded(folds: ReadonlyMap<number, boolean>, callout: FoldableCallout): boolean {
  return folds.get(callout.marker) ?? callout.expanded
}

interface BlockScan {
  syntax: LiveSyntax
  frontMatter: FrontMatterBlock | null
  tables: TableBlock[]
  scannedTables: TableBlock[]
  tablesReused: boolean
  quotedHeadings: ReadonlySet<number>
  diagrams: MermaidBlock[]
  math: LiveMath[]
  callouts: FoldableCallout[]
}

interface BlockState {
  /** Mirrors EditorView.hasFocus: an unfocused editor reveals nothing. */
  focused: boolean
  scan: BlockScan
  decorations: DecorationSet
  /** Document spans currently covered by a block widget. */
  covered: readonly Span[]
}

function mapScannedTables(
  scan: BlockScan,
  changes: ChangeDesc,
  doc: Text,
  next: Text,
  quotedHeadings: ReadonlySet<number>
): TableBlock[] | undefined {
  if (
    scan.quotedHeadings.size !== quotedHeadings.size ||
    [...scan.quotedHeadings].some((pos) => !quotedHeadings.has(changes.mapPos(pos, 1))) ||
    scan.tables.some((table) => changes.touchesRange(table.blockFrom, table.to))
  ) {
    return
  }
  const textStart = /^ {0,3}(?:(?:#{1,6}|[-+*]|[0-9]{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?\p{L}/u
  const prose = /^[\p{L}\p{M}\p{N} .,!?'"\u2019]*$/u
  const word = /^[\p{L}\p{M}]*$/u
  const wordBefore = /[\p{L}\p{M}]$/u
  const wordAfter = /^[\p{L}\p{M}]/u
  let reuse = true
  changes.iterChangedRanges((from, to, fromB, toB) => {
    if (!reuse) return
    const line = doc.lineAt(from)
    const start = textStart.exec(line.text)
    if (!start || from < line.from + start[0].length || to > line.to || /[:<>|\\]/.test(line.text)) {
      reuse = false
      return
    }
    const removed = doc.sliceString(from, to)
    const inserted = next.sliceString(fromB, toB)
    // A blank line rules out a reference definition continuing from above.
    const startsBlock = line.number === 1 || /^[ \t]*\r?$/.test(doc.line(line.number - 1).text)
    reuse =
      (startsBlock && prose.test(removed) && prose.test(inserted)) ||
      (word.test(removed) &&
        word.test(inserted) &&
        (wordBefore.test(line.text.slice(0, from - line.from)) || wordAfter.test(line.text.slice(to - line.from))))
  })
  if (!reuse) return
  return scan.scannedTables.map((table) => {
    const offset = changes.mapPos(table.blockFrom, 1) - table.blockFrom
    if (!offset) return table
    const moveCell = (cell: TableCell) => ({ ...cell, from: cell.from + offset, to: cell.to + offset })
    return {
      ...table,
      blockFrom: table.blockFrom + offset,
      from: table.from + offset,
      to: table.to + offset,
      header: table.header.map(moveCell),
      rows: table.rows.map((row) => row.map(moveCell))
    }
  })
}

export function scanBlocks(doc: Text, previous?: { scan: BlockScan; doc: Text; changes: ChangeDesc }): BlockScan {
  const text = doc.toString()
  let fragments: readonly TreeFragment[] = []
  let previousMath: readonly Span[] = []
  if (previous) {
    const { scan, changes } = previous
    const ranges: ChangedRange[] = []
    changes.iterChangedRanges((fromA, toA, fromB, toB) => ranges.push({ fromA, toA, fromB, toB }))
    // A closing line far from the opener can create or invalidate front matter.
    const hasFrontMatterOpener = FRONT_MATTER_RE.test(doc.line(1).text.replace(/^\uFEFF/, ''))
    if (!hasFrontMatterOpener || (scan.frontMatter && !changes.touchesRange(0, scan.frontMatter.to))) {
      fragments = TreeFragment.applyChanges(scan.syntax.fragments, ranges)
    }
    previousMath = [...scan.syntax.mathBlocks.values()].map(({ from, to }) => ({
      from: changes.mapPos(from, 1),
      to: changes.mapPos(to, -1)
    }))
  }
  const syntax = parseLiveMarkdown(text, fragments, previousMath)
  const read = (from: number, to: number) => text.slice(from, to)
  const lineAt = (pos: number) => doc.lineAt(pos)
  let frontMatter: FrontMatterBlock | null = null
  const tables: TableBlock[] = []
  const diagrams: MermaidBlock[] = []
  const callouts: FoldableCallout[] = []
  const quotedHeadings = new Set<number>()
  for (const node of syntax.blocks) {
    if (node.name === 'FrontMatter') frontMatter = scanFrontMatter(text)
    else if (node.name === 'Blockquote') {
      const header = parsedCallout(node, read)
      if (!header?.fold) continue
      const from = lineAt(header.markerFrom).to
      callouts.push({ marker: header.markerFrom, body: { from, to: node.to }, expanded: header.fold === '+' })
    } else if (node.parent?.name !== 'Document' && (node.name === 'Table' || node.name === 'SetextHeading2')) {
      const table = tableFromSyntax(node, read, lineAt)
      if (table?.editable === false) {
        if (node.name === 'SetextHeading2') quotedHeadings.add(table.from)
        else tables.push(table)
      }
    } else if (node.name === 'FencedCode') {
      const diagram = mermaidFromSyntax(node, read, lineAt)
      if (diagram) diagrams.push(diagram)
    }
  }
  // Share the row boundaries used by structural edits of editable tables.
  const mappedTables = previous && mapScannedTables(previous.scan, previous.changes, previous.doc, doc, quotedHeadings)
  const scannedTables = mappedTables ?? scanTables(text, quotedHeadings)
  tables.push(...scannedTables)
  const math: LiveMath[] = []
  if (text.includes('$')) {
    syntax.tree.iterate({
      enter(ref) {
        if (ref.name === 'Table') return false
        if (ref.name === 'DisplayMath') {
          const block = syntax.mathBlocks.get(ref.from)!
          math.push({ ...block, block: true, display: true })
        } else if (ref.name === 'InlineDisplayMath' || (ref.name === 'InlineMath' && lineAt(ref.from).to < ref.to)) {
          math.push(inlineMath(ref.node, read))
        }
      }
    })
  }
  return {
    frontMatter,
    tables,
    scannedTables,
    tablesReused: !!mappedTables,
    quotedHeadings,
    diagrams,
    math,
    callouts,
    syntax
  }
}

function buildBlocks(
  state: EditorState,
  scan: BlockScan,
  focused: boolean,
  tableChange?: { changes: ChangeDesc; inverse: ChangeDesc; previous: ReadonlyMap<number, TableBlock> }
): Pick<BlockState, 'decorations' | 'covered'> {
  const selection: readonly Span[] = focused ? state.selection.ranges : []
  const ranges: Range<Decoration>[] = []
  const covered: Span[] = []
  const folds = state.field(calloutFolds)
  const folded: Span[] = []
  for (const callout of scan.callouts) {
    const { from, to } = callout.body
    if (to <= from || calloutExpanded(folds, callout) || from < (folded.at(-1)?.to ?? 0)) continue
    ranges.push(Decoration.replace({}).range(from, to))
    folded.push(callout.body)
  }
  const hidden = (pos: number) => folded.some(({ from, to }) => pos > from && pos <= to)
  covered.push(...folded)
  const fm = scan.frontMatter
  if (fm && !frontMatterTouched(selection, fm)) {
    const widget = new FrontMatterWidget(fm, state.sliceDoc(fm.from, fm.to))
    ranges.push(Decoration.replace({ widget, block: true }).range(fm.from, fm.to))
    covered.push(fm)
  }
  const embeds = embedRenderOptions(state)
  const marks = state.field(findMarks, false)
  for (const table of scan.tables) {
    if (hidden(table.blockFrom)) continue
    // Tables stay drawn while the caret is in them: their cells are edited in
    // place (see TableWidget), so the markdown source never shows here.
    const previous =
      tableChange &&
      (tableChange.previous.get(tableChange.inverse.mapPos(table.blockFrom, 1)) ??
        tableChange.previous.get(tableChange.inverse.mapPos(table.blockFrom, -1)))
    const widget = new TableWidget(
      table,
      state.field(webImagesField),
      scan.syntax.references,
      scan.syntax.footnotes,
      embeds,
      state.facet(mobileLinks),
      state.readOnly,
      state.selection.ranges.some(({ from, to }) => from <= table.blockFrom && to >= table.to),
      marks,
      previous && tableChange && previous.source !== table.source
        ? { table: previous, changes: tableChange.changes }
        : undefined
    )
    ranges.push(Decoration.replace({ widget, block: true }).range(table.blockFrom, table.to))
    covered.push({ from: table.blockFrom, to: table.to })
  }
  for (const diagram of scan.diagrams) {
    if (hidden(diagram.from)) continue
    const editing = selectionTouches(selection, diagram.from, diagram.to)
    const widget = new MermaidWidget(diagram, editing, !state.readOnly)
    if (editing) {
      ranges.push(Decoration.widget({ widget, block: true, side: 1 }).range(diagram.to))
    } else {
      ranges.push(Decoration.replace({ widget, block: true }).range(diagram.from, diagram.to))
      covered.push(diagram)
    }
  }
  if (state.facet(mathEnabled)) {
    for (const formula of scan.math) {
      if (folded.some(({ from, to }) => formula.from < to && from < formula.to)) continue
      const editing = !state.readOnly && selectionTouches(selection, formula.from, formula.to)
      if (editing) {
        if (formula.display) {
          const widget = new MathWidget(formula, false)
          const end = state.doc.lineAt(formula.to).to
          ranges.push(Decoration.widget({ widget, block: true, side: 1 }).range(end))
        }
      } else {
        const widget = new MathWidget(formula, !state.readOnly)
        ranges.push(Decoration.replace({ widget, block: formula.block }).range(formula.from, formula.to))
        if (formula.block) covered.push(formula)
      }
    }
  }
  return { decorations: Decoration.set(ranges, true), covered }
}

const blockField = StateField.define<BlockState>({
  create(state) {
    const scan = scanBlocks(state.doc)
    return { focused: false, scan, ...buildBlocks(state, scan, false) }
  },
  update(value, tr) {
    let focused = value.focused
    for (const e of tr.effects) if (e.is(setFocusEffect)) focused = e.value
    const webImagesChanged = tr.startState.field(webImagesField, false) !== tr.state.field(webImagesField)
    const foldsChanged = tr.startState.field(calloutFolds, false) !== tr.state.field(calloutFolds)
    const mathChanged = tr.startState.facet(mathEnabled) !== tr.state.facet(mathEnabled)
    const mobileLinksChanged = tr.startState.facet(mobileLinks) !== tr.state.facet(mobileLinks)
    const readOnlyChanged = tr.startState.readOnly !== tr.state.readOnly
    const findChanged =
      value.scan.tables.length > 0 && tr.startState.field(findMarks, false) !== tr.state.field(findMarks, false)
    const tableEmbedsChanged =
      tr.effects.some((e) => e.is(refreshEmbedsEffect) || e.is(attachmentCacheEffect)) &&
      value.scan.tables.some((table) => table.source.includes('![['))
    if (
      !tr.docChanged &&
      !tr.selection &&
      focused === value.focused &&
      !webImagesChanged &&
      !tableEmbedsChanged &&
      !foldsChanged &&
      !mathChanged &&
      !mobileLinksChanged &&
      !readOnlyChanged &&
      !findChanged
    ) {
      return value
    }
    const scan = tr.docChanged
      ? scanBlocks(tr.state.doc, { scan: value.scan, doc: tr.startState.doc, changes: tr.changes })
      : value.scan
    const tableChange =
      tr.docChanged && !scan.tablesReused && value.scan.tables.length
        ? {
            changes: tr.changes,
            inverse: tr.changes.invertedDesc,
            previous: new Map(value.scan.tables.map((table) => [table.blockFrom, table]))
          }
        : undefined
    return { focused, scan, ...buildBlocks(tr.state, scan, focused, tableChange) }
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.decorations),
    EditorView.atomicRanges.of((view) => view.state.field(field).decorations)
  ]
})

export function liveMarkdownTree(state: EditorState) {
  return state.field(blockField, false)?.scan.syntax.tree
}

// ---------------------------------------------------------------------------
// Widgets
// ---------------------------------------------------------------------------

/** Clickable task checkbox replacing `- [ ]` / `- [x]`. */
export class CheckboxWidget extends WidgetType {
  /** `boxOffset` = distance from the replaced range start to the `[`. */
  readonly checked: boolean
  readonly boxOffset: number
  constructor(checked: boolean, boxOffset: number) {
    super()
    this.checked = checked
    this.boxOffset = boxOffset
  }
  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked && other.boxOffset === this.boxOffset
  }
  toDOM(view: EditorView): HTMLElement {
    const target = document.createElement('button')
    target.type = 'button'
    const mobile = view.dom.parentElement?.classList.contains('pn-mobile-editor')
    const visual = mobile ? document.createElement('span') : target
    visual.className = 'peernotes-checkbox' + (this.checked ? ' peernotes-checkbox-checked' : '')
    if (this.checked) visual.textContent = '✓'
    if (mobile) {
      target.className = 'peernotes-checkbox-target'
      target.style.cssText = 'border:0;background:none;color:inherit'
      visual.setAttribute('aria-hidden', 'true')
      target.appendChild(visual)
    } else {
      target.style.padding = '0'
      target.style.fontFamily = 'inherit'
      if (!this.checked) target.style.background = 'none'
    }
    target.setAttribute('role', 'checkbox')
    target.setAttribute('aria-checked', String(this.checked))
    target.setAttribute('aria-label', this.checked ? 'Mark task incomplete' : 'Mark task complete')
    target.setAttribute('aria-disabled', String(view.state.readOnly))
    target.tabIndex = 0
    target.addEventListener('keydown', (event) => {
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) target.click()
      }
    })
    // Keep the caret where it is (no jump into the raw syntax).
    target.addEventListener('mousedown', (e) => e.preventDefault())
    target.addEventListener('click', (e) => {
      e.preventDefault()
      // readOnly only blocks typing; code-driven changes must check it themselves.
      if (view.state.readOnly) return
      const pos = view.posAtDOM(target) + this.boxOffset
      const box = view.state.doc.sliceString(pos, pos + 3)
      const next = toggledTaskBox(box)
      if (next) view.dispatch({ changes: { from: pos, to: pos + 3, insert: next } })
    })
    return target
  }
}

/** Drawn bullet replacing `-` / `*` / `+`. */
class BulletWidget extends WidgetType {
  eq(): boolean {
    return true
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'peernotes-bullet'
    el.textContent = '•'
    return el
  }
}

/** Horizontal rule replacing `---` / `***`. */
class RuleWidget extends WidgetType {
  eq(): boolean {
    return true
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'peernotes-hr'
    return el
  }
}

// ---------------------------------------------------------------------------
// Image size helpers
// ---------------------------------------------------------------------------

const MIN_IMAGE_SIZE = 32
const MAX_IMAGE_HEIGHT = 10000

function contentWidth(view: EditorView): number {
  const rect = view.contentDOM.getBoundingClientRect()
  const computed = getComputedStyle(view.contentDOM)
  const padLeft = Number.parseFloat(computed.paddingLeft) || 0
  const padRight = Number.parseFloat(computed.paddingRight) || 0
  return Math.max(MIN_IMAGE_SIZE, Math.round(rect.width - padLeft - padRight))
}

function setImageSizeStyle(el: HTMLElement, size: ImageSize | null): void {
  if (!size) {
    el.style.width = ''
    el.style.height = ''
    el.style.aspectRatio = ''
    el.style.maxWidth = ''
    return
  }
  el.style.width = `${size.width}px`
  el.style.height = size.height === undefined ? 'auto' : 'auto'
  el.style.aspectRatio = size.height === undefined ? '' : `${size.width} / ${size.height}`
  el.style.maxWidth = '100%'
}

function setPlaceholderSizeStyle(el: HTMLElement, size: ImageSize | null): void {
  if (!size) {
    el.style.minHeight = '160px'
    el.style.width = '100%'
    el.style.height = ''
    el.style.aspectRatio = ''
  } else {
    el.style.minHeight = ''
    el.style.width = `${size.width}px`
    el.style.height = size.height === undefined ? 'auto' : `${size.height}px`
    el.style.aspectRatio = size.height === undefined ? '' : `${size.width} / ${size.height}`
  }
}

type ImageAnchor = 'start' | 'end'

// `pos` is the widget's start (view.posAtDOM(wrap)), i.e. the Image node's
// `from`. Resolve to the right of it first (side 1) — side -1 lands in the
// node that ends there (the preceding text/line), which is never the image.
// Fall back to side -1 for callers that pass a position inside / at the end.
// When `anchor` is given, prefer the side that matches it (start → node.from,
// end → node.to), then fall back to the default order.
function findImageNode(
  state: EditorState,
  pos: number,
  anchor?: ImageAnchor,
  tree = state.field(blockField, false)?.scan.syntax.tree ?? syntaxTree(state)
): SyntaxNode | null {
  if (anchor) {
    const order = anchor === 'end' ? ([-1, 1] as const) : ([1, -1] as const)
    for (const side of order) {
      let node: SyntaxNode | null = tree.resolveInner(pos, side)
      while (node && node.name !== 'Image') node = node.parent
      if (node) {
        if (anchor === 'start' && node.from === pos) return node
        if (anchor === 'end' && node.to === pos) return node
      }
    }
  }
  // Default behaviour, or anchor match not found: fall back to the current order.
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(pos, side)
    while (node && node.name !== 'Image') node = node.parent
    if (node) return node
  }
  return null
}

export function attachmentImageRange(state: EditorState, pos: number, hash: string | undefined, refresh = false) {
  if (!hash || !Number.isInteger(pos) || pos < 0 || pos >= state.doc.length) return null
  let node = findImageNode(state, pos, 'start')
  if (refresh && node?.from !== pos) {
    const tree = ensureSyntaxTree(state, state.doc.lineAt(pos).to, 50)
    if (tree) node = findImageNode(state, pos, 'start', tree)
  }
  if (!node || node.from !== pos) return null
  const references = state.field(blockField, false)?.scan.syntax.references
  const image = previewImage(
    nodeSource(node, (from, to) => state.sliceDoc(from, to)),
    references
  )
  if (!image || !isAttachmentUrl(image.url) || image.url.slice('attachment:'.length) !== hash) return null
  return { from: node.from, to: node.to }
}

/**
 * Build a transaction that rewrites just the alt suffix on the image whose
 * widget starts at `imageFrom`. Returns null when the position no longer
 * points at an image.
 */
export function applyImageSize(
  state: EditorState,
  imageFrom: number,
  size: ImageSize | null,
  anchor?: ImageAnchor
): TransactionSpec | null {
  const node = findImageNode(state, imageFrom, anchor)
  if (!node) return null
  const marks = node.getChildren('LinkMark')
  if (marks.length < 2) return null
  const altFrom = marks[0].to
  const altTo = marks[1].from
  const alt = state.doc.sliceString(altFrom, altTo)
  const nextAlt = formatImageAlt(alt, size)
  if (nextAlt === alt) return null
  return {
    changes: { from: altFrom, to: altTo, insert: nextAlt },
    userEvent: 'input.resize'
  }
}

/** The 8 resize handles, by compass direction (styled in live-preview-theme.ts). */
export const IMAGE_HANDLE_DIRECTIONS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const

type ResizeCleanup = () => void

function attachResizeHandlers(wrap: HTMLElement, img: HTMLElement, view: EditorView, anchor: ImageAnchor): void {
  for (const dir of IMAGE_HANDLE_DIRECTIONS) {
    const handle = document.createElement('span')
    handle.className = `peernotes-img-handle peernotes-img-handle-${dir}`
    handle.dataset.handle = dir
    handle.setAttribute('aria-hidden', 'true')
    wrap.appendChild(handle)
  }
  let drag: {
    handle: string
    startX: number
    startY: number
    startWidth: number
    startHeight: number
    ratio: number
    free: boolean
    /** Inline styles before the drag, restored on Escape / cancel. */
    orig: { width: string; height: string; aspectRatio: string; maxWidth: string }
    handleEl: HTMLElement
    onMove: (e: PointerEvent) => void
    onUp: (e: PointerEvent) => void
    onKey: (e: KeyboardEvent) => void
  } | null = null

  const cleanup = () => {
    if (!drag) return
    drag.handleEl.removeEventListener('pointermove', drag.onMove)
    drag.handleEl.removeEventListener('pointerup', drag.onUp)
    drag.handleEl.removeEventListener('pointercancel', onCancel)
    document.removeEventListener('keydown', drag.onKey)
    wrap.classList.remove('resizing')
    drag = null
  }
  ;(wrap as HTMLElement & { __pnResizeCleanup?: ResizeCleanup }).__pnResizeCleanup = cleanup

  const onMove = (e: PointerEvent) => {
    if (!drag) return
    e.preventDefault()
    const dx = e.clientX - drag.startX
    const dy = e.clientY - drag.startY
    const maxW = contentWidth(view)
    let rawW = drag.startWidth
    let rawH = drag.startHeight
    if (drag.handle.includes('e')) rawW += dx
    if (drag.handle.includes('w')) rawW -= dx
    if (drag.handle.includes('s')) rawH += dy
    if (drag.handle.includes('n')) rawH -= dy

    const corner = drag.handle.length === 2
    let width: number
    let height: number
    if (corner && !drag.free) {
      width = clamp(Math.round(rawW), MIN_IMAGE_SIZE, maxW)
      height = clamp(Math.round(width * drag.ratio), MIN_IMAGE_SIZE, MAX_IMAGE_HEIGHT)
    } else {
      width = clamp(Math.round(rawW), MIN_IMAGE_SIZE, maxW)
      height = clamp(Math.round(rawH), MIN_IMAGE_SIZE, MAX_IMAGE_HEIGHT)
    }

    img.style.width = `${width}px`
    img.style.height = `${height}px`
    img.style.aspectRatio = corner && !drag.free ? `${width} / ${height}` : ''
    img.style.maxWidth = '100%'
  }

  const onUp = (e: PointerEvent) => {
    if (!drag) return
    e.preventDefault()
    const corner = drag.handle.length === 2
    const free = drag.free
    const ratio = drag.ratio // read before cleanup() clears `drag`
    const currentWidth = Number.parseFloat(img.style.width) || drag.startWidth
    const currentHeight = Number.parseFloat(img.style.height) || drag.startHeight
    cleanup()
    const pos = view.posAtDOM(wrap)
    const maxW = contentWidth(view)
    const width = clamp(Math.round(currentWidth), MIN_IMAGE_SIZE, maxW)
    let height = clamp(Math.round(currentHeight), MIN_IMAGE_SIZE, MAX_IMAGE_HEIGHT)
    let size: ImageSize
    if (corner && !free) {
      height = clamp(Math.round(width * ratio), MIN_IMAGE_SIZE, MAX_IMAGE_HEIGHT)
      size = { width }
    } else {
      size = { width, height }
    }
    if (width <= 0 || height <= 0) return
    const tr = applyImageSize(view.state, pos, size, anchor)
    if (tr) view.dispatch(tr)
  }

  // Abort the drag and put back the size the image had before it started.
  const restore = () => {
    if (!drag) return
    const { orig } = drag
    cleanup()
    img.style.width = orig.width
    img.style.height = orig.height
    img.style.aspectRatio = orig.aspectRatio
    img.style.maxWidth = orig.maxWidth
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && drag) {
      e.preventDefault()
      restore()
    }
  }

  // Touch interrupted (scroll takeover, call, etc.): never leave a drag stuck.
  const onCancel = () => restore()

  const onDown = (e: PointerEvent) => {
    if (view.state.readOnly) return
    const target = e.target as HTMLElement | null
    const handleEl = target?.closest<HTMLElement>('.peernotes-img-handle')
    if (!handleEl) return
    e.preventDefault()
    e.stopPropagation()
    if (!handleEl.hasPointerCapture(e.pointerId)) handleEl.setPointerCapture(e.pointerId)
    const rect = img.getBoundingClientRect()
    wrap.classList.add('resizing')
    drag = {
      handle: handleEl.dataset.handle ?? 'se',
      startX: e.clientX,
      startY: e.clientY,
      startWidth: rect.width,
      startHeight: rect.height,
      ratio: rect.width ? rect.height / rect.width : 1,
      free: e.shiftKey,
      orig: {
        width: img.style.width,
        height: img.style.height,
        aspectRatio: img.style.aspectRatio,
        maxWidth: img.style.maxWidth
      },
      handleEl,
      onMove,
      onUp,
      onKey
    }
    handleEl.addEventListener('pointermove', onMove)
    handleEl.addEventListener('pointerup', onUp)
    handleEl.addEventListener('pointercancel', onCancel)
    document.addEventListener('keydown', onKey)
  }

  wrap.addEventListener('pointerdown', onDown)
}

function isHandleTarget(event: Event): boolean {
  const target = event.target
  return target instanceof Element && target.closest('.peernotes-img-handle') !== null
}

/**
 * Inline preview of `![alt](http-url)`.
 * Exported for test/image-widget-dom.test.mjs only.
 */
export class ImageWidget extends WidgetType {
  readonly src: string
  readonly alt: string
  readonly size: ImageSize | null
  readonly anchor: ImageAnchor
  constructor(src: string, alt: string, anchor: ImageAnchor = 'start') {
    super()
    this.src = src
    this.anchor = anchor
    const parsed = parseImageAlt(alt)
    this.alt = parsed.text
    this.size = parsed.size
  }
  eq(other: ImageWidget): boolean {
    return (
      other.src === this.src &&
      other.alt === this.alt &&
      other.anchor === this.anchor &&
      other.size?.width === this.size?.width &&
      other.size?.height === this.size?.height
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = 'peernotes-img-wrap'
    const img = document.createElement('img')
    img.className = 'peernotes-image'
    img.src = this.src
    img.alt = this.alt
    img.loading = 'lazy'
    setImageSizeStyle(img, this.size)
    wrap.appendChild(img)
    attachResizeHandlers(wrap, img, view, this.anchor)
    return wrap
  }
  ignoreEvent(event: Event): boolean {
    return isHandleTarget(event)
  }
}

/**
 * Inline preview of `![alt](attachment:<hash>)`, resolved by the host.
 * `url` is the resolved data URL at decoration-build time (null while missing).
 * It is part of `eq()` so that when the lookup lands, CodeMirror replaces the
 * placeholder DOM instead of keeping it as an "equal" widget.
 */
export class AttachmentImageWidget extends WidgetType {
  readonly hash: string
  readonly alt: string
  readonly url: string | null
  readonly size: ImageSize | null
  readonly anchor: ImageAnchor
  constructor(hash: string, alt: string, url: string | null = null, anchor: ImageAnchor = 'start') {
    super()
    this.hash = hash
    this.anchor = anchor
    const parsed = parseImageAlt(alt)
    this.alt = parsed.text
    this.url = url
    this.size = parsed.size
  }
  eq(other: AttachmentImageWidget): boolean {
    return (
      other.hash === this.hash &&
      other.alt === this.alt &&
      other.url === this.url &&
      other.anchor === this.anchor &&
      other.size?.width === this.size?.width &&
      other.size?.height === this.size?.height
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const cache = view.state.field(attachmentCacheField)
    const entry = cache.get(this.hash)
    const url = this.url ?? entry?.url ?? null
    const mobile = view.dom.parentElement?.classList.contains('pn-mobile-editor')
    const wrap = document.createElement(mobile ? 'span' : 'button')
    wrap.className = 'peernotes-img-wrap'
    if (!mobile) {
      wrap.setAttribute('type', 'button')
      wrap.setAttribute('aria-label', this.alt ? `Open image: ${this.alt}` : 'Open image')
    }
    if (url) {
      const img = document.createElement('img')
      img.className = 'peernotes-image peernotes-attachment-image'
      img.src = url
      img.alt = this.alt
      img.loading = 'lazy'
      setImageSizeStyle(img, this.size)
      img.addEventListener('load', () => {
        const h = img.naturalHeight
        if (h && view.dom.isConnected) {
          view.dispatch({ effects: attachmentCacheEffect.of({ hash: this.hash, url, height: h }) })
        }
      })
      // The <img> must be in the wrapper before the handles (as in ImageWidget);
      // without it Live mode shows an empty box (fix-live-mode-attachment-images).
      wrap.appendChild(img)
      this.attachOpenHandlers(wrap, view)
      attachResizeHandlers(wrap, img, view, this.anchor)
      return wrap
    }
    wrap.classList.add('peernotes-attachment-placeholder', 'peernotes-image-blocked')
    const inner = document.createElement('span')
    inner.className = 'peernotes-attachment-placeholder-inner'
    inner.textContent = 'Image not available yet'
    setPlaceholderSizeStyle(wrap, this.size)
    wrap.appendChild(inner)
    this.attachOpenHandlers(wrap, view)
    attachResizeHandlers(wrap, wrap, view, this.anchor)
    return wrap
  }
  updateDOM(node: HTMLElement, view: EditorView): boolean {
    const cache = view.state.field(attachmentCacheField)
    const entry = cache.get(this.hash)
    const url = this.url ?? entry?.url ?? null
    const isPlaceholder = node.classList.contains('peernotes-attachment-placeholder')
    if (url) {
      if (isPlaceholder) return false
      const img = node.querySelector('img') as HTMLImageElement | null
      if (!img) return false
      if (img.src !== url) img.src = url
      if (img.alt !== this.alt) img.alt = this.alt
      setImageSizeStyle(img, this.size)
      return true
    }
    if (!isPlaceholder) return false
    setPlaceholderSizeStyle(node, this.size)
    return true
  }
  destroy(dom: HTMLElement): void {
    ;(dom as HTMLElement & { __pnResizeCleanup?: ResizeCleanup }).__pnResizeCleanup?.()
  }
  ignoreEvent(event: Event): boolean {
    const target = event.target
    return isHandleTarget(event) || (target instanceof HTMLElement && !!target.closest('button.peernotes-img-wrap'))
  }
  private attachOpenHandlers(wrap: HTMLElement, view: EditorView): void {
    const openImage = (e: Event) => {
      e.preventDefault()
      view.dom.dispatchEvent(
        new CustomEvent('peernotes:open-image', {
          detail: {
            hash: this.hash,
            trigger: wrap,
            drawingPosition: () => findImageNode(view.state, view.posAtDOM(wrap), this.anchor)?.from
          },
          bubbles: true
        })
      )
    }
    wrap.addEventListener('click', (e) => {
      if (isHandleTarget(e)) return
      openImage(e)
    })
    wrap.addEventListener('contextmenu', (e) => {
      if (isHandleTarget(e)) return
      e.preventDefault()
      const pos = view.posAtDOM(wrap)
      const removePos = findImageNode(view.state, pos, this.anchor)?.from
      view.dom.dispatchEvent(
        new CustomEvent('peernotes:image-menu', {
          detail: {
            hash: this.hash,
            x: (e as MouseEvent).clientX,
            y: (e as MouseEvent).clientY,
            menu: true,
            pos,
            removePos,
            hasSize: this.size !== null
          },
          bubbles: true
        })
      )
    })
    let longPressTimer: ReturnType<typeof setTimeout> | null = null
    wrap.addEventListener('touchstart', (e) => {
      if (longPressTimer !== null) clearTimeout(longPressTimer)
      if (isHandleTarget(e)) return
      longPressTimer = setTimeout(() => {
        longPressTimer = null
        e.preventDefault()
        const pos = view.posAtDOM(wrap)
        const removePos = findImageNode(view.state, pos, this.anchor)?.from
        view.dom.dispatchEvent(
          new CustomEvent('peernotes:image-menu', {
            detail: { hash: this.hash, menu: true, pos, removePos, hasSize: this.size !== null },
            bubbles: true
          })
        )
      }, 600)
    })
    const cancelLongPress = () => {
      if (longPressTimer !== null) {
        clearTimeout(longPressTimer)
        longPressTimer = null
      }
    }
    wrap.addEventListener('touchend', cancelLongPress)
    wrap.addEventListener('touchcancel', cancelLongPress)
    wrap.addEventListener('touchmove', cancelLongPress)
  }
}

/** Stand-in for a remote image while web images are off (privacy). */
class ImagePlaceholderWidget extends WidgetType {
  readonly url: string
  constructor(url: string) {
    super()
    this.url = url
  }
  eq(other: ImagePlaceholderWidget): boolean {
    return other.url === this.url
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'peernotes-image-blocked'
    el.textContent = imagePlaceholderText(this.url)
    el.title = 'Web images are off (Settings → Privacy)'
    return el
  }
  // Clicks reach the editor and just place the caret (revealing the raw syntax).
  ignoreEvent(): boolean {
    return false
  }
}

/** Icon (+ default title) replacing a callout's `[!type]` marker. */
class CalloutHeadWidget extends WidgetType {
  readonly kind: CalloutKind
  readonly label: string
  constructor(kind: CalloutKind, label: string) {
    super()
    this.kind = kind
    this.label = label
  }
  eq(other: CalloutHeadWidget): boolean {
    return other.kind === this.kind && other.label === this.label
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'peernotes-callout-head'
    const icon = document.createElement('span')
    icon.className = 'peernotes-callout-icon'
    icon.textContent = CALLOUT_ICONS[this.kind]
    el.appendChild(icon)
    if (this.label) el.appendChild(document.createTextNode(this.label))
    return el
  }
  ignoreEvent(): boolean {
    return false
  }
}

class CalloutToggleWidget extends WidgetType {
  readonly title: string
  readonly expanded: boolean
  constructor(title: string, expanded: boolean) {
    super()
    this.title = title
    this.expanded = expanded
  }
  eq(other: CalloutToggleWidget): boolean {
    return other.title === this.title && other.expanded === this.expanded
  }
  updateDOM(button: HTMLElement): boolean {
    button.setAttribute('aria-expanded', String(this.expanded))
    button.setAttribute('aria-label', this.title)
    return true
  }
  toDOM(view: EditorView): HTMLElement {
    const button = view.dom.ownerDocument.createElement('button')
    button.type = 'button'
    button.className = 'peernotes-callout-toggle'
    this.updateDOM(button)
    button.addEventListener('click', () => {
      const { state } = view
      const marker = view.posAtDOM(button)
      const callout = state.field(blockField).scan.callouts.find((item) => item.marker === marker)
      if (!callout) return
      const expanded = !calloutExpanded(state.field(calloutFolds), callout)
      const { from, to } = callout.body
      const selection = !expanded && selectionTouches(state.selection.ranges, from, to) ? { anchor: from } : undefined
      view.dispatch({ effects: setCalloutFold.of({ from: marker, expanded }), selection })
    })
    return button
  }
}

function jumpsToFootnote(event: MouseEvent, view: EditorView): boolean {
  return (
    event.ctrlKey ||
    event.metaKey ||
    event.detail === 0 ||
    view.dom.parentElement?.classList.contains('pn-mobile-editor') === true
  )
}

function jumpToFootnote(view: EditorView, label: string): void {
  const { scan } = view.state.field(blockField)
  const note = scan.syntax.footnotes.get(label)
  if (!note) return
  const folds = view.state.field(calloutFolds)
  const effects = scan.callouts
    .filter(
      (callout) => note.from > callout.body.from && note.from <= callout.body.to && !calloutExpanded(folds, callout)
    )
    .map((callout) => setCalloutFold.of({ from: callout.marker, expanded: true }))
  view.dispatch({ effects, selection: { anchor: note.from }, scrollIntoView: true })
  view.focus()
}

class FootnoteRefWidget extends WidgetType {
  readonly label: string
  readonly number: number
  constructor(label: string, number: number) {
    super()
    this.label = label
    this.number = number
  }
  eq(other: FootnoteRefWidget): boolean {
    return other.label === this.label && other.number === this.number
  }
  toDOM(view: EditorView): HTMLElement {
    const button = view.dom.ownerDocument.createElement('button')
    button.type = 'button'
    button.className = 'peernotes-footnote-ref'
    button.textContent = String(this.number)
    button.setAttribute('aria-label', `Go to footnote ${this.number}`)
    button.addEventListener('mousedown', (event) => event.preventDefault())
    button.addEventListener('click', (event) => {
      if (jumpsToFootnote(event, view)) jumpToFootnote(view, this.label)
      else {
        view.dispatch({ selection: { anchor: view.posAtDOM(button) + 1 } })
        view.focus()
      }
    })
    return button
  }
}

function attachmentAnchor(target: EventTarget | null) {
  const link = (target as Element | null)?.closest?.('a')
  const href = link?.getAttribute('href')
  if (link && href && isAttachmentUrl(href)) return { link, hash: href.slice('attachment:'.length) }
}

export function openAttachmentLink(event: MouseEvent): boolean {
  const attachment = attachmentAnchor(event.target)
  if (!attachment) return false
  const { link, hash } = attachment
  event.preventDefault()
  link.dispatchEvent(
    new CustomEvent('peernotes:open-attachment', {
      detail: { hash },
      bubbles: true
    })
  )
  return true
}

export function openEmbedAction(event: MouseEvent): boolean {
  if (!(event.target instanceof Element)) return false
  const button = event.target.closest<HTMLButtonElement>('button.pn-embed-card, button.pn-embed-image')
  if (!button) return false
  const { wikilink, pnOpenAttachment, peernotesAttachment } = button.dataset
  const type = wikilink ? 'open-wikilink' : pnOpenAttachment ? 'open-attachment' : 'open-image'
  const detail = wikilink ? { target: wikilink } : { hash: pnOpenAttachment ?? peernotesAttachment }
  event.preventDefault()
  button.dispatchEvent(new CustomEvent(`peernotes:${type}`, { detail, bubbles: true }))
  return true
}

class EmbedWidget extends WidgetType {
  readonly markup: string
  constructor(markup: string) {
    super()
    this.markup = markup
  }
  eq(other: EmbedWidget): boolean {
    return this.markup === other.markup
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = view.dom.ownerDocument.createElement('span')
    wrap.innerHTML = this.markup
    wrap.addEventListener('click', openEmbedAction)
    wrap.addEventListener('click', openAttachmentLink)
    return wrap
  }
}

function embedRenderOptions(state: EditorState): EmbedResolvers {
  const cache = state.field(attachmentCacheField)
  return { ...state.facet(embedResolversFacet), imageUrl: (hash) => cache.get(hash)?.url }
}

/**
 * A GFM table drawn as a real `<table>` whose cells are edited in place.
 * Around it: column resize grips, drag handles to move rows and columns (a
 * tap on a handle opens the table menu), a right-click menu on cells, and
 * buttons to add a row or column and to switch full width.
 */
class TableWidget extends WidgetType {
  readonly table: TableBlock
  private readonly webImages: boolean
  private readonly references: PreviewReferences
  private readonly referenceKey: string
  private readonly footnotes: ReadonlyMap<string, LiveFootnote>
  private readonly embedCells = new Map<string, string>()
  private readonly readOnly: boolean
  private readonly selected: boolean
  private readonly findMarks: DecorationSet | undefined
  private readonly findRanges: readonly FindRange[]
  private readonly useAttachmentLinks: boolean
  private readonly previous?: { table: TableBlock; changes: ChangeDesc }
  constructor(
    table: TableBlock,
    webImages: boolean,
    references: PreviewReferences,
    footnotes: ReadonlyMap<string, LiveFootnote>,
    embeds: EmbedResolvers,
    useAttachmentLinks: boolean,
    readOnly: boolean,
    selected: boolean,
    marks: DecorationSet | undefined,
    previous?: { table: TableBlock; changes: ChangeDesc }
  ) {
    super()
    this.table = table
    this.readOnly = readOnly
    this.selected = selected
    this.findMarks = marks
    this.findRanges = findRangesIn(marks, table.blockFrom, table.to)
    this.useAttachmentLinks = useAttachmentLinks
    this.previous = previous
    this.webImages = webImages
    this.references = references
    this.footnotes = footnotes
    this.referenceKey = JSON.stringify([references, Array.from(footnotes, ([label, note]) => [label, note.number])])
    if (table.source.includes('![[')) {
      for (const row of [table.header, ...table.rows]) {
        for (const { text } of row) {
          if (text.includes('![[') && !this.embedCells.has(text)) {
            this.embedCells.set(
              text,
              renderCellHtml(text, webImages, references, footnotes, embeds, this.useAttachmentLinks)
            )
          }
        }
      }
    }
  }
  private cellHtml(text: string): string {
    return (
      this.embedCells.get(text) ??
      renderCellHtml(text, this.webImages, this.references, this.footnotes, undefined, this.useAttachmentLinks)
    )
  }
  private markCell(el: HTMLElement, cell: TableCell | undefined): void {
    markTableCellMatches(el, cell?.text ?? '', cellFindRanges(this.findMarks, cell))
  }
  eq(other: TableWidget): boolean {
    const offset = other.table.blockFrom - this.table.blockFrom
    return (
      other.table.source === this.table.source &&
      other.table.editable === this.table.editable &&
      other.readOnly === this.readOnly &&
      other.selected === this.selected &&
      other.webImages === this.webImages &&
      other.useAttachmentLinks === this.useAttachmentLinks &&
      other.referenceKey === this.referenceKey &&
      other.findRanges.length === this.findRanges.length &&
      this.findRanges.every(({ from, to, active }, i) => {
        const next = other.findRanges[i]
        return from + offset === next.from && to + offset === next.to && active === next.active
      }) &&
      other.embedCells.size === this.embedCells.size &&
      [...this.embedCells].every(([text, html]) => other.embedCells.get(text) === html)
    )
  }
  get estimatedHeight(): number {
    return (this.table.rows.length + 1) * 32
  }
  toDOM(view: EditorView): HTMLElement {
    const t = this.table
    const wrap = document.createElement('div')
    wrap.className = 'peernotes-table-wrap'
    wrap.dataset.editable = String(t.editable !== false)
    this.updateChrome(wrap)
    const mobile = view.dom.parentElement?.classList.contains('pn-mobile-editor') === true
    wrap.classList.toggle('pn-mobile-table', mobile)
    const scroll = mobile ? document.createElement('div') : wrap
    if (mobile) {
      scroll.className = 'pn-table-scroll'
      wrap.appendChild(scroll)
    }
    const table = document.createElement('table')
    table.className = 'peernotes-table'
    const cols = t.align.length
    const fill = (tr: HTMLTableRowElement, cells: typeof t.header, tag: 'th' | 'td') => {
      for (let c = 0; c < cols; c++) {
        const cell = document.createElement(tag)
        // Each cell is edited in place; the source is never shown.
        this.updateCellEditability(cell, mobile)
        cell.innerHTML = this.cellHtml(cells[c]?.text ?? '')
        this.markCell(cell, cells[c])
        const align = t.align[c]
        if (align) cell.style.textAlign = align
        tr.appendChild(cell)
      }
    }
    const thead = table.createTHead().insertRow()
    fill(thead, t.header, 'th')
    const tbody = table.createTBody()
    for (const row of t.rows) fill(tbody.insertRow(), row, 'td')
    scroll.appendChild(table)
    applyTableSizing(table, t.meta, cols)
    wrap.addEventListener('mousedown', (event) => {
      if (
        (mobile && attachmentAnchor(event.target)) ||
        ((event.target as HTMLElement | null)?.dataset?.pnLiveFootnote && jumpsToFootnote(event, view))
      ) {
        event.preventDefault()
      }
    })
    wrap.addEventListener('click', (event) => {
      const label = (event.target as HTMLElement | null)?.dataset?.pnLiveFootnote
      if (!label) return
      if (jumpsToFootnote(event, view)) jumpToFootnote(view, label)
      else if (t.editable !== false) (event.target as HTMLElement).closest<HTMLElement>('th,td')?.focus()
    })
    wrap.addEventListener('click', openEmbedAction)
    if (mobile) wrap.addEventListener('click', openAttachmentLink)
    if (t.editable === false) {
      if (mobile) watchTableLayout(wrap, scroll)
      return wrap
    }
    const overlay = document.createElement('div')
    overlay.className = 'peernotes-table-overlay'
    scroll.appendChild(overlay)
    const actions = document.createElement('div')
    actions.className = 'peernotes-table-actions'
    const handle = document.createElement('button')
    handle.type = 'button'
    handle.className = 'peernotes-table-action peernotes-cell-handle'
    handle.textContent = mobile ? '⋯' : 'Cell options'
    handle.setAttribute('aria-label', mobile ? 'Table options' : 'Cell options')
    handle.setAttribute('aria-haspopup', 'menu')
    handle.setAttribute('aria-expanded', 'false')
    handle.hidden = true
    actions.appendChild(handle)
    wrap.appendChild(actions)
    bindTableCells(wrap, view)
    bindTableChrome(wrap, view)
    if (mobile) {
      handle.setAttribute('aria-keyshortcuts', 'Alt+ArrowDown')
      bindMobileTable(wrap, scroll, handle, view)
    } else {
      for (const [op, label] of [
        ['addRowEnd', '+ Row'],
        ['addColumnEnd', '+ Column'],
        ['toggleFull', t.meta.full ? 'Fit to text' : 'Full width']
      ] as const) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'peernotes-table-action'
        btn.dataset.op = op
        btn.textContent = label
        actions.appendChild(btn)
      }
    }
    watchTableLayout(wrap, mobile ? scroll : undefined)
    return wrap
  }
  updateDOM(dom: HTMLElement, _view: EditorView, previousWidget: TableWidget): boolean {
    // Same shape: refresh the cells in place so the cell being typed in keeps
    // its focus and caret. A new row or column rebuilds the table.
    const t = this.table
    const table = dom.querySelector('table')
    const cols = t.align.length
    if (!table || table.rows.length !== t.rows.length + 1 || dom.dataset.editable !== String(t.editable !== false))
      return false
    for (let r = 0; r < table.rows.length; r++) {
      const tr = table.rows[r]
      if (tr.cells.length !== cols) return false
    }
    this.updateChrome(dom)
    const previous = this.previous?.table.source === previousWidget?.table.source ? this.previous : undefined
    for (let r = 0; r < table.rows.length; r++) {
      const cells = r === 0 ? t.header : t.rows[r - 1]
      for (let c = 0; c < cols; c++) {
        const el = table.rows[r].cells[c]
        this.updateCellEditability(el, dom.classList.contains('pn-mobile-table'))
        const text = cells[c]?.text ?? ''
        if (!this.readOnly && el.ownerDocument.activeElement === el) {
          // Only an undo or a remote edit gets here with different text.
          const before = el.textContent ?? ''
          const after = unescapeCell(text)
          if (before.trim() !== after.trim()) {
            const oldCell = (r === 0 ? previous?.table.header : previous?.table.rows[r - 1])?.[c]
            const newCell = cells[c]
            const selection = el.ownerDocument.getSelection()
            const map = (node: Node | null, offset: number) => {
              const pos = cellSelectionOffset(el, node, offset)
              if (pos === null) return null
              return previous && oldCell && newCell && before === unescapeCell(oldCell.text)
                ? mapCellOffset(previous.changes, oldCell, newCell, pos)
                : Math.min(pos, after.length)
            }
            const anchor = selection && map(selection.anchorNode, selection.anchorOffset)
            const head = selection && map(selection.focusNode, selection.focusOffset)
            el.textContent = after
            const target = el.firstChild ?? el
            if (anchor !== null && head !== null) selection?.setBaseAndExtent(target, anchor, target, head)
          }
        } else {
          const html = this.cellHtml(text)
          if (el.innerHTML !== html) el.innerHTML = html
        }
        this.markCell(el, cells[c])
        el.style.textAlign = t.align[c] ?? ''
      }
    }
    const resize = tableResizes.get(dom)
    if (resize && (this.readOnly || resize.source !== t.source)) resize.cancel()
    if (!tableResizes.has(dom)) applyTableSizing(table, t.meta, cols)
    const full = dom.querySelector<HTMLElement>('.peernotes-table-action[data-op="toggleFull"]')
    if (full) full.textContent = t.meta.full ? 'Fit to text' : 'Full width'
    layoutTableOverlay(dom)
    return true
  }
  private updateCellEditability(cell: HTMLElement, mobile: boolean): void {
    if (this.table.editable === false) return
    if (this.readOnly) {
      cell.removeAttribute('contenteditable')
      cell.removeAttribute('aria-keyshortcuts')
    } else if (!cell.hasAttribute('contenteditable')) {
      cell.setAttribute('contenteditable', 'plaintext-only')
      const mod = /Mac/.test(cell.ownerDocument.defaultView?.navigator.platform ?? '') ? 'Meta' : 'Control'
      const menu = mobile ? 'Shift+F10 Alt+ArrowDown' : 'Shift+F10'
      cell.setAttribute('aria-keyshortcuts', `${menu} ${mod}+Alt+ArrowDown ${mod}+Alt+ArrowRight`)
    }
  }

  private updateChrome(dom: HTMLElement): void {
    dom.classList.toggle('peernotes-table-selected', this.selected)
    if (this.readOnly || this.table.editable === false) {
      dom.removeAttribute('data-table-chrome')
      tableLongPresses.get(dom)?.()
      if (openMenu?.wrap === dom) openMenu.close()
    } else dom.setAttribute('data-table-chrome', '')
  }

  destroy(dom: HTMLElement): void {
    tableResizes.get(dom)?.cancel()
    tableLongPresses.get(dom)?.()
    if (openMenu?.wrap === dom) openMenu.close()
    tableObservers.get(dom)?.disconnect()
    tableObservers.delete(dom)
    mobileTableCleanup.get(dom)?.()
    mobileTableCleanup.delete(dom)
  }
  ignoreEvent(): boolean {
    return true
  }
}

/** Column widths (a `<colgroup>`) and full width, from the table's settings. */
function applyTableSizing(table: HTMLTableElement, meta: TableMeta, cols: number): void {
  let group = table.querySelector('colgroup')
  if (!group) {
    group = document.createElement('colgroup')
    table.insertBefore(group, table.firstChild)
  }
  while (group.children.length > cols) group.lastElementChild!.remove()
  while (group.children.length < cols) group.appendChild(document.createElement('col'))
  const mobile = table.parentElement?.classList.contains('pn-table-scroll')
  const widths = Array.from({ length: cols }, (_, c) => {
    const width = meta.widths[c]
    return width != null && mobile ? Math.max(TABLE_TOUCH_SIZE, width) : (width ?? null)
  })
  widths.forEach((w, c) => {
    ;(group!.children[c] as HTMLElement).style.width = w === null ? '' : `${w}px`
  })
  const allSized = cols > 0 && widths.every((w) => w !== null)
  table.style.tableLayout = allSized ? 'fixed' : ''
  table.style.width = meta.full ? '100%' : allSized ? `${widths.reduce<number>((s, w) => s + (w ?? 0), 0)}px` : ''
  table.classList.toggle('peernotes-table-full', meta.full)
}

const tableObservers = new WeakMap<HTMLElement, ResizeObserver>()
const tableResizes = new WeakMap<HTMLElement, { source: string; cancel: () => void }>()
const tableLongPresses = new WeakMap<HTMLElement, () => void>()
const mobileTableCleanup = new WeakMap<HTMLElement, () => void>()
const TABLE_TOUCH_SIZE = 48
const TABLE_RESIZE_STEP = 8
const TABLE_LONG_PRESS_MS = 500

/** Keep the grips and handles on the column and row borders as the table changes size. */
function watchTableLayout(wrap: HTMLElement, scroll?: HTMLElement): void {
  const table = wrap.querySelector('table')
  if (!table) return
  const showOverflow = () => {
    if (!scroll) return
    wrap.classList.toggle('pn-table-scroll-left', scroll.scrollLeft > 1)
    wrap.classList.toggle('pn-table-scroll-right', scroll.scrollLeft + scroll.clientWidth < scroll.scrollWidth - 1)
  }
  const layout = () => {
    layoutTableOverlay(wrap)
    showOverflow()
  }
  scroll?.addEventListener('scroll', showOverflow)
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(layout)
    ro.observe(table)
    ro.observe(wrap)
    if (scroll) ro.observe(scroll)
    tableObservers.set(wrap, ro)
  }
  requestAnimationFrame(layout)
}

function bindMobileTable(wrap: HTMLElement, scroll: HTMLElement, button: HTMLButtonElement, view: EditorView): void {
  const viewport = window.visualViewport ?? window
  let cell: HTMLElement | null = null
  const revealCell = () => {
    if (!cell || cell !== wrap.ownerDocument.activeElement) return
    const bounds = cell.getBoundingClientRect()
    const left = scroll.getBoundingClientRect().left + scroll.clientLeft
    const right = left + scroll.clientWidth
    if (bounds.left < left) scroll.scrollLeft += bounds.left - left
    else if (bounds.right > right) scroll.scrollLeft += Math.min(bounds.right - right, bounds.left - left)
  }
  wrap.addEventListener('focusin', (e) => {
    const target = e.target as HTMLElement | null
    const focused = target?.closest<HTMLElement>('th,td')
    if (!focused || focused !== target || view.state.readOnly) return
    cell = focused
    if (!wrap.classList.contains('pn-table-active')) {
      wrap.classList.add('pn-table-active')
      layoutTableOverlay(wrap)
    }
    revealCell()
    viewport.addEventListener('resize', revealCell)
  })
  wrap.addEventListener('focusout', (e) => {
    if (e.target === cell) viewport.removeEventListener('resize', revealCell)
    const next = e.relatedTarget as Node | null
    if (wrap.contains(next) || (openMenu?.wrap === wrap && openMenu.el.contains(next))) return
    cell = null
    wrap.classList.remove('pn-table-active')
  })
  wrap.addEventListener('keydown', (e) => {
    if (
      e.defaultPrevented ||
      e.target !== cell ||
      !e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey ||
      e.key !== 'ArrowDown'
    )
      return
    e.preventDefault()
    openCellHandleMenu(view, wrap, button)
  })
  mobileTableCleanup.set(wrap, () => {
    viewport.removeEventListener('resize', revealCell)
    if (openMenu?.wrap === wrap) openMenu.close()
  })
}

/**
 * Place the grips and handles on the column and row borders. Existing
 * elements are moved, not replaced, so one being dragged keeps its pointer.
 */
export function layoutTableOverlay(wrap: HTMLElement): void {
  const table = wrap.querySelector('table')
  const overlay = wrap.querySelector<HTMLElement>('.peernotes-table-overlay')
  if (!table || !overlay || !table.isConnected) return
  const header = table.rows[0]
  if (!header) return
  const tx = table.offsetLeft
  const ty = table.offsetTop
  const mobile = wrap.classList.contains('pn-mobile-table')
  let n = 0
  const box = (
    className: string,
    key: 'col' | 'row',
    index: number,
    label: string,
    title: string,
    left: number,
    top: number,
    width: number,
    height: number
  ) => {
    let el = overlay.children[n] as HTMLElement | undefined
    if (!el || el.className !== className) {
      const fresh = document.createElement('button')
      fresh.type = 'button'
      fresh.className = className
      fresh.setAttribute('aria-haspopup', 'menu')
      fresh.setAttribute('aria-expanded', 'false')
      if (className === 'peernotes-col-resize') fresh.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight')
      if (el) overlay.replaceChild(fresh, el)
      else overlay.appendChild(fresh)
      el = fresh
    }
    n++
    el.dataset[key] = String(index)
    el.setAttribute('aria-label', label)
    el.title = title
    el.style.left = `${left}px`
    el.style.top = `${top}px`
    el.style.width = `${width}px`
    el.style.height = `${height}px`
  }
  for (let c = 0; c < header.cells.length; c++) {
    const th = header.cells[c]
    // The last grip stays inside the table so it never adds a scrollbar.
    const last = c === header.cells.length - 1
    box(
      'peernotes-col-resize',
      'col',
      c,
      `Resize column ${c + 1}`,
      'Drag or use arrow keys to resize. Double-click to reset widths. Enter for options.',
      tx + th.offsetLeft + th.offsetWidth - (mobile ? TABLE_TOUCH_SIZE : last ? 8 : 4),
      mobile ? ty - TABLE_TOUCH_SIZE : ty,
      mobile ? TABLE_TOUCH_SIZE : 8,
      mobile ? TABLE_TOUCH_SIZE : table.offsetHeight
    )
    box(
      'peernotes-col-handle',
      'col',
      c,
      `Column ${c + 1} options`,
      'Drag to move the column. Click for options.',
      tx + th.offsetLeft + (th.offsetWidth - (mobile ? TABLE_TOUCH_SIZE : 24)) / 2,
      ty - (mobile ? 2 * TABLE_TOUCH_SIZE : 11),
      mobile ? TABLE_TOUCH_SIZE : 24,
      mobile ? TABLE_TOUCH_SIZE : 9
    )
  }
  for (let r = 1; r < table.rows.length; r++) {
    const tr = table.rows[r]
    box(
      'peernotes-row-handle',
      'row',
      r,
      `Row ${r} options`,
      'Drag to move the row. Click for options.',
      tx - (mobile ? TABLE_TOUCH_SIZE : 12),
      ty + tr.offsetTop + (tr.offsetHeight - (mobile ? TABLE_TOUCH_SIZE : 24)) / 2,
      mobile ? TABLE_TOUCH_SIZE : 9,
      mobile ? TABLE_TOUCH_SIZE : 24
    )
  }
  while (overlay.children.length > n) overlay.lastElementChild!.remove()
}

function dispatchTableAction(view: EditorView, spec: TransactionSpec): void {
  if (view.state.readOnly) return
  const undo = view.state.facet(tableUndo)[0]
  undo?.stopCapturing()
  try {
    view.dispatch({ ...spec, userEvent: 'input.table' })
  } finally {
    undo?.stopCapturing()
  }
}

/** Run a table plan from the table chrome; optionally focus a cell after. */
function dispatchTablePlan(
  view: EditorView,
  from: number,
  plan: FormatPlan | null,
  focus?: { row: number; col: number; select?: boolean }
): void {
  if (!plan || view.state.readOnly) return
  if (plan.changes.length) dispatchTableAction(view, { changes: plan.changes })
  if (focus) focusTableCell(view, from, focus.row, focus.col, focus.select ?? false)
}

function targetCellHandle(wrap: HTMLElement, cell: HTMLElement): HTMLButtonElement | null {
  const handle = wrap.querySelector<HTMLButtonElement>('.peernotes-cell-handle')
  if (!handle) return null
  const { row, col } = cellPosition(cell)
  handle.dataset.row = String(row)
  handle.dataset.col = String(col)
  handle.setAttribute('aria-label', `Cell options for row ${row + 1}, column ${col + 1}`)
  handle.hidden = false
  return handle
}

function openCellHandleMenu(view: EditorView, wrap: HTMLElement, handle: HTMLElement, trigger = handle): void {
  if (handle.hidden || openMenu?.trigger === trigger) return
  const rect = trigger.getBoundingClientRect()
  openTableMenu(
    view,
    wrap,
    Number(handle.dataset.row),
    Number(handle.dataset.col),
    rect.right,
    rect.bottom,
    undefined,
    trigger
  )
}

function startCellLongPress(e: PointerEvent, wrap: HTMLElement, handle: HTMLElement, open: () => void): void {
  tableLongPresses.get(wrap)?.()
  const cancel = () => {
    clearTimeout(timer)
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.removeEventListener(type, cancel)
    handle.removeEventListener('pointermove', move)
    tableLongPresses.delete(wrap)
  }
  const move = (event: PointerEvent) => {
    if (Math.hypot(event.clientX - e.clientX, event.clientY - e.clientY) >= 5) cancel()
  }
  const timer = setTimeout(() => {
    cancel()
    open()
  }, TABLE_LONG_PRESS_MS)
  tableLongPresses.set(wrap, cancel)
  handle.setPointerCapture(e.pointerId)
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(type, cancel)
  handle.addEventListener('pointermove', move)
}

/** Resize grips, row/column drag handles, the cell menu and the action buttons. */
export function bindTableChrome(wrap: HTMLElement, view: EditorView): void {
  const mobile = wrap.classList.contains('pn-mobile-table')
  let longPressHandled = false
  wrap.addEventListener('mousedown', (e) => {
    const target = e.target as HTMLElement | null
    if (target?.closest('a') && (e.ctrlKey || e.metaKey)) return
    if (view.state.readOnly || target?.closest('.peernotes-table-action')) e.preventDefault()
  })

  wrap.addEventListener('click', (e) => {
    if (view.state.readOnly) return
    const target = e.target as HTMLElement
    const action = target.closest<HTMLElement>('.peernotes-table-action')
    if (action?.classList.contains('peernotes-cell-handle')) {
      if (longPressHandled && e.detail !== 0) {
        longPressHandled = false
        return
      }
      if (mobile && openMenu?.trigger === action) {
        openMenu.close()
        action.focus({ preventScroll: true })
      } else openCellHandleMenu(view, wrap, action)
      return
    }
    if (action?.dataset.op) {
      const t = currentTable(wrap, view)
      if (!t) return
      const op = action.dataset.op as TableOp
      const plan = planTableOp(view.state.doc.toString(), t.blockFrom, op, { row: 0, col: 0 })
      if (op === 'addRowEnd') dispatchTablePlan(view, t.blockFrom, plan, { row: t.rows.length + 1, col: 0 })
      else if (op === 'addColumnEnd') {
        dispatchTablePlan(view, t.blockFrom, plan, { row: 0, col: t.align.length, select: true })
      } else dispatchTablePlan(view, t.blockFrom, plan)
      return
    }
    // Pointer drags handle release themselves. Enter, Space and assistive technology use native click.
    if (e.detail !== 0) return
    if (target.classList.contains('peernotes-col-resize')) openGripMenu(view, wrap, target, 'resize')
    else if (target.classList.contains('peernotes-col-handle')) openGripMenu(view, wrap, target, 'col')
    else if (target.classList.contains('peernotes-row-handle')) openGripMenu(view, wrap, target, 'row')
  })

  wrap.addEventListener('keydown', (e) => {
    const handle = e.target as HTMLElement
    if (view.state.readOnly || !handle.classList.contains('peernotes-col-resize')) return
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    e.stopPropagation()
    resizeTableColumn(wrap, view, Number(handle.dataset.col), e.key === 'ArrowLeft' ? -1 : 1)
  })

  wrap.addEventListener('dblclick', (e) => {
    if (!(e.target as HTMLElement | null)?.closest('.peernotes-col-resize') || view.state.readOnly) return
    e.preventDefault()
    const t = currentTable(wrap, view)
    if (t)
      dispatchTablePlan(
        view,
        t.blockFrom,
        planTableOp(view.state.doc.toString(), t.blockFrom, 'resetWidths', { row: 0, col: 0 })
      )
  })

  wrap.addEventListener('contextmenu', (e) => {
    const target = e.target as HTMLElement | null
    if (view.state.readOnly) return
    const handle = target?.closest<HTMLElement>('.peernotes-cell-handle')
    if (handle) {
      e.preventDefault()
      if ((e as PointerEvent).pointerType === 'touch') longPressHandled = true
      openCellHandleMenu(view, wrap, handle)
      return
    }
    if (wrap.classList.contains('pn-mobile-table') && (e as PointerEvent).pointerType === 'touch') return
    const cell = target?.closest<HTMLElement>('th,td')
    if (!cell) return
    e.preventDefault()
    const { row, col } = cellPosition(cell)
    openTableMenu(view, wrap, row, col, e.clientX, e.clientY, undefined, cell)
  })

  wrap.addEventListener('pointerdown', (e) => {
    const target = e.target as HTMLElement | null
    if (!target || view.state.readOnly || e.button !== 0) return
    longPressHandled = false
    if (target.classList.contains('peernotes-col-resize')) startColumnResize(e, wrap, view, Number(target.dataset.col))
    else if (target.classList.contains('peernotes-col-handle'))
      startHandleDrag(e, wrap, view, 'col', Number(target.dataset.col))
    else if (target.classList.contains('peernotes-row-handle'))
      startHandleDrag(e, wrap, view, 'row', Number(target.dataset.row))
    else if (target.classList.contains('peernotes-cell-handle') && e.pointerType === 'touch') {
      startCellLongPress(e, wrap, target, () => {
        longPressHandled = true
        openCellHandleMenu(view, wrap, target)
      })
    }
  })
}

function resizeTableColumn(wrap: HTMLElement, view: EditorView, col: number, direction: number): void {
  const t = currentTable(wrap, view)
  const header = wrap.querySelector('table')?.rows[0]
  if (!t || !header?.cells[col]) return
  const widths = Array.from(header.cells, (th) => th.getBoundingClientRect().width)
  const min = wrap.classList.contains('pn-mobile-table') ? TABLE_TOUCH_SIZE : MIN_COLUMN_WIDTH
  widths[col] = Math.max(min, widths[col] + direction * TABLE_RESIZE_STEP)
  dispatchTablePlan(view, t.blockFrom, planSetWidths(view.state.doc.toString(), t.blockFrom, widths))
}

function startColumnResize(e: PointerEvent, wrap: HTMLElement, view: EditorView, col: number): void {
  const table = wrap.querySelector('table')
  const t = currentTable(wrap, view)
  if (!table || !t || tableResizes.has(wrap)) return
  e.preventDefault()
  const grip = e.target as HTMLElement
  grip.setPointerCapture(e.pointerId)
  const start = Array.from(table.rows[0].cells, (th) => th.getBoundingClientRect().width)
  const startX = e.clientX
  const mobile = wrap.classList.contains('pn-mobile-table')
  const min = mobile ? TABLE_TOUCH_SIZE : MIN_COLUMN_WIDTH
  let widths: number[] | undefined
  wrap.classList.add('peernotes-table-resizing')

  const cleanup = () => {
    grip.removeEventListener('pointermove', move)
    grip.removeEventListener('pointerup', finish)
    grip.removeEventListener('pointercancel', cancelPointer)
    grip.removeEventListener('lostpointercapture', cancelPointer)
    if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId)
    wrap.classList.remove('peernotes-table-resizing')
    tableResizes.delete(wrap)
  }
  const restore = () => {
    applyTableSizing(table, t.meta, start.length)
    layoutTableOverlay(wrap)
  }
  const cancel = () => {
    cleanup()
    if (widths) restore()
  }
  const cancelPointer = (ev: PointerEvent) => {
    if (ev.pointerId === e.pointerId) cancel()
  }
  const movedWidths = (dx: number) => {
    const next = start.slice()
    next[col] = Math.max(min, start[col] + dx)
    return next
  }
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return
    if (view.state.readOnly) return cancel()
    const dx = ev.clientX - startX
    if (!widths && Math.abs(dx) < 5) return
    widths = movedWidths(dx)
    applyTableSizing(table, { widths, full: t.meta.full }, start.length)
    layoutTableOverlay(wrap)
  }
  const finish = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return
    cleanup()
    const now = currentTable(wrap, view)
    if (!now || now.source !== t.source || view.state.readOnly) {
      if (widths) restore()
      return
    }
    if (!widths) {
      if (mobile) openGripMenu(view, wrap, grip, 'resize')
      return
    }
    const next = movedWidths(ev.clientX - startX)
    const plan = next[col] === start[col] ? null : planSetWidths(view.state.doc.toString(), now.blockFrom, next)
    if (plan?.changes.length) dispatchTablePlan(view, now.blockFrom, plan)
    else restore()
  }
  tableResizes.set(wrap, { source: t.source, cancel })
  grip.addEventListener('pointermove', move)
  grip.addEventListener('pointerup', finish)
  grip.addEventListener('pointercancel', cancelPointer)
  grip.addEventListener('lostpointercapture', cancelPointer)
}

/**
 * Drag a row or column handle to move it; a tap without moving opens the
 * table menu for that row or column instead.
 */
function startHandleDrag(
  e: PointerEvent,
  wrap: HTMLElement,
  view: EditorView,
  kind: 'row' | 'col',
  index: number
): void {
  const table = wrap.querySelector('table')
  const overlay = wrap.querySelector<HTMLElement>('.peernotes-table-overlay')
  if (!table || !overlay) return
  e.preventDefault()
  const handle = e.target as HTMLElement
  handle.setPointerCapture(e.pointerId)
  const startX = e.clientX
  const startY = e.clientY
  let dragging = false
  let target = index
  const cellHandle = wrap.querySelector<HTMLElement>('.peernotes-cell-handle')
  const onFocusedCell = cellHandle && !cellHandle.hidden && Number(cellHandle.dataset[kind]) === index
  let longPress: ReturnType<typeof setTimeout> | undefined
  const marker = document.createElement('div')
  marker.className = 'peernotes-table-drop'
  // Where the item would land: the row/column under the pointer.
  const pick = (ev: PointerEvent): number => {
    if (kind === 'col') {
      const cells = Array.from(table.rows[0].cells)
      const i = cells.findIndex((c) => ev.clientX < c.getBoundingClientRect().right)
      return i === -1 ? cells.length - 1 : i
    }
    const rows = Array.from(table.rows).slice(1)
    const i = rows.findIndex((r) => ev.clientY < r.getBoundingClientRect().bottom)
    return i === -1 ? rows.length : i + 1
  }
  const showMarker = () => {
    const tx = table.offsetLeft
    const ty = table.offsetTop
    if (kind === 'col') {
      const th = table.rows[0].cells[target]
      Object.assign(marker.style, {
        left: `${tx + th.offsetLeft}px`,
        top: `${ty}px`,
        width: `${th.offsetWidth}px`,
        height: `${table.offsetHeight}px`
      })
    } else {
      const tr = table.rows[target]
      Object.assign(marker.style, {
        left: `${tx}px`,
        top: `${ty + tr.offsetTop}px`,
        width: `${table.offsetWidth}px`,
        height: `${tr.offsetHeight}px`
      })
    }
    if (!marker.isConnected) overlay.parentElement?.appendChild(marker)
  }
  const move = (ev: PointerEvent) => {
    if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return
    clearTimeout(longPress)
    dragging = true
    wrap.classList.add('peernotes-table-dragging')
    target = pick(ev)
    showMarker()
  }
  const up = (ev: PointerEvent) => {
    cancel()
    if (view.state.readOnly) return
    if (!dragging) {
      openGripMenu(view, wrap, handle, kind)
      return
    }
    const t = currentTable(wrap, view)
    if (!t) return
    target = pick(ev)
    const doc = view.state.doc.toString()
    if (kind === 'col') dispatchTablePlan(view, t.blockFrom, planMoveColumn(doc, t.blockFrom, index, target))
    else dispatchTablePlan(view, t.blockFrom, planMoveRow(doc, t.blockFrom, index, target))
  }
  const cancel = () => {
    clearTimeout(longPress)
    if (tableLongPresses.get(wrap) === cancel) tableLongPresses.delete(wrap)
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('pointerup', up)
    handle.removeEventListener('pointercancel', cancel)
    handle.removeEventListener('lostpointercapture', cancel)
    wrap.classList.remove('peernotes-table-dragging')
    marker.remove()
  }
  if (e.pointerType === 'touch' && onFocusedCell) {
    tableLongPresses.get(wrap)?.()
    tableLongPresses.set(wrap, cancel)
    longPress = setTimeout(() => {
      cancel()
      openCellHandleMenu(view, wrap, cellHandle, handle)
    }, TABLE_LONG_PRESS_MS)
  }
  handle.addEventListener('pointermove', move)
  handle.addEventListener('pointerup', up)
  handle.addEventListener('pointercancel', cancel)
  handle.addEventListener('lostpointercapture', cancel)
}

let openMenu: { el: HTMLElement; wrap: HTMLElement; trigger?: HTMLElement; close: () => void } | null = null

function openGripMenu(view: EditorView, wrap: HTMLElement, handle: HTMLElement, kind: 'row' | 'col' | 'resize'): void {
  const rect = handle.getBoundingClientRect()
  const row = kind === 'row' ? Number(handle.dataset.row) : 0
  const col = kind === 'row' ? 0 : Number(handle.dataset.col)
  openTableMenu(view, wrap, row, col, rect.right, rect.bottom, kind, handle)
}

/**
 * The table menu for cell (`row`, `col`), at client point (`x`, `y`).
 * `focus` limits it to the row or column items when opened from a handle.
 */
function openTableMenu(
  view: EditorView,
  wrap: HTMLElement,
  row: number,
  col: number,
  x: number,
  y: number,
  focus?: 'row' | 'col' | 'resize',
  trigger?: HTMLElement
): void {
  if (view.state.readOnly) return
  const t = currentTable(wrap, view)
  if (!t) return
  openMenu?.close()
  const cols = t.align.length
  const body = row > 0
  const mobile = wrap.classList.contains('pn-mobile-table')
  const menu = document.createElement('div')
  menu.className = 'peernotes-table-menu'
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', (mobile && trigger?.getAttribute('aria-label')) || 'Table options')
  type Item = { label: string; danger?: boolean; checked?: boolean } & (
    { op: TableOp; focus?: { row: number; col: number } } | { resize: number }
  )
  const groups: Item[][] = []
  if (focus === 'resize') {
    groups.push([
      { label: 'Narrow column', resize: -1 },
      { label: 'Widen column', resize: 1 },
      { label: 'Reset column widths', op: 'resetWidths' }
    ])
  }
  if (focus !== 'col' && focus !== 'resize') {
    const rowItems: Item[] = [
      { label: 'Insert row above', op: 'insertRowAbove', focus: { row: body ? row : 1, col } },
      { label: 'Insert row below', op: 'addRow', focus: { row: row + 1, col } }
    ]
    if (body && row > 1) rowItems.push({ label: 'Move row up', op: 'moveRowUp' })
    if (body && row < t.rows.length) rowItems.push({ label: 'Move row down', op: 'moveRowDown' })
    groups.push(rowItems)
  }
  if (focus !== 'row' && focus !== 'resize') {
    const colItems: Item[] = [
      { label: 'Insert column left', op: 'insertColumnLeft', focus: { row: 0, col } },
      { label: 'Insert column right', op: 'addColumn', focus: { row: 0, col: col + 1 } }
    ]
    if (col > 0) colItems.push({ label: 'Move column left', op: 'moveColumnLeft' })
    if (col < cols - 1) colItems.push({ label: 'Move column right', op: 'moveColumnRight' })
    groups.push(colItems)
    const align = t.align[col]
    groups.push([
      { label: 'Align left', op: align === 'left' ? 'alignNone' : 'alignLeft', checked: align === 'left' },
      { label: 'Align center', op: align === 'center' ? 'alignNone' : 'alignCenter', checked: align === 'center' },
      { label: 'Align right', op: align === 'right' ? 'alignNone' : 'alignRight', checked: align === 'right' }
    ])
  }
  if (focus !== 'resize') {
    const tableItems: Item[] = [{ label: 'Full width', op: 'toggleFull', checked: t.meta.full }]
    if (!focus) tableItems.push({ label: 'Format table', op: 'format' })
    if (t.meta.widths.some((w) => w !== null)) tableItems.push({ label: 'Reset column widths', op: 'resetWidths' })
    groups.push(tableItems)
    const deletes: Item[] = []
    if (body && focus !== 'col') deletes.push({ label: 'Delete row', op: 'deleteRow', danger: true })
    if (cols > 1 && focus !== 'row') deletes.push({ label: 'Delete column', op: 'deleteColumn', danger: true })
    if (deletes.length) groups.push(deletes)
  }

  groups.forEach((items, g) => {
    if (g > 0) menu.appendChild(document.createElement('hr'))
    for (const item of items) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.tabIndex = -1
      btn.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox')
      if (item.checked !== undefined) btn.setAttribute('aria-checked', String(item.checked))
      btn.className = item.danger ? 'peernotes-table-menu-item danger' : 'peernotes-table-menu-item'
      btn.textContent = (item.checked ? '✓ ' : '') + item.label
      btn.addEventListener('mousedown', (ev) => ev.preventDefault())
      btn.addEventListener('click', () => {
        restoreFocus()
        close()
        if (view.state.readOnly) return
        if ('resize' in item) {
          resizeTableColumn(wrap, view, col, item.resize)
          return
        }
        const now = currentTable(wrap, view)
        if (!now) return
        const plan = planTableOp(view.state.doc.toString(), now.blockFrom, item.op, { row, col })
        const next =
          item.focus ??
          (focus
            ? undefined
            : {
                row: row + Number(item.op === 'moveRowDown') - Number(item.op === 'moveRowUp'),
                col: col + Number(item.op === 'moveColumnRight') - Number(item.op === 'moveColumnLeft')
              })
        dispatchTablePlan(view, now.blockFrom, plan, next)
        if (trigger && !trigger.isConnected && !next) focusTableCell(view, now.blockFrom, row, col, false)
      })
      menu.appendChild(btn)
    }
  })

  wrap.classList.add('peernotes-table-menu-open')
  if (trigger?.getAttribute('aria-haspopup') === 'menu') trigger.setAttribute('aria-expanded', 'true')
  view.dom.appendChild(menu)
  // The keyboard can leave the visual viewport smaller than the layout viewport.
  const viewport = mobile ? window.visualViewport : null
  const positionMenu = () => {
    const minX = viewport?.offsetLeft ?? 0
    const minY = viewport?.offsetTop ?? 0
    const maxX = minX + (viewport?.width ?? window.innerWidth)
    const maxY = minY + (viewport?.height ?? window.innerHeight)
    if (viewport?.height) menu.style.maxHeight = `${viewport.height - 8}px`
    const anchor = mobile && trigger?.hasAttribute('aria-haspopup') ? trigger.getBoundingClientRect() : null
    const anchorX = anchor ? (focus ? anchor.right : anchor.left) : x
    const anchorY = anchor?.bottom ?? y
    const rect = menu.getBoundingClientRect()
    const left = Math.max(minX + 4, Math.min(anchorX, maxX - rect.width - 4))
    const top = Math.max(minY + 4, anchorY + rect.height > maxY - 4 ? anchorY - rect.height : anchorY)
    menu.style.left = `${left}px`
    menu.style.top = `${mobile ? Math.max(minY + 4, Math.min(top, maxY - rect.height - 4)) : top}px`
  }
  positionMenu()

  const onDown = (ev: Event) => {
    const target = ev.target as Node
    if (!menu.contains(target) && !(mobile && trigger?.contains(target))) close()
  }
  const restoreFocus = () => {
    if (trigger?.isConnected) trigger.focus({ preventScroll: true })
  }
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      restoreFocus()
      close()
      return
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button'))
      ev.stopPropagation()
      const i = items.indexOf(document.activeElement as HTMLButtonElement)
      const next = ev.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length
      items[next]?.focus()
    }
  }
  const onFocusOut = (e: FocusEvent) => {
    const next = e.relatedTarget as Node | null
    if (menu.contains(next) || (!mobile && !next)) return
    close()
    if (mobile && !wrap.contains(next)) wrap.classList.remove('pn-table-active')
  }
  const close = () => {
    if (openMenu?.el !== menu) return
    openMenu = null
    menu.removeEventListener('focusout', onFocusOut)
    menu.remove()
    wrap.classList.remove('peernotes-table-menu-open')
    if (trigger?.getAttribute('aria-haspopup') === 'menu') trigger.setAttribute('aria-expanded', 'false')
    document.removeEventListener('pointerdown', onDown, true)
    window.removeEventListener('blur', close)
    view.scrollDOM.removeEventListener('scroll', onScroll)
    viewport?.removeEventListener('resize', positionMenu)
    viewport?.removeEventListener('scroll', positionMenu)
    menu.removeEventListener('keydown', onKey)
    if (mobile) {
      // Outside taps can dismiss the menu before their focus change takes effect.
      queueMicrotask(() => {
        if (!wrap.contains(wrap.ownerDocument.activeElement) && openMenu?.wrap !== wrap)
          wrap.classList.remove('pn-table-active')
      })
    }
  }
  // Moving focus to the mobile menu can close the keyboard and scroll the editor.
  const onScroll = mobile ? positionMenu : close
  document.addEventListener('pointerdown', onDown, true)
  window.addEventListener('blur', close)
  view.scrollDOM.addEventListener('scroll', onScroll)
  openMenu = { el: menu, wrap, trigger, close }
  viewport?.addEventListener('resize', positionMenu)
  viewport?.addEventListener('scroll', positionMenu)
  menu.addEventListener('focusout', onFocusOut)
  menu.addEventListener('keydown', onKey)
  menu.querySelector('button')?.focus({ preventScroll: true })
}

/** Source text of a cell as the user edits it (escaped pipes shown plain). */
function unescapeCell(text: string): string {
  return text.replace(/\\\|/g, '|')
}

function cellSelectionOffset(el: HTMLElement, node: Node | null, offset: number): number | null {
  if (!node || !el.contains(node)) return null
  const range = el.ownerDocument.createRange()
  range.selectNodeContents(el)
  range.setEnd(node, offset)
  return range.toString().length
}

function mapCellOffset(changes: ChangeDesc, before: TableCell, after: TableCell, offset: number): number {
  // Convert between editable cell offsets and Markdown offsets for escaped pipes.
  for (const match of before.text.matchAll(/\\\|/g)) {
    if (match.index >= offset) break
    offset++
  }
  const sourceOffset = changes.mapPos(before.from + offset, -1) - after.from
  return unescapeCell(after.text.slice(0, Math.max(0, sourceOffset))).length
}

function placeCaret(el: HTMLElement, selectAll: boolean): void {
  const sel = el.ownerDocument.getSelection()
  if (!sel) return
  const range = el.ownerDocument.createRange()
  range.selectNodeContents(el)
  if (!selectAll) range.collapse(false)
  sel.removeAllRanges()
  sel.addRange(range)
}

/**
 * The table a widget currently shows. Null while the view
 * is redrawing the widget: a focused cell that is being removed fires focusout during
 * the view's update, when posAtDOM can no longer place the old widget and throws.
 */
export function currentTable(wrap: HTMLElement, view: Pick<EditorView, 'state' | 'posAtDOM'>): TableBlock | null {
  if (!wrap.isConnected) return null
  let pos: number
  try {
    pos = view.posAtDOM(wrap)
  } catch {
    return null
  }
  const scan = view.state.field(blockField, false)?.scan
  if (!scan) return tableAt(view.state.doc.toString(), pos)
  return (
    scan.scannedTables.find((table) => table.editable !== false && pos >= table.blockFrom && pos <= table.to) ?? null
  )
}

function cellPosition(el: HTMLElement): { row: number; col: number } {
  return { row: (el.parentElement as HTMLTableRowElement).rowIndex, col: (el as HTMLTableCellElement).cellIndex }
}

function cellText(t: TableBlock | null, row: number, col: number): string {
  if (!t) return ''
  return (row === 0 ? t.header : t.rows[row - 1])?.[col]?.text ?? ''
}

/** Focus cell (`row`, `col`) of the table widget that starts at `from`. */
function focusTableCell(view: EditorView, from: number, row: number, col: number, selectAll: boolean): boolean {
  for (const w of Array.from(view.contentDOM.querySelectorAll<HTMLElement>('.peernotes-table-wrap'))) {
    if (view.posAtDOM(w) !== from) continue
    const table = w.querySelector('table')
    if (!table) return false
    const cells = table.rows[Math.min(row, table.rows.length - 1)]?.cells
    const el = cells?.[Math.min(col, cells.length - 1)]
    if (!el || !el.hasAttribute('contenteditable')) return false
    el.focus()
    placeCaret(el, selectAll)
    return true
  }
  return false
}

/** Leave the table: caret just before (`up`) or after it, in the editor. */
function leaveTable(view: EditorView, t: TableBlock, up: boolean): void {
  const doc = view.state.doc
  ;(view.contentDOM.ownerDocument.activeElement as HTMLElement | null)?.blur()
  view.focus()
  // A table at the very start or end of the note gets a line to land on.
  if (view.state.readOnly) {
    view.dispatch({ selection: { anchor: up ? Math.max(0, t.blockFrom - 1) : Math.min(doc.length, t.to + 1) } })
  } else if (up && t.blockFrom === 0)
    view.dispatch({ changes: { from: 0, insert: '\n' }, selection: { anchor: 0 }, scrollIntoView: true })
  else if (!up && t.to >= doc.length)
    view.dispatch({
      changes: { from: doc.length, insert: '\n' },
      selection: { anchor: doc.length + 1 },
      scrollIntoView: true
    })
  else view.dispatch({ selection: { anchor: up ? t.blockFrom - 1 : t.to + 1 }, scrollIntoView: true })
}

/** Run a structural table op from a cell, then focus `next` in the rebuilt table. */
function runCellOp(
  wrap: HTMLElement,
  view: EditorView,
  op: TableOp,
  at: { row: number; col: number },
  next: { row: number; col: number; select: boolean }
): void {
  const t = currentTable(wrap, view)
  if (!t || view.state.readOnly) return
  const plan = planTableOp(view.state.doc.toString(), t.blockFrom, op, at)
  dispatchTablePlan(view, t.blockFrom, plan, next)
}

function cellFindRanges(marks: DecorationSet | undefined, cell?: TableCell): FindRange[] {
  if (!cell) return []
  return findRangesIn(marks, cell.from, cell.to)
    .filter(({ from, to }) => (from === to ? from >= cell.from && from <= cell.to : from < cell.to && to > cell.from))
    .map(({ from, to, active }) => ({
      from: Math.max(from, cell.from) - cell.from,
      to: Math.min(to, cell.to) - cell.from,
      active
    }))
}

function markEditedCell(view: EditorView, el: HTMLElement, t: TableBlock | null, row: number, col: number): void {
  const cell = (row === 0 ? t?.header : t?.rows[row - 1])?.[col]
  markTableCellMatches(el, cell?.text ?? '', cellFindRanges(view.state.field(findMarks, false), cell))
}

/** In-place cell editing: typing writes the cell's source; keys move between cells. */
function bindTableCells(wrap: HTMLElement, view: EditorView): void {
  const cellOf = (e: Event) => {
    const target = e.target as HTMLElement | null
    if (
      target?.closest('button[data-pn-live-footnote], button.pn-embed-card, button.pn-embed-image') ||
      attachmentAnchor(target)
    ) {
      return null
    }
    return target?.closest<HTMLElement>('th,td') ?? null
  }
  // Typing in a cell belongs to the cell: keep these events from reaching the
  // editor's own handlers (its keymap, paste and input handling), which would
  // act on the note instead. Our handlers below run first, on the wrapper.
  for (const type of [
    'keydown',
    'keypress',
    'keyup',
    'beforeinput',
    'input',
    'paste',
    'cut',
    'copy',
    'drop',
    'compositionstart',
    'compositionupdate',
    'compositionend'
  ]) {
    wrap.addEventListener(type, (e) => {
      if (cellOf(e)) e.stopPropagation()
    })
  }
  wrap.addEventListener('focusin', (e) => {
    const el = cellOf(e)
    if (!el) return
    if (view.state.readOnly) {
      el.blur()
      return
    }
    targetCellHandle(wrap, el)
    // Show the cell's markdown while it is being edited.
    const { row, col } = cellPosition(el)
    const t = currentTable(wrap, view)
    const raw = unescapeCell(cellText(t, row, col))
    if (el.textContent !== raw || el.querySelector('mark.pn-find-match')) {
      el.textContent = raw
      placeCaret(el, false)
    }
    markEditedCell(view, el, t, row, col)
  })
  wrap.addEventListener('focusout', (e) => {
    if (!wrap.contains(e.relatedTarget as Node | null) && openMenu?.wrap !== wrap) {
      const handle = wrap.querySelector<HTMLButtonElement>('.peernotes-cell-handle')
      if (handle) handle.hidden = true
    }
    const el = cellOf(e)
    if (!el || !el.isConnected) return
    const t = currentTable(wrap, view)
    if (!t) return // the widget is being redrawn; its new cells render themselves
    const { row, col } = cellPosition(el)
    el.innerHTML = renderCellHtml(
      cellText(t, row, col),
      view.state.field(webImagesField),
      view.state.field(blockField).scan.syntax.references,
      view.state.field(blockField).scan.syntax.footnotes,
      embedRenderOptions(view.state),
      view.state.facet(mobileLinks)
    )
    markEditedCell(view, el, t, row, col)
  })
  // Android can send a deletion beforeinput from a cell without a usable keydown.
  wrap.addEventListener('beforeinput', (event) => {
    const e = event as InputEvent
    if (view.state.readOnly || e.isComposing) return
    const backward = e.inputType === 'deleteContentBackward'
    if (!backward && e.inputType !== 'deleteContentForward') return
    const el = cellOf(e)
    const t = el && currentTable(wrap, view)
    if (el && t && selectFromCellEdge(view, t, el, backward)) e.preventDefault()
  })
  wrap.addEventListener('input', (e) => {
    const el = cellOf(e)
    if (!el || view.state.readOnly) return
    const t = currentTable(wrap, view)
    if (!t) return
    const { row, col } = cellPosition(el)
    const plan = planSetCell(view.state.doc.toString(), t.blockFrom, row, col, el.textContent ?? '')
    if (plan) view.dispatch({ changes: plan.changes, userEvent: 'input.type' })
  })
  wrap.addEventListener('keydown', (e) => {
    const el = cellOf(e)
    if (!el || e.isComposing) return
    const t = currentTable(wrap, view)
    if (!t) return
    const { row, col } = cellPosition(el)
    const cols = t.align.length
    const last = t.rows.length
    const mod = e.ctrlKey || e.metaKey
    const key = e.key
    const handled = () => {
      e.preventDefault()
      e.stopPropagation()
    }
    if (mod && !e.altKey && !e.shiftKey && (key === 'a' || key === 'A')) {
      // The browser's select-all would escape to the whole note; select the cell.
      handled()
      placeCaret(el, true)
      return
    }
    if (mod && !e.altKey && (key === 'z' || key === 'Z' || key === 'y')) {
      // Undo/redo go through the shared Yjs history, not the cell's own.
      handled()
      const redo = key === 'y' || e.shiftKey
      yUndoManagerKeymap[redo ? 1 : 0].run?.(view)
      return
    }
    if (mod && e.altKey && !e.shiftKey && (key === 'ArrowDown' || key === 'ArrowRight')) {
      handled()
      if (key === 'ArrowDown') runCellOp(wrap, view, 'addRow', { row, col }, { row: row + 1, col, select: false })
      else runCellOp(wrap, view, 'addColumn', { row, col }, { row, col: col + 1, select: row === 0 })
      return
    }
    if (mod || e.altKey) return
    if (view.state.readOnly) {
      if (key === 'Enter' || key === 'Tab') handled()
      return
    }
    if (key === 'ContextMenu' || (key === 'F10' && e.shiftKey)) {
      handled()
      const handle = targetCellHandle(wrap, el)
      if (handle) openCellHandleMenu(view, wrap, handle)
    } else if (
      !e.shiftKey &&
      (key === 'Backspace' || key === 'Delete') &&
      selectFromCellEdge(view, t, el, key === 'Backspace')
    ) {
      handled()
    } else if (key === 'Tab') {
      handled()
      if (e.shiftKey) {
        if (col > 0) focusTableCell(view, t.blockFrom, row, col - 1, false)
        else if (row > 0) focusTableCell(view, t.blockFrom, row - 1, cols - 1, false)
        else leaveTable(view, t, true)
      } else if (col < cols - 1) focusTableCell(view, t.blockFrom, row, col + 1, false)
      else if (row < last) focusTableCell(view, t.blockFrom, row + 1, 0, false)
      else runCellOp(wrap, view, 'addRowEnd', { row, col }, { row: row + 1, col: 0, select: false })
    } else if (key === 'Enter') {
      handled()
      if (e.shiftKey) return
      const empty = row === last && row > 0 && (t.rows[row - 1] ?? []).every((c) => c.text === '')
      if (empty) {
        const plan = planTableOp(view.state.doc.toString(), t.blockFrom, 'enter', { row, col })
        if (plan) {
          ;(el.ownerDocument.activeElement as HTMLElement | null)?.blur()
          view.focus()
          dispatchTableAction(view, {
            changes: plan.changes,
            selection: plan.selection,
            scrollIntoView: true
          })
        }
      } else runCellOp(wrap, view, 'addRow', { row, col }, { row: row + 1, col, select: false })
    } else if (key === 'Escape') {
      handled()
      leaveTable(view, t, false)
    } else if (key === 'ArrowDown' && !e.shiftKey && !hasVisualLine(el, false)) {
      handled()
      if (row < last) focusTableCell(view, t.blockFrom, row + 1, col, false)
      else leaveTable(view, t, false)
    } else if (key === 'ArrowUp' && !e.shiftKey && !hasVisualLine(el, true)) {
      handled()
      if (row > 0) focusTableCell(view, t.blockFrom, row - 1, col, false)
      else leaveTable(view, t, true)
    }
  })
}

function cellCaret(cell: HTMLElement) {
  const selection = cell.ownerDocument.getSelection()
  if (!selection?.rangeCount || !selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  return cell.contains(range.startContainer) ? range : null
}

function hasVisualLine(cell: HTMLElement, up: boolean): boolean {
  const selection = cell.ownerDocument.getSelection()
  if (selection?.anchorNode && !selection.isCollapsed && cell.contains(selection.anchorNode)) return true
  const caret = cellCaret(cell)
  if (!caret) return false
  const contents = cell.ownerDocument.createRange()
  contents.selectNodeContents(cell)
  const lines = Array.from(contents.getClientRects()).filter((rect) => rect.bottom > rect.top)
  const current =
    Array.from(caret.getClientRects()).find((rect) => rect.bottom > rect.top) ??
    (caret.startOffset === 0 ? lines[0] : lines.at(-1))
  if (!current) return false
  const middle = (current.top + current.bottom) / 2
  return lines.some((rect) => (up ? rect.bottom <= middle : rect.top >= middle))
}

function atCellEdge(cell: HTMLElement, start: boolean): boolean {
  const caret = cellCaret(cell)
  if (!caret) return false
  const rest = cell.ownerDocument.createRange()
  rest.selectNodeContents(cell)
  if (start) rest.setEnd(caret.startContainer, caret.startOffset)
  else rest.setStart(caret.startContainer, caret.startOffset)
  return rest.toString() === ''
}

function selectFromCellEdge(view: EditorView, table: TableBlock, cell: HTMLElement, backward: boolean): boolean {
  const { row, col } = cellPosition(cell)
  if (backward ? row !== 0 || col !== 0 : row !== table.rows.length || col !== table.align.length - 1) return false
  if (!atCellEdge(cell, backward)) return false
  cell.blur()
  view.focus()
  selectTable(view, table)
  return true
}

function selectTable(view: EditorView, table: TableBlock): void {
  view.dispatch({
    selection: { anchor: table.blockFrom, head: table.to },
    scrollIntoView: true,
    effects: EditorView.announce.of(view.state.phrase('Table selected'))
  })
}

function deleteAtTableEdge(view: EditorView, backward: boolean): boolean {
  const { state } = view
  const { main, ranges } = state.selection
  if (state.readOnly || ranges.length !== 1) return false
  let adjacent = main.head
  if (main.empty) {
    const { from, to, number } = state.doc.lineAt(main.head)
    if (backward && main.head === from && number > 1) adjacent = state.doc.line(number - 1).to
    if (!backward && main.head === to && number < state.doc.lines) adjacent = state.doc.line(number + 1).from
  }
  let table: TableBlock | undefined
  state
    .field(blockField)
    .decorations.between(Math.min(main.from, adjacent), Math.max(main.to, adjacent), (_, __, deco) => {
      const widget = deco.spec.widget
      if (!(widget instanceof TableWidget)) return
      const t = widget.table
      const edge = backward ? t.to : t.blockFrom
      if (main.empty ? edge === main.head || edge === adjacent : t.blockFrom === main.from && t.to === main.to)
        table = t
    })
  if (!table) return false
  if (!main.empty) {
    dispatchTableAction(view, {
      changes: { from: table.blockFrom, to: table.to },
      selection: { anchor: table.blockFrom },
      scrollIntoView: true
    })
  } else if (backward && main.head !== table.to) {
    if (!focusTableCell(view, table.blockFrom, table.rows.length, table.align.length - 1, false)) {
      view.dispatch({ selection: { anchor: table.to }, scrollIntoView: true })
    }
  } else selectTable(view, table)
  return true
}

/** A Mermaid fence drawn in place or previewed below its source. */
export class MermaidWidget extends WidgetType {
  // Keep the last SVG across widget replacements, keyed by the opening fence
  // position so it follows edits elsewhere in the note.
  static readonly history = ViewPlugin.define(() => ({
    drawn: new Map<number, { source: string; theme: DiagramTheme; svg: string }>(),
    update(update: ViewUpdate) {
      if (!update.docChanged) return
      const mapped: typeof this.drawn = new Map()
      for (const [pos, diagram] of this.drawn) {
        const next = update.changes.mapPos(pos, 1, MapMode.TrackAfter)
        if (next !== null) mapped.set(next, diagram)
      }
      this.drawn = mapped
    }
  }))

  private static readonly cleanup = new WeakMap<HTMLElement, () => void>()

  readonly block: MermaidBlock
  private readonly editing: boolean
  private readonly editable: boolean

  constructor(block: MermaidBlock, editing = false, editable = true) {
    super()
    this.block = block
    this.editing = editing
    this.editable = editable
  }

  eq(other: MermaidWidget): boolean {
    return (
      other.block.source === this.block.source &&
      other.editing === this.editing &&
      other.editable === this.editable &&
      other.block.to - other.block.from === this.block.to - this.block.from &&
      other.block.sourceFrom - other.block.from === this.block.sourceFrom - this.block.from
    )
  }

  get estimatedHeight(): number {
    return diagramHeight(this.block.source, 'default') ?? diagramHeight(this.block.source, 'dark') ?? 200
  }

  toDOM(view: EditorView): HTMLElement {
    const { source, from, to, sourceFrom } = this.block
    const wrap = document.createElement('div')
    wrap.className = 'peernotes-mermaid-widget'
    if (this.editing) wrap.classList.add('peernotes-mermaid-widget-editing')
    const diagram = document.createElement('div')
    wrap.appendChild(diagram)
    const history = view.plugin(MermaidWidget.history)
    let latest = history?.drawn.get(from)
    if (latest) fillDiagram(diagram, source, latest)
    else if (!this.editing) fillPending(diagram, source)

    let mounted = true
    let generation = 0
    let stopTheme: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const redraw = (debounce: boolean) => {
      clearTimeout(timer)
      timer = undefined
      const theme = pickTheme(view.dom)
      const width = diagram.clientWidth || 0
      const request = ++generation
      const isCurrent = () => mounted && wrap.isConnected && generation === request
      const remember = (validSource: string, svg: string) => {
        latest = { source: validSource, theme, svg }
        history?.drawn.set(view.posAtDOM(wrap) - (this.editing ? to - from : 0), latest)
      }
      const show = (result: DiagramResult) => {
        fillDiagram(diagram, source, result, latest?.svg)
        rememberHeight(wrap, source, theme)
        view.requestMeasure()
      }
      const apply = (result: DiagramResult | undefined) => {
        if (!result || !isCurrent()) return
        if ('svg' in result) remember(source, result.svg)
        show(result)
        if ('error' in result && latest && latest.theme !== theme && latest.source !== source) {
          const validSource = latest.source
          void renderDiagram(validSource, theme, width, isCurrent).then((fallback) => {
            if (!fallback || !('svg' in fallback) || !isCurrent()) return
            remember(validSource, fallback.svg)
            show(result)
          })
        }
      }
      const hit = cachedDiagram(source, theme, width)
      const render = () => {
        timer = undefined
        void renderDiagram(source, theme, width, isCurrent).then(apply)
      }
      if (hit) apply(hit)
      else if (debounce) timer = setTimeout(render, 300)
      else render()
    }
    // CodeMirror attaches the widget after toDOM returns.
    queueMicrotask(() => {
      if (!mounted || !wrap.isConnected) return
      redraw(this.editing)
      stopTheme = observeDiagramTheme(view.dom, () => redraw(timer !== undefined))
    })
    MermaidWidget.cleanup.set(wrap, () => {
      mounted = false
      clearTimeout(timer)
      stopTheme?.()
    })

    if (!this.editing && this.editable) {
      const enterEdit = () => {
        if (view.state.readOnly) return
        const start = view.posAtDOM(wrap)
        view.dispatch({
          selection: { anchor: Math.min(start + sourceFrom - from, view.state.doc.length) },
          scrollIntoView: true
        })
        view.focus()
      }
      const edit = document.createElement('button')
      edit.type = 'button'
      edit.className = 'peernotes-mermaid-edit'
      edit.textContent = 'Edit'
      edit.setAttribute('aria-label', 'Edit diagram')
      edit.addEventListener('click', enterEdit)
      wrap.appendChild(edit)
      if (!view.dom.parentElement?.classList.contains('pn-mobile-editor')) {
        wrap.classList.add('peernotes-mermaid-widget-clickable')
        diagram.addEventListener('click', enterEdit)
      }
    }
    return wrap
  }

  destroy(dom: HTMLElement): void {
    MermaidWidget.cleanup.get(dom)?.()
    MermaidWidget.cleanup.delete(dom)
  }

  ignoreEvent(): boolean {
    return true
  }
}

/** Collapsed front matter: a "Properties" chip with the key count. */
class FrontMatterWidget extends WidgetType {
  readonly keys: number
  readonly caret: number
  readonly source: string
  constructor(fm: FrontMatterBlock, source: string) {
    super()
    this.keys = fm.keys
    this.caret = fm.caret
    this.source = source
  }
  eq(other: FrontMatterWidget): boolean {
    return other.source === this.source
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('div')
    el.className = 'peernotes-properties'
    el.setAttribute('role', 'button')
    el.tabIndex = -1
    const label = document.createElement('span')
    label.textContent = 'Properties'
    const count = document.createElement('span')
    count.className = 'peernotes-properties-count'
    count.textContent = String(this.keys)
    el.append(label, count)
    el.title = 'Click to edit the properties'
    el.addEventListener('mousedown', (e) => {
      e.preventDefault()
      // A caret inside the block expands it to raw text.
      view.dispatch({ selection: { anchor: Math.min(this.caret, view.state.doc.length) } })
      view.focus()
    })
    return el
  }
  ignoreEvent(): boolean {
    return true
  }
}

class InlineTextWidget extends WidgetType {
  readonly text: string
  constructor(text: string) {
    super()
    this.text = text
  }
  eq(other: InlineTextWidget): boolean {
    return other.text === this.text
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.textContent = this.text
    return span
  }
}

const hideDeco = Decoration.replace({})
const bulletDeco = Decoration.replace({ widget: new BulletWidget() })
const ruleDeco = Decoration.replace({ widget: new RuleWidget() })
const strikeDeco = Decoration.mark({ class: 'peernotes-strike' })
const linkDeco = Decoration.mark({ class: 'peernotes-link' })

// ---------------------------------------------------------------------------
// Layer 2: marker hiding + widgets
// ---------------------------------------------------------------------------

const HEADING_RE = /^ATXHeading[1-6]$/

interface PreviewBuild {
  decorations: DecorationSet
  /** The hide / replace subset: ranges the caret must skip over. */
  atomic: DecorationSet
}

export function buildPreview(view: Pick<EditorView, 'state' | 'visibleRanges' | 'hasFocus'>): PreviewBuild {
  const state = view.state
  const webImages = state.field(webImagesField)
  const math = state.facet(mathEnabled)
  const { covered, scan } = state.field(blockField)
  const { tree, references, footnotes } = scan.syntax
  const folds = state.field(calloutFolds)
  const doc = state.doc
  // Like Obsidian, an unfocused editor reveals nothing: a freshly opened note
  // has its caret at 0, which would otherwise show the first heading's `#`.
  const selection: readonly Span[] = view.hasFocus ? state.selection.ranges : []
  const read = (from: number, to: number) => doc.sliceString(from, to)
  const out: Range<Decoration>[] = []
  const atomic: Range<Decoration>[] = []
  const seen = new Set<string>()

  const add = (key: string, range: Range<Decoration>) => {
    if (seen.has(key)) return
    // Inside a block widget (table / front matter) nothing else is drawn.
    if (covered.some((c) => range.from >= c.from && range.from <= c.to)) return
    seen.add(key)
    out.push(range)
    if (key.charCodeAt(0) === 104 /* h */ || key.charCodeAt(0) === 114 /* r */) atomic.push(range)
  }
  const embeds = embedRenderOptions(state)
  const touches = (from: number, to: number) => selectionTouches(selection, from, to)
  const touchesLine = (pos: number) => {
    const line = doc.lineAt(pos)
    return touches(line.from, line.to)
  }
  const mobile = state.facet(mobileLinks)
  const hide = (from: number, to: number) => {
    while (from < to) {
      const end = Math.min(to, doc.lineAt(from).to)
      if (end > from) add(`h${from}:${end}`, hideDeco.range(from, end))
      from = end + 1
    }
  }
  const replaceWith = (from: number, to: number, deco: Decoration, tag: string) => {
    if (to > from && doc.lineAt(from).to >= to) add(`r${from}:${to}:${tag}`, deco.range(from, to))
  }
  const lineClass = (pos: number, cls: string) =>
    add(`l${pos}:${cls}`, decorationFor({ type: 'line', class: cls }).range(pos))

  for (const visible of view.visibleRanges) {
    tree.iterate({
      from: visible.from,
      to: visible.to,
      enter: (ref) => {
        const name = ref.name
        const node = ref.node

        if (name === 'FrontMatter' || name === 'Table' || name === 'LinkReference') return false
        if (name !== 'SetextHeading1' && name !== 'SetextHeading2') {
          for (const spec of syntaxDecorations(node, read, (pos) => doc.lineAt(pos))) {
            if (spec.type === 'line') lineClass(spec.from, spec.class)
            else add(`m${spec.from}:${spec.to}:${spec.class}`, decorationFor(spec).range(spec.from, spec.to))
          }
        }

        if (name === 'SetextHeading1' || name === 'SetextHeading2') {
          // Text line(s) are styled like ATX headings; the `===` / `---`
          // underline collapses while the selection is elsewhere.
          const mark = node.getChild('HeaderMark')
          const level = name === 'SetextHeading1' ? 'peernotes-h1' : 'peernotes-h2'
          const underline = mark ? doc.lineAt(mark.from) : null
          const lastText = underline ? underline.number - 1 : doc.lineAt(ref.to).number
          const firstText = doc.lineAt(ref.from).number
          for (
            let n = Math.max(firstText, doc.lineAt(visible.from).number);
            n <= Math.min(lastText, doc.lineAt(visible.to).number);
            n++
          ) {
            lineClass(doc.line(n).from, level)
          }
          if (mark && underline && !touches(ref.from, ref.to)) {
            lineClass(underline.from, 'peernotes-setext-underline')
            hide(mark.from, underline.to)
          }
          return // inline children (emphasis, links, ...) still get walked
        }

        if (HEADING_RE.test(name)) {
          if (!touchesLine(ref.from)) {
            let first = true
            for (let child = node.firstChild; child; child = child.nextSibling) {
              if (child.name !== 'HeaderMark') continue
              let end = child.to
              if (first) {
                // The space(s) after the leading `#`s go with them.
                while (end < doc.length && /[ \t]/.test(doc.sliceString(end, end + 1))) end++
              }
              first = false
              hide(child.from, end)
            }
          }
          return // keep walking: headings can hold emphasis, links, ...
        }

        switch (name) {
          case 'InlineMath': {
            if (math && (state.readOnly || !touches(ref.from, ref.to)) && doc.lineAt(ref.from).to >= ref.to) {
              const widget = new MathWidget(inlineMath(node, read), !state.readOnly)
              replaceWith(ref.from, ref.to, Decoration.replace({ widget }), 'math')
            }
            return false
          }

          case 'Emphasis':
          case 'StrongEmphasis':
          case 'InlineCode':
          case 'Strikethrough': {
            if (name === 'Strikethrough') add(`s${ref.from}:${ref.to}`, strikeDeco.range(ref.from, ref.to))
            if (!touches(ref.from, ref.to)) {
              for (let c = node.firstChild; c; c = c.nextSibling) {
                if (c.name === 'EmphasisMark' || c.name === 'StrikethroughMark' || c.name === 'CodeMark') {
                  hide(c.from, c.to)
                }
              }
            }
            return
          }

          case 'Link': {
            const marks = node.getChildren('LinkMark')
            const link = parsedLink(node, read, references)
            if (marks.length < 2 || !link) return
            const lineEnd = doc.lineAt(ref.from).to
            if (
              link.kind === 'external' &&
              isAttachmentUrl(link.href) &&
              !touches(ref.from, ref.to) &&
              (mobile || ref.to <= lineEnd)
            ) {
              const markup = renderPreviewCell(
                read(ref.from, ref.to),
                webImages,
                references,
                undefined,
                undefined,
                mobile
              )
              const widget = new EmbedWidget(markup)
              replaceWith(ref.from, Math.min(ref.to, lineEnd), Decoration.replace({ widget }), 'attachment')
              // View decorations can replace text only within a line.
              if (ref.to > lineEnd) hide(lineEnd + 1, ref.to)
              return false
            }
            if (marks[1].from > marks[0].to) add(`k${ref.from}`, linkDeco.range(marks[0].to, marks[1].from))
            if (!touches(ref.from, ref.to)) {
              hide(marks[0].from, marks[0].to)
              hide(marks[1].from, ref.to)
            }
            return
          }

          case 'Autolink':
          case 'URL': {
            if (!parsedLink(node, read, references)) return
            const url = name === 'Autolink' ? node.getChild('URL') : node
            if (!url) return
            add(`k${ref.from}`, linkDeco.range(url.from, url.to))
            if (!touches(ref.from, ref.to)) {
              hide(ref.from, url.from)
              hide(url.to, ref.to)
            }
            return false
          }

          case 'CRLFHardBreak':
            if (read(ref.from + 1, ref.from + 2) !== '\r') return false
          // fall through
          case 'Escape':
          case 'HardBreak':
            if (!touchesLine(ref.from) && read(ref.from, ref.from + 1) === '\\') hide(ref.from, ref.from + 1)
            return false

          case 'Entity': {
            if (!touchesLine(ref.from)) {
              const source = read(ref.from, ref.to)
              const decoded = decodeMarkdownText(source)
              if (decoded !== source) {
                replaceWith(ref.from, ref.to, Decoration.replace({ widget: new InlineTextWidget(decoded) }), 'entity')
              }
            }
            return false
          }

          case 'FootnoteReference': {
            const label = read(ref.from + 2, ref.to - 1)
            const note = footnotes.get(label)
            if (note?.number && !touches(ref.from, ref.to)) {
              replaceWith(
                ref.from,
                ref.to,
                Decoration.replace({ widget: new FootnoteRefWidget(label, note.number) }),
                'fn'
              )
            }
            return false
          }

          case 'Embed': {
            if (!touches(ref.from, ref.to)) {
              const widget = new EmbedWidget(renderEmbedSource(read(ref.from, ref.to), embeds))
              replaceWith(ref.from, ref.to, Decoration.replace({ widget }), 'embed')
            }
            return false
          }

          case 'FootnoteDefinition': {
            const first = doc.lineAt(Math.max(ref.from, visible.from)).number
            const last = doc.lineAt(Math.min(ref.to, visible.to)).number
            for (let n = first; n <= last; n++) lineClass(doc.line(n).from, 'peernotes-footnote-definition')
            return // The definition can contain math and embed widgets.
          }

          case 'WikiLink':
          case 'Highlight': {
            if (touches(ref.from, ref.to)) return false
            const markers =
              name === 'Highlight' ? highlightMarkers(ref) : wikilinkMarkers(read(ref.from, ref.to), ref.from)
            for (const marker of markers) hide(marker.from, marker.to)
            return false
          }

          case 'Image': {
            const parsed = previewImage(nodeSource(node, read), references)
            if (!parsed) return false
            const { url, alt } = parsed
            if (!isPreviewableImageUrl(url) && !isRemoteImageUrl(url) && /^[\w+.-]+:/.test(url)) return false
            const blocked = isRemoteImageUrl(url) && !webImages
            let widget: WidgetType
            if (!touches(ref.from, ref.to)) {
              if (isAttachmentUrl(url)) {
                const hash = url.slice('attachment:'.length)
                widget = new AttachmentImageWidget(
                  hash,
                  alt,
                  state.field(attachmentCacheField).get(hash)?.url ?? null,
                  'start'
                )
              } else {
                widget = blocked ? new ImagePlaceholderWidget(url) : new ImageWidget(url, alt, 'start')
              }
              replaceWith(ref.from, ref.to, Decoration.replace({ widget }), `img:${blocked ? 'x' : ''}${url}`)
            } else {
              if (isAttachmentUrl(url)) {
                const hash = url.slice('attachment:'.length)
                widget = new AttachmentImageWidget(
                  hash,
                  alt,
                  state.field(attachmentCacheField).get(hash)?.url ?? null,
                  'end'
                )
              } else {
                widget = blocked ? new ImagePlaceholderWidget(url) : new ImageWidget(url, alt, 'end')
              }
              // Raw syntax while editing, with the preview underneath.
              add(`iw${ref.to}`, Decoration.widget({ widget, side: 1 }).range(ref.to))
            }
            return false
          }

          case 'ListMark': {
            const item = node.parent
            if (!item) return false
            const box = taskBox(item, read)
            if (box) {
              const from = doc.lineAt(ref.from).from === doc.lineAt(box.from).from ? ref.from : box.from
              if (!touches(from, box.to)) {
                const checked = /[xX]/.test(doc.sliceString(box.from, box.to))
                replaceWith(
                  from,
                  box.to,
                  Decoration.replace({ widget: new CheckboxWidget(checked, box.from - from) }),
                  `cb${checked}`
                )
              }
            } else if (item.parent?.name === 'BulletList' && !touches(ref.from, ref.to)) {
              replaceWith(ref.from, ref.to, bulletDeco, 'bullet')
            }
            return false
          }

          case 'HorizontalRule': {
            if (!touchesLine(ref.from)) replaceWith(ref.from, ref.to, ruleDeco, 'hr')
            return false
          }

          case 'Blockquote': {
            const callout = parsedCallout(node, read)
            const head = doc.lineAt(callout?.markerFrom ?? ref.from)
            const first = doc.lineAt(Math.max(ref.from, visible.from)).number
            const last = doc.lineAt(Math.min(ref.to, visible.to)).number
            if (callout) {
              // Tint the body and show the header icon off the cursor line.
              const body = `peernotes-callout peernotes-callout-body peernotes-callout-${callout.type}`
              for (let n = first; n <= last; n++) if (n !== head.number) lineClass(doc.line(n).from, body)
              const showHead = head.number >= first && head.number <= last
              if (showHead && callout.fold) {
                const expanded = folds.get(callout.markerFrom) ?? callout.fold === '+'
                const button = new CalloutToggleWidget(callout.title || callout.defaultTitle, expanded)
                add(`w${callout.markerFrom}`, Decoration.widget({ widget: button, side: -1 }).range(callout.markerFrom))
              }
              if (showHead && !touchesLine(head.from)) {
                replaceWith(
                  callout.markerFrom,
                  callout.markerTo,
                  Decoration.replace({
                    widget: new CalloutHeadWidget(callout.kind, callout.title ? '' : callout.defaultTitle)
                  }),
                  `co:${callout.kind}:${callout.title ? 't' : callout.defaultTitle}`
                )
              }
            } else {
              for (let n = first; n <= last; n++) lineClass(doc.line(n).from, 'peernotes-quote')
            }
            return
          }

          case 'QuoteMark': {
            if (!touchesLine(ref.from)) {
              let end = ref.to
              if (doc.sliceString(end, end + 1) === ' ') end++
              hide(ref.from, end)
            }
            return false
          }

          case 'FencedCode': {
            fencedCode(node, visible)
            return false
          }
        }
        return
      }
    })
  }

  /** Line boxes for a fenced block; fence lines collapse while outside it. */
  function fencedCode(node: SyntaxNode, visible: Span): void {
    const inside = touches(node.from, node.to)
    const first = doc.lineAt(node.from)
    const last = doc.lineAt(node.to)
    const marks = node.getChildren('CodeMark')
    const closing =
      marks.length >= 2 &&
      doc.lineAt(marks[marks.length - 1].from).number === last.number &&
      last.number !== first.number
    const from = Math.max(first.number, doc.lineAt(Math.max(node.from, visible.from)).number)
    const to = Math.min(last.number, doc.lineAt(Math.min(node.to, visible.to)).number)
    for (let n = from; n <= to; n++) {
      const line = doc.line(n)
      const isOpen = n === first.number
      const isClose = closing && n === last.number
      const collapsed = (isOpen || isClose) && !inside
      let cls = 'peernotes-codeblock'
      if (isOpen) cls += ' peernotes-codeblock-first'
      if (n === last.number) cls += ' peernotes-codeblock-last'
      if (collapsed) cls += ' peernotes-codefence'
      lineClass(line.from, cls)
      if (collapsed) {
        const mark = isOpen ? marks[0] : marks[marks.length - 1]
        hide(mark.from, line.to)
      }
    }
  }

  return { decorations: Decoration.set(out, true), atomic: Decoration.set(atomic, true) }
}

class LivePreviewPlugin {
  decorations: DecorationSet
  atomic: DecorationSet
  /** True while an IME composition left the decorations stale. */
  dirty = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(view: EditorView) {
    const built = buildPreview(view)
    this.decorations = built.decorations
    this.atomic = built.atomic
  }

  update(update: ViewUpdate): void {
    const relevantEffect = (e: StateEffect<unknown>) =>
      e.is(setWebImagesEffect) ||
      e.is(attachmentCacheEffect) ||
      e.is(refreshAttachmentsEffect) ||
      e.is(refreshEmbedsEffect) ||
      e.is(setCalloutFold)
    const effectsChanged = update.transactions.some((tr) => tr.effects.some(relevantEffect))
    if (!(
      update.docChanged ||
      update.selectionSet ||
      update.focusChanged ||
      update.viewportChanged ||
      effectsChanged ||
      this.dirty ||
      update.startState.readOnly !== update.state.readOnly ||
      update.startState.facet(mobileLinks) !== update.state.facet(mobileLinks) ||
      update.startState.facet(mathEnabled) !== update.state.facet(mathEnabled) ||
      syntaxTree(update.startState) !== syntaxTree(update.state)
    )) {
      return
    }
    if (update.view.compositionStarted && !update.focusChanged && !effectsChanged) {
      // IME composition (Android keyboards re-write the composing text node):
      // rebuilding marks/replacements now would fight the browser. Keep the
      // old decorations, shifted over the edit, and rebuild at compositionend.
      this.decorations = this.decorations.map(update.changes)
      this.atomic = this.atomic.map(update.changes)
      this.dirty = true
      return
    }
    const built = buildPreview(update.view)
    this.decorations = built.decorations
    this.atomic = built.atomic
    this.dirty = false
  }

  /** compositionend: rebuild once the browser/CodeMirror have settled. */
  afterComposition(view: EditorView): void {
    if (!this.dirty) return
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      if (view.compositionStarted) this.afterComposition(view)
      else view.dispatch({})
    }, 60)
  }

  destroy(): void {
    if (this.timer !== null) clearTimeout(this.timer)
  }
}

const livePreviewPlugin = ViewPlugin.fromClass(LivePreviewPlugin, {
  decorations: (plugin) => plugin.decorations,
  eventHandlers: {
    compositionend(_event, view) {
      this.afterComposition(view)
    }
  }
})

// ---------------------------------------------------------------------------
// Layer 3: Ctrl/Cmd+click opens links
// ---------------------------------------------------------------------------

export function liveLinkAt(view: EditorView, pos: number) {
  const { tree, references } = view.state.field(blockField).scan.syntax
  return linkAtPosition(tree, (from, to) => view.state.sliceDoc(from, to), references, pos)
}

const linkClicks = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (!(event.ctrlKey || event.metaKey) || event.button !== 0) return false
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
    if (pos === null) return false
    const { tree, footnotes } = view.state.field(blockField).scan.syntax
    if (footnotes.size) {
      const before = tree.resolveInner(pos, -1)
      const ref = before.name === 'FootnoteReference' ? before : tree.resolveInner(pos, 1)
      if (ref.name === 'FootnoteReference') {
        const label = view.state.sliceDoc(ref.from + 2, ref.to - 1)
        if (footnotes.has(label)) {
          event.preventDefault()
          jumpToFootnote(view, label)
          return true
        }
      }
    }
    const link = liveLinkAt(view, pos)
    if (!link) return false
    event.preventDefault()
    const detail = link.kind === 'external' ? { href: link.href } : { target: link.target }
    view.dom.dispatchEvent(
      new CustomEvent(link.kind === 'external' ? 'peernotes:open-link' : 'peernotes:open-wikilink', {
        detail,
        bubbles: true
      })
    )
    return true
  }
})

export interface LivePreviewOptions extends EmbedResolvers {
  mobile?: boolean
  /** Render TeX equations in Live mode. Defaults to true. */
  math?: boolean
  /** Preview `![](http(s)://…)` images. Default false (privacy: a placeholder chip is shown). */
  webImages?: boolean
  undoManager?: Pick<UndoManager, 'stopCapturing'>
  /**
   * Resolve `attachment:<hash>` references used in `![alt](attachment:<hash>)`.
   * Returns a displayable `data:` URL, or `null` when the attachment is missing.
   */
  resolveAttachment?: (hash: string) => Promise<string | null>
}

/** True when `url` is an `attachment:<hash>` reference (64 hex chars). */
export { isAttachmentUrl } from './live-preview-plan.ts'

/**
 * The live-preview extension: Obsidian-style editing. Hides syntax markers
 * outside the selection, draws task checkboxes / bullets / rules / images,
 * styles code blocks, quotes and callouts, and brings the proportional-font
 * theme. Combine with `markdown()` (GFM) and the Yjs bindings, e.g.
 * `EditorState.create({ extensions: [markdown({ base: markdownLanguage }), livePreview()] })`.
 */
export function livePreview(options: LivePreviewOptions = {}): Extension {
  return [
    mobileLinks.of(options.mobile === true),
    mathEnabled.of(options.math !== false),
    options.undoManager ? tableUndo.of(options.undoManager) : [],
    Prec.highest(
      keymap.of([
        { key: 'Delete', run: (view) => deleteAtTableEdge(view, false) },
        { key: 'Backspace', run: (view) => deleteAtTableEdge(view, true) }
      ])
    ),
    webImagesInit.of(options.webImages === true),
    webImagesField,
    attachmentResolverFacet.of(options.resolveAttachment ?? null),
    embedResolversFacet.of(options),
    attachmentCacheField,
    attachmentResolver,
    calloutFolds,
    blockField,
    MermaidWidget.history,
    livePreviewPlugin,
    // Hidden markers and widgets are atomic: the caret skips over them.
    EditorView.atomicRanges.of((view) => view.plugin(livePreviewPlugin)?.atomic ?? Decoration.none),
    EditorView.focusChangeEffect.of((_state, focusing) => setFocusEffect.of(focusing)),
    linkClicks,
    options.mobile ? chromeTheme : desktopChromeTheme,
    options.mobile ? liveTheme : desktopLiveTheme,
    liveHighlighting,
    EditorView.editorAttributes.of({ class: LIVE_ROOT_CLASS })
  ]
}
