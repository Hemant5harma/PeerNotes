// Pure helpers for the block-level parts of the live preview: GFM tables,
// YAML front-matter chip, callout headers, web-image placeholders. Like
// live-preview-scan.ts this module is CodeMirror-free and DOM-free so Node
// tests (test/blocks.test.mjs) can run it directly.

import MarkdownIt, { type StateBlock } from 'markdown-it'
import type { SyntaxNode } from '@lezer/common'
import {
  mathBlockRule,
  renderPreviewCell,
  type EmbedResolvers,
  type LiveFootnote,
  type PreviewReferences
} from './markdown.ts'
import {
  frontMatterEnd,
  FRONT_MATTER_RE,
  isMermaidFence,
  parseLiveMarkdown,
  type ReadSource,
  type SourceLine
} from './live-preview-scan.ts'
import { findLiveFrontMatter } from './front-matter-parser.ts'
import type { Span } from './live-preview-plan.ts'

// ---------------------------------------------------------------------------
// HTML escaping + table cell rendering
// ---------------------------------------------------------------------------

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Render a cell with the same inline grammar and image policy as Reading. */
export function renderCellHtml(
  text: string,
  webImages = false,
  references?: PreviewReferences,
  footnotes?: ReadonlyMap<string, LiveFootnote>,
  embeds?: EmbedResolvers,
  useAttachmentLinks = false
): string {
  return renderPreviewCell(text.replace(/\\\|/g, '|'), webImages, references, footnotes, embeds, useAttachmentLinks)
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export type TableAlign = 'left' | 'center' | 'right' | null

export interface TableCell {
  /** Absolute offsets of the trimmed cell text. */
  from: number
  to: number
  text: string
}

export interface TableBlock extends Span {
  /** `from` = start of the header line, `to` = end of the last row line. */
  align: TableAlign[]
  /** When the table is inside a container, structural edits may be unavailable. */
  editable?: boolean
  header: TableCell[]
  rows: TableCell[][]
  /** Source from `blockFrom` to `to` (settings line included). */
  source: string
  /** Column widths and full-width, from the settings comment above the table. */
  meta: TableMeta
  /** Start of the settings comment line, or `from` when there is none. */
  blockFrom: number
}

/**
 * Table settings markdown cannot express. They live in an HTML comment on the
 * block directly before the table, which other markdown apps hide:
 * `<!-- table cols=120,auto,240 full -->` (widths in px, `auto` = unset).
 */
export interface TableMeta {
  widths: (number | null)[]
  full: boolean
}

export const TABLE_META_RE = /^[ \t]*<!--\s*table\b([^>]*?)\s*-->[ \t]*$/

export function parseTableMeta(line: string): TableMeta | null {
  const m = TABLE_META_RE.exec(line)
  if (!m) return null
  const meta: TableMeta = { widths: [], full: false }
  for (const token of m[1].trim().split(/\s+/)) {
    if (token === 'full') meta.full = true
    else if (token.startsWith('cols=')) {
      meta.widths = token
        .slice(5)
        .split(',')
        .map((w) => {
          const n = Number.parseInt(w, 10)
          return Number.isFinite(n) && n > 0 ? Math.min(n, 4000) : null
        })
    }
  }
  return meta
}

/** The settings comment for `meta`, or null when everything is default. */
export function formatTableMeta(meta: TableMeta): string | null {
  const parts: string[] = []
  if (meta.widths.some((w) => w !== null))
    parts.push('cols=' + meta.widths.map((w) => (w === null ? 'auto' : String(Math.round(w)))).join(','))
  if (meta.full) parts.push('full')
  return parts.length ? `<!-- table ${parts.join(' ')} -->` : null
}

/** Split one table row into cells (unescaped `|` separates). `base` = line start offset. */
export function splitRow(line: string, base: number): TableCell[] {
  const cells: TableCell[] = []
  let start = 0
  const lead = /^[ \t]*/.exec(line)![0].length
  let i = lead
  if (line[i] === '|') {
    i++
    start = i
  }
  const push = (end: number) => {
    let a = start
    let b = end
    while (a < b && /[ \t]/.test(line[a])) a++
    while (b > a && /[ \t\r]/.test(line[b - 1])) b--
    cells.push({ from: base + a, to: base + b, text: line.slice(a, b) })
  }
  // Markdown-it's table splitter escapes a pipe after any backslash, even in code spans.
  for (; i < line.length; i++) {
    if (line[i] === '|' && line[i - 1] !== '\\') {
      push(i)
      start = i + 1
    }
  }
  // Text after the last pipe is a cell unless it is only whitespace.
  if (line.slice(start).trim() !== '') push(line.length)
  return cells
}

const DELIM_CELL_RE = /^:?-+:?$/

function delimiterAligns(cells: TableCell[]): TableAlign[] | null {
  if (cells.length === 0) return null
  const out: TableAlign[] = []
  for (const c of cells) {
    if (!DELIM_CELL_RE.test(c.text)) return null
    const l = c.text.startsWith(':')
    const r = c.text.endsWith(':')
    out.push(l && r ? 'center' : r ? 'right' : l ? 'left' : null)
  }
  return out
}

// Parse block boundaries only. Recognize HTML blocks to keep them outside the
// editable table range, even though Reading mode escapes raw HTML.
const tableParser = new MarkdownIt({ html: true })

// Match Reading's block-token adjacency, which allows blank lines between tokens.
function tableMetaRule(state: StateBlock, startLine: number, _endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false
  if (!parseTableMeta(state.src.slice(state.bMarks[startLine], state.eMarks[startLine]))) return false
  if (silent) return true
  const token = state.push('table_meta', '', 0)
  token.map = [startLine, startLine + 1]
  state.line = startLine + 1
  return true
}

tableParser.block.ruler.before('table', 'peernotes_table_meta', tableMetaRule, {
  alt: ['paragraph', 'reference', 'blockquote']
})

tableParser.block.ruler.before('fence', 'peernotes_math_block', mathBlockRule, { alt: ['paragraph', 'blockquote'] })

/** Editable GFM tables, plus quoted tables whose headings Lezer misclassifies. */
export function scanTables(text: string, quotedHeadings?: ReadonlySet<number>): TableBlock[] {
  if (!text.includes('|')) return []
  const tables: TableBlock[] = []
  const lines: { text: string; from: number; to: number }[] = []
  let pos = 0
  for (;;) {
    let nl = text.indexOf('\n', pos)
    if (nl === -1) nl = text.length
    const end = nl < text.length && text[nl - 1] === '\r' ? nl - 1 : nl
    lines.push({ text: text.slice(pos, end), from: pos, to: nl })
    if (nl >= text.length) break
    pos = nl + 1
  }
  let first = 0
  if (FRONT_MATTER_RE.test(lines[0].text)) {
    const end = frontMatterEnd(text, lines[0].to + 1)
    if (end !== -1) while (first < lines.length && lines[first].from < end) first++
  }
  const tokens: ReturnType<typeof tableParser.parse> = []
  tableParser.block.parse(
    lines
      .slice(first)
      .map((line) => line.text)
      .join('\n'),
    tableParser,
    {},
    tokens
  )
  const itemStarts = new Set(tokens.filter((token) => token.type === 'list_item_open').map((token) => token.map?.[0]))
  let quotes = 0
  for (let n = 0; n < tokens.length; n++) {
    const token = tokens[n]
    if (token.type === 'blockquote_open') quotes++
    if (token.type === 'blockquote_close') quotes--
    if (token.type !== 'table_open' || !token.map || itemStarts.has(token.map[0])) continue
    const i = first + token.map[0]
    if (quotes > 0 && !quotedHeadings?.has(lines[i].from)) continue
    const quotePrefix = (line: string) => {
      let prefix = 0
      for (let depth = 0; depth < quotes; depth++) {
        const mark = /^[ \t]{0,3}>[ \t]?/.exec(line.slice(prefix))
        if (!mark) break
        prefix += mark[0].length
      }
      return prefix
    }
    const cells = (line: (typeof lines)[number]) => {
      const prefix = quotePrefix(line.text)
      return splitRow(line.text.slice(prefix), line.from + prefix)
    }
    const end = first + token.map[1]
    const header = cells(lines[i])
    const align = delimiterAligns(cells(lines[i + 1]))
    if (!align || header.length !== align.length) continue
    const rows = lines.slice(i + 2, end).map(cells)
    const from = lines[i].from
    const to = lines[end - 1].to
    const prev = tokens[n - 1]
    const settings = prev?.type === 'table_meta' && prev.map ? lines[first + prev.map[0]] : null
    const meta = settings ? parseTableMeta(settings.text.slice(quotePrefix(settings.text))) : null
    const blockFrom = meta && settings ? settings.from : from
    tables.push({
      from,
      to,
      align,
      header,
      rows,
      source: text.slice(blockFrom, to),
      ...(quotes > 0 ? { editable: false } : {}),
      meta: meta ?? { widths: [], full: false },
      blockFrom
    })
  }
  return tables
}

/** A closed ```` ```mermaid ```` fence. `from`/`to` span the whole fence, opening to closing line. */
export interface MermaidBlock extends Span {
  /** The diagram source between the fence lines (no trailing newline). */
  source: string
  /** Offset of the first source line (where a click puts the caret). */
  sourceFrom: number
}

/** Convert parser rows to source cells, preserving offsets for the table editor. */
export function tableFromSyntax(
  node: SyntaxNode,
  read: ReadSource,
  lineAt: (pos: number) => SourceLine
): TableBlock | null {
  const headerNode = node.getChild('TableHeader')
  const delimiter = node.getChild('TableDelimiter') ?? node.getChild('HeaderMark')
  if (!delimiter) return null
  const cells = (row: SyntaxNode) => splitRow(read(row.from, row.to), row.from)
  const headerLine = lineAt(node.from)
  const headerText = read(node.from, headerNode?.to ?? headerLine.to)
  // Lezer reads a single-column table with a pipe-less delimiter as a heading.
  if (!headerNode && (!headerText.includes('|') || lineAt(delimiter.from).from !== headerLine.to + 1)) return null
  const header = splitRow(headerText, node.from)
  const align = delimiterAligns(cells(delimiter))
  if (!align || header.length !== align.length) return null

  const rows = node.getChildren('TableRow').map(cells)
  const from = lineAt(node.from).from
  const to = lineAt(node.to).to
  let prev = node.prevSibling
  while (prev?.name === 'QuoteMark') prev = prev.prevSibling
  const meta = prev?.name === 'TableMetadata' ? parseTableMeta(read(prev.from, prev.to).trimEnd()) : null
  const blockFrom = meta && prev ? lineAt(prev.from).from : from
  let editable = true
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === 'Blockquote' || (parent.name === 'ListItem' && lineAt(parent.from).from === from)) {
      editable = false
      break
    }
  }
  return {
    align,
    header,
    rows,
    from,
    to,
    blockFrom,
    editable,
    source: read(blockFrom, to),
    meta: meta ?? { widths: [], full: false }
  }
}

