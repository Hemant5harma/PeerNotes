// Table editing: add / delete / move rows and columns, alignment, column
// widths and full width, moving between cells, and keeping the columns lined
// up. Every operation is a pure planner (text + caret in, changes + caret
// out) so it runs in Node tests without a DOM.

import {
  formatTableMeta,
  scanTables,
  splitRow,
  type TableAlign,
  type TableBlock,
  type TableCell,
  type TableMeta
} from './live-preview-blocks.ts'
import type { FormatPlan } from './format.ts'

export type TableOp =
  | 'addRow'
  | 'addRowEnd'
  | 'insertRowAbove'
  | 'addColumn'
  | 'addColumnEnd'
  | 'insertColumnLeft'
  | 'deleteRow'
  | 'deleteColumn'
  | 'moveRowUp'
  | 'moveRowDown'
  | 'moveColumnLeft'
  | 'moveColumnRight'
  | 'alignLeft'
  | 'alignCenter'
  | 'alignRight'
  | 'alignNone'
  | 'toggleFull'
  | 'resetWidths'
  | 'format'
  | 'nextCell'
  | 'prevCell'
  | 'enter'

/** Smallest column width a drag can set, in px. */
export const MIN_COLUMN_WIDTH = 40
/** Width given to a new column when the others all have one, in px. */
const NEW_COLUMN_WIDTH = 120

/** The table holding `pos` (its settings line included), or null. */
export function tableAt(doc: string, pos: number): TableBlock | null {
  for (const t of scanTables(doc)) if (pos >= t.blockFrom && pos <= t.to) return t
  return null
}

type Change = FormatPlan['changes'][number]

interface SourceRow {
  from: number
  /** End of text, excluding the line break. */
  to: number
  end: number
  indent: string
  leadingPipe: boolean
  cells: TableCell[]
  /** The source of each cell, including spaces and excluding its pipes. */
  spans: { from: number; to: number }[]
}

function sourceRow(doc: string, from: number, cells?: TableCell[]): SourceRow {
  const nl = doc.indexOf('\n', from)
  const to = nl === -1 ? doc.length : nl - (doc[nl - 1] === '\r' ? 1 : 0)
  const text = doc.slice(from, to)
  const indent = /^[ \t]*/.exec(text)![0]
  const leadingPipe = text[indent.length] === '|'
  const start = from + indent.length + Number(leadingPipe)
  cells ??= splitRow(text, from)
  const spans = cells.map((cell) => {
    let a = cell.from
    let b = cell.to
    while (a > start && /[ \t]/.test(doc[a - 1])) a--
    while (b < to && /[ \t]/.test(doc[b])) b++
    return { from: a, to: b }
  })
  return { from, to, end: nl === -1 ? to : nl + 1, indent, leadingPipe, cells, spans }
}

function sourceRows(doc: string, t: TableBlock): SourceRow[] {
  const header = sourceRow(doc, t.from, t.header)
  const delimiter = sourceRow(doc, header.end)
  const rows = [header, delimiter]
  for (const cells of t.rows) rows.push(sourceRow(doc, rows[rows.length - 1].end, cells))
  return rows
}

function lineIndex(row: number): number {
  return row === 0 ? 0 : row + 1
}

function cellAt(rows: SourceRow[], pos: number, cols: number): { row: number; col: number } {
  let line = rows.findIndex((r) => pos < r.end)
  if (line === -1) line = rows.length - 1
  const spans = rows[line].spans
  let col = 0
  while (col + 1 < cols && col + 1 < spans.length && pos >= spans[col + 1].from) col++
  return { row: Math.max(0, line - 1), col }
}

function cellAnchor(line: SourceRow, col: number): number {
  const cell = line.cells[col]
  if (!cell) return line.to
  if (cell.text) return cell.to
  return Math.min(cell.to, line.spans[col].from + 1)
}

function newline(doc: string, line: SourceRow, fallback: SourceRow): string {
  return doc.slice(line.to, line.end) || doc.slice(fallback.to, fallback.end)
}

function finishRow(doc: string, line: SourceRow, col: number, local: Change[], other: Change[] = []): FormatPlan {
  let from = line.from
  let text = doc.slice(from, line.to)
  for (const change of [...local].sort((a, b) => b.from - a.from)) {
    text = text.slice(0, change.from - from) + change.insert + text.slice(change.to - from)
  }
  for (const change of other) {
    if (change.to <= line.from) from += change.insert.length - (change.to - change.from)
  }
  const anchor = from + cellAnchor(sourceRow(text, 0), col)
  return { changes: [...other, ...local].sort((a, b) => a.from - b.from), selection: caret(anchor) }
}

