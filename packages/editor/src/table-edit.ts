// Table editing: add / delete / move rows and columns, alignment, column
// widths and full width, moving between cells, and keeping the columns lined
// up. Every operation is a pure planner (text + caret in, one change + caret
// out) so it runs in Node tests without a DOM.

import { formatTableMeta, scanTables, type TableAlign, type TableBlock } from './live-preview-blocks.ts'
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

interface Model {
  align: TableAlign[]
  /** Row 0 is the header; rows 1.. are the body. */
  rows: string[][]
  widths: (number | null)[]
  full: boolean
}

/** Row (0 = header, the delimiter counts as the header) and column of `pos`. */
function cellAt(doc: string, t: TableBlock, pos: number, cols: number): { row: number; col: number } {
  if (pos < t.from) return { row: 0, col: 0 }
  const lineStart = doc.lastIndexOf('\n', pos - 1) + 1
  let line = 0
  for (let i = t.from; i < lineStart; i++) if (doc[i] === '\n') line++
  const row = line <= 1 ? 0 : line - 1
  const before = doc.slice(lineStart, pos)
  let pipes = 0
  for (let i = 0; i < before.length; i++) {
    if (before[i] === '|' && before[i - 1] !== '\\') pipes++
  }
  if (/^[ \t]*\|/.test(doc.slice(lineStart)) && pipes > 0) pipes--
  return { row, col: Math.max(0, Math.min(cols - 1, pipes)) }
}

function toModel(t: TableBlock): Model {
  const cols = Math.max(t.align.length, ...t.rows.map((r) => r.length))
  const pad = (cells: string[]) => [...cells, ...Array<string>(Math.max(0, cols - cells.length)).fill('')]
  const widths = t.meta.widths.slice(0, cols)
  while (widths.length < cols) widths.push(null)
  return {
    align: [...t.align, ...Array<TableAlign>(cols - t.align.length).fill(null)],
    rows: [pad(t.header.map((c) => c.text)), ...t.rows.map((r) => pad(r.map((c) => c.text)))],
    widths,
    full: t.meta.full
  }
}

function columnWidths(m: Model): number[] {
  return m.align.map((_, c) => Math.max(3, ...m.rows.map((r) => r[c].length)))
}

/**
 * Render the model with padded columns (settings line first, when there is
 * one); returns the text and each cell's text start offset.
 */
function render(m: Model): { text: string; starts: number[][] } {
  const cols = m.align.length
  const widths = columnWidths(m)
  const lines: string[] = []
  const starts: number[][] = []
  let offset = 0
  const metaLine = formatTableMeta({ widths: m.widths, full: m.full })
  if (metaLine) {
    lines.push(metaLine)
    offset += metaLine.length + 1
  }
  const emit = (cells: string[], track: boolean) => {
    const rowStarts: number[] = []
    let line = '|'
    for (let c = 0; c < cols; c++) {
      line += ' '
      rowStarts.push(offset + line.length)
      line += cells[c].padEnd(widths[c]) + ' |'
    }
    if (track) starts.push(rowStarts)
    lines.push(line)
    offset += line.length + 1
  }
  emit(m.rows[0], true)
  emit(
    m.align.map((a, c) => {
      const w = widths[c]
      if (a === 'center') return ':' + '-'.repeat(w - 2) + ':'
      if (a === 'right') return '-'.repeat(w - 1) + ':'
      if (a === 'left') return ':' + '-'.repeat(w - 1)
      return '-'.repeat(w)
    }),
    false
  )
  for (const r of m.rows.slice(1)) emit(r, true)
  return { text: lines.join('\n'), starts }
}

/** Insert a column at `at`, keeping widths complete when every column has one. */
function insertColumn(m: Model, at: number): void {
  const cols = m.align.length
  m.align.splice(at, 0, null)
  m.rows.forEach((r, i) => r.splice(at, 0, i === 0 ? `Column ${cols + 1}` : ''))
  const allSized = m.widths.length > 0 && m.widths.every((w) => w !== null)
  m.widths.splice(at, 0, allSized ? NEW_COLUMN_WIDTH : null)
}

function moveItem<T>(list: T[], from: number, to: number): void {
  const [item] = list.splice(from, 1)
  list.splice(to, 0, item)
}

/** Rewrite the table holding `pos` with `m`, caret in cell (`row`, `col`). */
function rewrite(t: TableBlock, m: Model, row: number, col: number): FormatPlan {
  const { text, starts } = render(m)
  const r = Math.max(0, Math.min(m.rows.length - 1, row))
  const c = Math.max(0, Math.min(m.align.length - 1, col))
  const anchor = t.blockFrom + starts[r][c] + m.rows[r][c].length
  return { changes: [{ from: t.blockFrom, to: t.to, insert: text }], selection: caret(anchor) }
}

/** Insert after the delimiter or a body row without replacing any existing cells. */
function insertRow(doc: string, t: TableBlock, m: Model, row: number, col: number): FormatPlan {
  const headerEnd = doc.indexOf('\n', t.from)
  let end = headerEnd
  for (let line = 0; line < row; line++) end = doc.indexOf('\n', end + 1)
  const from = end < 0 ? t.to : end + 1
  const separator = doc[(end < 0 ? headerEnd : end) - 1] === '\r' ? '\r\n' : '\n'
  // Insert after the existing newline so an append to the previous cell
  // still lands in that cell when its source has no trailing pipe.
  let insert = (end < 0 ? separator : '') + '|'
  let anchor = from
  for (const [c, width] of columnWidths(m).entries()) {
    if (c === col) anchor = from + insert.length + 1
    insert += ' '.repeat(width + 2) + '|'
  }
  if (end >= 0) insert += separator
  return { changes: [{ from, to: from, insert }], selection: caret(anchor) }
}