export function mermaidFromSyntax(
  node: SyntaxNode,
  read: ReadSource,
  lineAt: (pos: number) => SourceLine
): MermaidBlock | null {
  if (!isMermaidFence(node, read)) return null
  const [open, close] = node.getChildren('CodeMark')
  if (!close) return null
  const content = node.getChildren('CodeText')
  return {
    from: lineAt(open.from).from,
    to: lineAt(close.from).to,
    source: content
      .map((part) => read(part.from, part.to))
      .join('')
      .replace(/\r\n/g, '\n')
      .replace(/\r$/, ''),
    sourceFrom: content[0]?.from ?? Math.min(lineAt(open.to).to + 1, lineAt(close.from).from)
  }
}

export function scanMermaidBlocks(text: string): MermaidBlock[] {
  const blocks: MermaidBlock[] = []
  const read: ReadSource = (from, to) => text.slice(from, to)
  const lineAt = (pos: number) => {
    const end = text.indexOf('\n', pos)
    return { from: pos === 0 ? 0 : text.lastIndexOf('\n', pos - 1) + 1, to: end < 0 ? text.length : end }
  }
  for (const node of parseLiveMarkdown(text).blocks) {
    if (node.name !== 'FencedCode') continue
    const diagram = mermaidFromSyntax(node, read, lineAt)
    if (diagram) blocks.push(diagram)
  }
  return blocks
}