function insertRow(doc: string, rows: SourceRow[], cols: number, at: number, col: number): FormatPlan {
  const prev = rows[at]
  const separator = newline(doc, prev, rows[0])
  const indent = rows[1].indent
  const from = prev.end
  // Insert past the existing newline so a peer append still lands in the previous cell.
  const prefix = prev.end === prev.to ? separator : ''
  const insert = prefix + indent + '|' + '  |'.repeat(cols) + (prefix ? '' : separator)
  return {
    changes: [{ from, to: from, insert }],
    selection: caret(from + prefix.length + indent.length + 2 + col * 3)
  }
}

function removeRow(line: SourceRow, prev: SourceRow): Change {
  return { from: line.end === line.to ? prev.to : line.from, to: line.end, insert: '' }
}

function moveRow(doc: string, rows: SourceRow[], from: number, to: number, col: number): FormatPlan {
  const src = rows[from]
  const dest = rows[to]
  const text = doc.slice(src.from, src.to)
  const cell = (src.cells[col]?.to ?? src.to) - src.from
  if (Math.abs(to - from) === 1) {
    const swap = doc.slice(dest.from, dest.to)
    const start = dest.from + (from < to ? swap.length - text.length : 0)
    const changes = [
      { from: src.from, to: src.to, insert: swap },
      { from: dest.from, to: dest.to, insert: text }
    ].sort((a, b) => a.from - b.from)
    return { changes, selection: caret(start + cell) }
  }
  const removing = removeRow(src, rows[from - 1])
  const separator = newline(doc, src, rows[0])
  const down = from < to
  const atEnd = down && dest.end === dest.to
  const at = down ? dest.end : dest.from
  const inserting = { from: at, to: at, insert: atEnd ? separator + text : text + separator }
  const start = at - (down ? removing.to - removing.from : 0) + (atEnd ? separator.length : 0)
  return { changes: down ? [removing, inserting] : [inserting, removing], selection: caret(start + cell) }
}

function delimiter(align: TableAlign, width: number): string {
  const left = align === 'left' || align === 'center' ? ':' : ''
  const right = align === 'right' || align === 'center' ? ':' : ''
  return left + '-'.repeat(Math.max(1, width - left.length - right.length)) + right
}

function tableWidths(t: TableBlock): (number | null)[] {
  return t.align.map((_, c) => t.meta.widths[c] ?? null)
}

function changeMeta(doc: string, t: TableBlock, meta: TableMeta): Change[] {
  const text = formatTableMeta(meta)
  if (text === formatTableMeta(t.meta)) return []
  const line = sourceRow(doc, t.blockFrom)
  if (t.blockFrom === t.from) {
    if (!text) return []
    return [{ from: line.from, to: line.from, insert: line.indent + text + doc.slice(line.to, line.end) }]
  }
  if (!text) return [{ from: line.from, to: line.end, insert: '' }]
  const from = line.from + line.indent.length
  return [{ from, to: from + doc.slice(from, line.to).trimEnd().length, insert: text }]
}

// Markdown-it treats a pipe immediately after a backslash as escaped, even after a run of backslashes.
function closeCell(raw: string): string {
  return raw + (raw.endsWith('\\') ? ' |' : '|')
}

function insertCell(line: SourceRow, col: number, raw: string, protectStart = false): Change {
  const existing = line.spans[col]
  if (existing) {
    let insert = closeCell(raw)
    if (col === 0 && !line.leadingPipe) {
      insert = protectStart || !raw.trim() ? '|' + insert : insert.trimStart()
    }
    return { from: existing.from, to: existing.from, insert }
  }
  const last = line.spans[line.spans.length - 1]
  const trailingPipe = last ? last.to < line.to : line.leadingPipe
  const from = last ? last.to + Number(trailingPipe) : line.from + line.indent.length + Number(trailingPipe)
  const lastCell = line.cells.at(-1)
  const endsWithBackslash = lastCell?.to === from && lastCell.text.endsWith('\\')
  const pipe = trailingPipe ? '' : endsWithBackslash ? ' |' : '|'
  const insert = pipe + '  |'.repeat(col - line.spans.length) + closeCell(raw)
  return { from, to: from, insert }
}

function deleteCell(line: SourceRow, col: number, moving: boolean): Change | null {
  const span = line.spans[col]
  if (!span) return null
  if (line.spans.length === 1 && !moving) {
    return { from: line.from + line.indent.length, to: line.to, insert: '|  |' }
  }
  if (span.to === line.to) {
    return { from: span.from - 1, to: span.to, insert: '' }
  }
  // A cell becoming first can start with Markdown block syntax or an empty value.
  const protectStart = col === 0 && !line.leadingPipe
  return { from: span.from, to: span.to + 1, insert: protectStart ? '|' : '' }
}