/**
 * Plan a table operation at caret `pos`, or at cell `at` when given (row 0 =
 * header). Returns null when the caret is not in a table (so keyboard handlers
 * can fall through), or when the operation does not apply there.
 */
export function planTableOp(
  doc: string,
  pos: number,
  op: TableOp,
  at?: { row: number; col: number }
): FormatPlan | null {
  const t = tableAt(doc, pos)
  if (!t) return null
  const m = toModel(t)
  const cols = m.align.length
  let { row, col } = at
    ? { row: Math.max(0, Math.min(m.rows.length - 1, at.row)), col: Math.max(0, Math.min(cols - 1, at.col)) }
    : cellAt(doc, t, pos, cols)
  switch (op) {
    case 'format':
      break
    case 'addRow':
      return insertRow(doc, t, m, row + 1, col)
    case 'insertRowAbove':
      // The header stays first: above it means the first body row.
      return insertRow(doc, t, m, Math.max(1, row), col)
    case 'addRowEnd':
      return insertRow(doc, t, m, m.rows.length, 0)
    case 'addColumn':
      insertColumn(m, col + 1)
      col++
      break
    case 'insertColumnLeft':
      insertColumn(m, col)
      break
    case 'addColumnEnd':
      insertColumn(m, cols)
      col = cols
      break
    case 'deleteRow':
      if (row === 0) return null
      m.rows.splice(row, 1)
      row = Math.min(row, m.rows.length - 1)
      break
    case 'deleteColumn':
      if (cols <= 1) return null
      m.align.splice(col, 1)
      m.widths.splice(col, 1)
      for (const r of m.rows) r.splice(col, 1)
      col = Math.min(col, cols - 2)
      break
    case 'moveRowUp':
      if (row <= 1) return null
      moveItem(m.rows, row, row - 1)
      row--
      break
    case 'moveRowDown':
      if (row === 0 || row >= m.rows.length - 1) return null
      moveItem(m.rows, row, row + 1)
      row++
      break
    case 'moveColumnLeft':
    case 'moveColumnRight': {
      const to = op === 'moveColumnLeft' ? col - 1 : col + 1
      if (to < 0 || to >= cols) return null
      moveColumn(m, col, to)
      col = to
      break
    }
    case 'alignLeft':
    case 'alignCenter':
    case 'alignRight':
    case 'alignNone': {
      const next = op === 'alignLeft' ? 'left' : op === 'alignCenter' ? 'center' : op === 'alignRight' ? 'right' : null
      if (m.align[col] === next) return null
      m.align[col] = next
      break
    }
    case 'toggleFull':
      m.full = !m.full
      break
    case 'resetWidths':
      if (m.widths.every((w) => w === null)) return null
      m.widths = m.widths.map(() => null)
      break
    case 'nextCell':
      if (col < cols - 1) col++
      else if (row < m.rows.length - 1) {
        row++
        col = 0
      } else return insertRow(doc, t, m, row + 1, 0)
      break
    case 'prevCell':
      if (col > 0) col--
      else if (row > 0) {
        row--
        col = cols - 1
      } else return null
      break
    case 'enter': {
      const last = m.rows.length - 1
      if (row === last && row > 0 && m.rows[row].every((c) => c === '')) {
        // Enter on an empty last row leaves the table: drop the row, caret below.
        m.rows.pop()
        const { text } = render(m)
        const insert = doc.startsWith('\n', t.to) ? text : text + '\n'
        return { changes: [{ from: t.blockFrom, to: t.to, insert }], selection: caret(t.blockFrom + text.length + 1) }
      }
      return insertRow(doc, t, m, row + 1, col)
    }
  }
  return rewrite(t, m, row, col)
}

function moveColumn(m: Model, from: number, to: number): void {
  moveItem(m.align, from, to)
  moveItem(m.widths, from, to)
  for (const r of m.rows) moveItem(r, from, to)
}

/**
 * Move body row `from` to index `to` (rows counted with the header as 0; the
 * header itself cannot move). Null when nothing moves.
 */
export function planMoveRow(doc: string, pos: number, from: number, to: number): FormatPlan | null {
  const t = tableAt(doc, pos)
  if (!t) return null
  const m = toModel(t)
  const last = m.rows.length - 1
  if (from < 1 || from > last) return null
  const target = Math.max(1, Math.min(last, to))
  if (target === from) return null
  moveItem(m.rows, from, target)
  return rewrite(t, m, target, 0)
}

/** Move column `from` to index `to`. Null when nothing moves. */
export function planMoveColumn(doc: string, pos: number, from: number, to: number): FormatPlan | null {
  const t = tableAt(doc, pos)
  if (!t) return null
  const m = toModel(t)
  const cols = m.align.length
  if (from < 0 || from >= cols) return null
  const target = Math.max(0, Math.min(cols - 1, to))
  if (target === from) return null
  moveColumn(m, from, target)
  return rewrite(t, m, 0, target)
}

/** Set every column's width in px (null = automatic). Null when nothing changes. */
export function planSetWidths(doc: string, pos: number, widths: (number | null)[]): FormatPlan | null {
  const t = tableAt(doc, pos)
  if (!t) return null
  const m = toModel(t)
  const next = m.widths.map((_, c) => {
    const w = widths[c]
    return w === null || w === undefined || !Number.isFinite(w) ? null : Math.max(MIN_COLUMN_WIDTH, Math.round(w))
  })
  if (next.every((w, c) => w === m.widths[c])) return null
  m.widths = next
  return rewrite(t, m, 0, 0)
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
  const m = toModel(t)
  m.rows[row][col] = value
  const { text: out } = render(m)
  return { changes: [{ from: t.blockFrom, to: t.to, insert: out }], selection: caret(t.blockFrom) }
}