// ---------------------------------------------------------------------------
// Front matter
// ---------------------------------------------------------------------------

export interface FrontMatterBlock extends Span {
  /** Number of `key:` lines. */
  keys: number
  /** Offset of the end of the first property line (a caret target that expands the chip). */
  caret: number
}

/** The leading `--- … ---` block: `from` = 0, `to` = end of the closing `---` line. */
export function scanFrontMatter(text: string): FrontMatterBlock | null {
  const block = findLiveFrontMatter(text)
  if (!block) return null
  const { start, close, to, keys } = block
  const caret = keys > 0 ? text.indexOf('\n', start) : close
  return { from: 0, to, keys, caret }
}

/**
 * Whether the selection expands the front-matter chip. An empty caret at the
 * very start of the note (where a freshly opened note rests) does not.
 */
export function frontMatterTouched(selection: readonly Span[], fm: Span): boolean {
  for (const r of selection) {
    if (r.from === r.to && r.from < 1) continue
    if (r.from <= fm.to && r.to >= Math.max(fm.from, 1)) return true
  }
  return false
}

// ---------------------------------------------------------------------------
// Callouts
// ---------------------------------------------------------------------------

export type CalloutKind = 'note' | 'tip' | 'info' | 'warning' | 'danger' | 'success' | 'question' | 'quote'