function changeColumns(
  doc: string,
  t: TableBlock,
  rows: SourceRow[],
  row: number,
  col: number,
  edit: (line: SourceRow, index: number) => Change[],
  widths: (number | null)[]
): FormatPlan {
  const target = lineIndex(row)
  const changes = changeMeta(doc, t, { ...t.meta, widths })
  let local: Change[] = []
  rows.forEach((line, i) => {
    const edits = edit(line, i)
    if (i === target) local = edits
    else changes.push(...edits)
  })
  return finishRow(doc, rows[target], col, local, changes)
}

function addColumn(doc: string, t: TableBlock, rows: SourceRow[], row: number, col: number): FormatPlan {
  const widths = tableWidths(t)
  widths.splice(col, 0, widths.every((width) => width !== null) ? NEW_COLUMN_WIDTH : null)
  return changeColumns(
    doc,
    t,
    rows,
    row,
    col,
    (line, i) => [insertCell(line, col, i === 0 ? ' Column ' + (t.align.length + 1) + ' ' : i === 1 ? ' --- ' : '  ')],
    widths
  )
}

function moveColumn(doc: string, t: TableBlock, rows: SourceRow[], row: number, from: number, to: number): FormatPlan {
  const widths = tableWidths(t)
  const [width] = widths.splice(from, 1)
  widths.splice(to, 0, width)
  return changeColumns(
    doc,
    t,
    rows,
    row,
    to,
    (line) => {
      const src = line.spans[from]
      if (!src) return line.spans[to] ? [insertCell(line, to, '  ')] : []
      const raw = doc.slice(src.from, src.to)
      if (line.spans.length === 1) {
        return [{ from: line.from + line.indent.length, to: line.to, insert: '|' + '  |'.repeat(to) + closeCell(raw) }]
      }
      const inserting = insertCell(line, from < to ? to + 1 : to, raw, true)
      const removing = deleteCell(line, from, true)!
      return [inserting, removing]
    },
    widths
  )
}

const MAX_PADDING = 40
let graphemes: Intl.Segmenter | undefined
// East Asian Fullwidth and Wide ranges, excluding ambiguous-width characters.
const WIDE =
  /^[\u1100-\u115f\u2329-\u232a\u2e80-\u303e\u3041-\ua4c6\ua960-\ua97c\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6b\uff01-\uff60\uffe0-\uffe6\u{16fe0}-\u{18dff}\u{1b000}-\u{1b2ff}\u{1f200}-\u{1f251}\u{20000}-\u{3fffd}]/u

function graphemeWidth(segment: string): number {
  if (/^[\p{Mark}\p{Cf}]+$/u.test(segment)) return 0
  if (WIDE.test(segment) || /\p{Emoji_Presentation}|\uFE0F|\u20E3/u.test(segment)) return 2
  if (segment.includes('\u200d') && /\p{Extended_Pictographic}/u.test(segment)) return 2
  return 1
}

function displayWidth(text: string): number {
  if (/^[\x20-\x7e]*$/.test(text)) return text.length
  let width = 0
  if (typeof Intl.Segmenter === 'function') {
    graphemes ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    for (const { segment } of graphemes.segment(text)) width += graphemeWidth(segment)
  } else {
    const segments = text.match(
      /\p{Regional_Indicator}{2}|[^\u200d]\p{Mark}*\p{Emoji_Modifier}?(?:\u200d[^\u200d]\p{Mark}*\p{Emoji_Modifier}?)*|\u200d/gu
    )
    for (const segment of segments ?? []) width += graphemeWidth(segment)
  }
  return width
}

function formatTable(doc: string, t: TableBlock, rows: SourceRow[], row: number, col: number): FormatPlan {
  const widths = t.align.map(() => 3)
  const sizes = rows.map((line, i) =>
    i === 1
      ? []
      : line.cells.slice(0, widths.length).map((cell, c) => {
          const size = displayWidth(cell.text)
          widths[c] = Math.max(widths[c], size)
          return size
        })
  )
  const target = lineIndex(row)
  const other: Change[] = []
  let local: Change[] = []
  rows.forEach((line, i) => {
    const from = line.from + line.indent.length
    const to = line.spans[widths.length]?.from ?? line.to
    let insert = '|'
    widths.forEach((width, c) => {
      const text = i === 1 ? delimiter(t.align[c], Math.min(width, 3 + MAX_PADDING)) : (line.cells[c]?.text ?? '')
      const size = sizes[i][c] ?? 0
      const pad = i === 1 || size > MAX_PADDING ? 0 : Math.min(width - size, MAX_PADDING)
      insert += ' ' + text + ' '.repeat(pad) + ' |'
    })
    if (doc.slice(from, to) === insert) return
    const change = { from, to, insert }
    if (i === target) local = [change]
    else other.push(change)
  })
  return finishRow(doc, rows[target], col, local, other)
}