export const CALLOUT_KINDS: readonly CalloutKind[] = [
  'note',
  'tip',
  'info',
  'warning',
  'danger',
  'success',
  'question',
  'quote'
]

/** Obsidian's alias names -> one of the eight kinds. Anything else is a note. */
export const CALLOUT_ALIASES: Record<string, CalloutKind> = {
  hint: 'tip',
  important: 'tip',
  todo: 'info',
  caution: 'warning',
  attention: 'warning',
  error: 'danger',
  bug: 'danger',
  failure: 'danger',
  fail: 'danger',
  missing: 'danger',
  check: 'success',
  done: 'success',
  faq: 'question',
  help: 'question',
  cite: 'quote'
}

export function calloutKind(type: string): CalloutKind {
  const t = type.toLowerCase()
  if ((CALLOUT_KINDS as readonly string[]).includes(t)) return t as CalloutKind
  return CALLOUT_ALIASES[t] ?? 'note'
}

/** Unicode glyph icon per kind (no icon font / SVG dependency). */
export const CALLOUT_ICONS: Record<CalloutKind, string> = {
  note: '✎',
  tip: '✨',
  info: 'ℹ',
  warning: '⚠',
  danger: '⛔',
  success: '✔',
  question: '?',
  quote: '❝'
}

export interface CalloutHeader {
  /** The type as written, lower-cased. */
  type: string
  kind: CalloutKind
  /** Foldable marker: '+' / '-' / ''. */
  fold: string
  /** Title text after the marker (may be empty). */
  title: string
  /** Capitalised type, shown when the title is empty. */
  defaultTitle: string
  /** Line-relative span to replace with the icon widget: `[!type]`, fold and trailing blanks. */
  markerFrom: number
  markerTo: number
}

const CALLOUT_HEADER_RE = /^( {0,3}>[ \t]*)\[!([A-Za-z][\w-]*)\]([+-]?)([ \t]*)(.*?)\r?$/

/** Parse a callout's first line (`> [!tip]- Title`); null when it is not one. */
export function calloutHeader(line: string): CalloutHeader | null {
  const m = CALLOUT_HEADER_RE.exec(line)
  if (!m) return null
  const type = m[2].toLowerCase()
  const markerFrom = m[1].length
  const markerTo = markerFrom + 3 + m[2].length + m[3].length + m[4].length
  return {
    type,
    kind: calloutKind(type),
    fold: m[3],
    title: m[5],
    defaultTitle: type.charAt(0).toUpperCase() + type.slice(1),
    markerFrom,
    markerTo
  }
}

// ---------------------------------------------------------------------------
// Web images
// ---------------------------------------------------------------------------

/** True for remote (network) image URLs; data: / blob: are local. */
export function isRemoteImageUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim()) || /^\/\//.test(url.trim())
}

/** Host name of an image URL ('' when unparsable). */
export function imageHost(url: string): string {
  try {
    return new URL(url.trim().startsWith('//') ? `https:${url.trim()}` : url.trim()).hostname
  } catch {
    return ''
  }
}

export function imagePlaceholderText(url: string): string {
  const host = imageHost(url)
  return host ? `Image from ${host} — hidden` : 'Image from the web — hidden'
}