/**
 * Plan a table operation at caret `pos`, or at cell `at` when given (row 0 =
 * header). Returns null when the caret is not in a table or the operation does
 * not apply there.
 */
export function planTableOp(
  doc: string,
  pos: number,
  op: TableOp,
  at?: { row: number; col: number }
): FormatPlan | null {
  const t = tableAt(doc, pos)
  if (!t) return null
  const rows = sourceRows(doc, t)
  const cols = t.align.length
  const last = t.rows.length
  let { row, col } = at
    ? { row: Math.max(0, Math.min(last, at.row)), col: Math.max(0, Math.min(cols - 1, at.col)) }
    : cellAt(rows, pos, cols)
  const index = lineIndex(row)
  const line = rows[index]
  switch (op) {
    case 'format':
      return formatTable(doc, t, rows, row, col)
    case 'addRow':
      return insertRow(doc, rows, cols, row + 1, col)
    case 'insertRowAbove':
      return insertRow(doc, rows, cols, Math.max(1, row), col)
    case 'addRowEnd':
      return insertRow(doc, rows, cols, last + 1, 0)
    case 'addColumn':
      return addColumn(doc, t, rows, row, col + 1)
    case 'insertColumnLeft':
      return addColumn(doc, t, rows, row, col)
    case 'addColumnEnd':
      return addColumn(doc, t, rows, row, cols)
    case 'deleteRow': {
      if (row === 0) return null
      const change = removeRow(line, rows[index - 1])
      const target = rows[row === last ? lineIndex(row - 1) : index + 1]
      return finishRow(doc, target, col, [], [change])
    }
    case 'deleteColumn': {
      if (cols <= 1) return null
      const widths = tableWidths(t)
      widths.splice(col, 1)
      return changeColumns(
        doc,
        t,
        rows,
        row,
        Math.min(col, cols - 2),
        (r) => {
          const change = deleteCell(r, col, false)
          return change ? [change] : []
        },
        widths
      )
    }
    case 'moveRowUp':
      return row > 1 ? moveRow(doc, rows, index, index - 1, col) : null
    case 'moveRowDown':
      return row > 0 && row < last ? moveRow(doc, rows, index, index + 1, col) : null
    case 'moveColumnLeft':
    case 'moveColumnRight': {
      const to = op === 'moveColumnLeft' ? col - 1 : col + 1
      return to < 0 || to >= cols ? null : moveColumn(doc, t, rows, row, col, to)
    }
    case 'alignLeft':
    case 'alignCenter':
    case 'alignRight':
    case 'alignNone': {
      const next = op === 'alignLeft' ? 'left' : op === 'alignCenter' ? 'center' : op === 'alignRight' ? 'right' : null
      if (t.align[col] === next) return null
      const cell = rows[1].cells[col]
      return finishRow(
        doc,
        line,
        col,
        [],
        [{ from: cell.from, to: cell.to, insert: delimiter(next, cell.text.length) }]
      )
    }
    case 'toggleFull':
      return finishRow(doc, line, col, [], changeMeta(doc, t, { ...t.meta, full: !t.meta.full }))
    case 'resetWidths':
      return t.meta.widths.every((w) => w === null)
        ? null
        : finishRow(doc, line, col, [], changeMeta(doc, t, { ...t.meta, widths: [] }))
    case 'nextCell':
    case 'prevCell': {
      if (op === 'nextCell') {
        if (col < cols - 1) col++
        else if (row < last) {
          row++
          col = 0
        } else return { changes: [], selection: caret(line.end) }
      } else if (col > 0) col--
      else if (row > 0) {
        row--
        col = cols - 1
      } else return null
      const target = rows[lineIndex(row)]
      if (target.cells[col]) return { changes: [], selection: caret(cellAnchor(target, col)) }
      if (op === 'prevCell') return { changes: [], selection: caret(target.cells.at(-1)?.to ?? target.to) }
      const change = insertCell(target, col, '  ')
      return { changes: [change], selection: caret(change.from + change.insert.length - 2) }
    }
    case 'enter':
      if (row === last && row > 0 && line.cells.every((c) => c.text === '')) {
        return { changes: [{ from: line.from, to: line.end, insert: '' }], selection: caret(line.from) }
      }
      return insertRow(doc, rows, cols, row + 1, col)
  }
}

/** Move a body row (row 0 is the header). Null when nothing moves. */
export function planMoveRow(doc: string, pos: number, from: number, to: number): FormatPlan | null {
  const t = tableAt(doc, pos)
  if (!t || from < 1 || from > t.rows.length) return null
  const target = Math.max(1, Math.min(t.rows.length, to))
  return target === from ? null : moveRow(doc, sourceRows(doc, t), lineIndex(from), lineIndex(target), 0)
}

/** Move column `from` to index `to`. Null when nothing moves. */
export function planMoveColumn(doc: string, pos: number, from: number, to: number): FormatPlan | null {
  const t = tableAt(doc, pos)
  if (!t || from < 0 || from >= t.align.length) return null
  const target = Math.max(0, Math.min(t.align.length - 1, to))
  return target === from ? null : moveColumn(doc, t, sourceRows(doc, t), 0, from, target)
}

/** Set every column's width in px (null = automatic). Null when nothing changes. */
export function planSetWidths(doc: string, pos: number, widths: (number | null)[]): FormatPlan | null {
  const t = tableAt(doc, pos)
  if (!t) return null
  const current = tableWidths(t)
  const next = current.map((_, c) => {
    const w = widths[c]
    return w === null || w === undefined || !Number.isFinite(w) ? null : Math.max(MIN_COLUMN_WIDTH, Math.round(w))
  })
  if (next.every((w, c) => w === current[c])) return null
  return finishRow(doc, sourceRow(doc, t.from, t.header), 0, [], changeMeta(doc, t, { ...t.meta, widths: next }))
}

function caret(pos: number): { anchor: number; head: number } {
  return { anchor: pos, head: pos }
}

/** A cell's text as stored in the source: one line, bare `|` escaped. */
export function escapeCellText(text: string): string {
  return text.replace(/\r?\n|\r/g, ' ').replace(/\\?\|/g, '\\|')
}

/**
 * Plan setting the text of cell (`row`, `col`) of the table holding `pos`
 * (row 0 = header). Keep the unchanged ends of an existing cell so concurrent
 * edits can merge there. Returns null when there is no table or nothing changes.
 */
export function planSetCell(doc: string, pos: number, row: number, col: number, text: string): FormatPlan | null {
  const t = tableAt(doc, pos)
  if (!t) return null
  const cells = row === 0 ? t.header : t.rows[row - 1]
  if (!cells || col < 0 || col >= Math.max(t.align.length, cells.length)) return null
  // Markdown trims cells, so a space typed at the end is kept in the cell on
  // screen and only reaches the file with the next character.
  const value = escapeCellText(text).trim()
  const cell = cells[col]
  if (cell) {
    if (cell.text === value) return null
    if (cell.from !== cell.to) {
      const start = doc.lastIndexOf('\n', cell.from - 1) + 1
      if (col === 0 && !value && !doc.slice(start, cell.from).includes('|')) {
        const hasPipe = /^[ \t]*\|/.test(doc.slice(cell.to))
        const insert = hasPipe ? '| ' : '|  |'
        return { changes: [{ from: cell.from, to: cell.to, insert }], selection: caret(cell.from + 2) }
      }
      let prefix = 0
      while (prefix < cell.text.length && prefix < value.length && cell.text[prefix] === value[prefix]) prefix++
      // Yjs replaces split surrogate pairs with U+FFFD.
      if (/[\uD800-\uDBFF]/.test(cell.text.charAt(prefix - 1))) prefix--
      let oldEnd = cell.text.length
      let newEnd = value.length
      while (oldEnd > prefix && newEnd > prefix && cell.text[oldEnd - 1] === value[newEnd - 1]) {
        oldEnd--
        newEnd--
      }
      if (/[\uDC00-\uDFFF]/.test(cell.text.charAt(oldEnd))) {
        oldEnd++
        newEnd++
      }
      return {
        changes: [{ from: cell.from + prefix, to: cell.from + oldEnd, insert: value.slice(prefix, newEnd) }],
        selection: caret(cell.from + value.length)
      }
    }
    // An empty cell: replace the blank run between its pipes with " value ".
    let from = cell.from
    let to = cell.to
    while (from > 0 && /[ \t]/.test(doc[from - 1])) from--
    while (to < doc.length && /[ \t]/.test(doc[to])) to++
    const insert = ` ${value} `
    return { changes: [{ from, to, insert }], selection: caret(from + insert.length - 1) }
  }
  const line = sourceRows(doc, t)[lineIndex(row)]
  const change = insertCell(line, col, ` ${value} `)
  return finishRow(doc, line, col, [change])
}
