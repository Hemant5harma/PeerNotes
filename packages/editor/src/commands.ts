// Formatting commands for the mobile toolbar.
// They operate on a CodeMirror view; the Yjs binding (yCollab) turns the
// resulting CM transactions into Y.Text edits, so every command is collaborative
// and undoable like typing.
//
// The commands are built as pure planners — text + selection in,
// changes + selection out — so they can be unit-tested in Node without a DOM.
// `runFormatCommand` is the thin adapter that dispatches a plan in one
// transaction (one Yjs undo step).

import { startCompletion } from '@codemirror/autocomplete'
import { EditorSelection } from '@codemirror/state'
import type { EditorView, KeyBinding } from '@codemirror/view'
import { yUndoManagerKeymap } from 'y-codemirror.next'
import { applyFormat, planFormat, type FormatPlan, type TextChange } from './format.ts'
import { slashInsertion, todayIso, type SlashInsertion } from './slash.ts'
import { applyImageSize, attachmentImageRange } from './live-preview.ts'
import { type ImageSize } from './image-size.ts'
import { planTableOp, type TableOp } from './table-edit.ts'

export const FORMAT_COMMANDS = [
  'bold',
  'italic',
  'heading',
  'list',
  'checklist',
  'link',
  'code',
  'undo',
  'redo',
  'indent',
  'outdent',
  'numbered',
  'strike',
  'highlight',
  'quote',
  'divider',
  'date',
  'table',
  'codeblock',
  'callout',
  'linkNote',
  'insertText',
  'removeImage',
  'scrollToLine',
  'tableAddRow',
  'tableAddColumn',
  'tableDeleteRow',
  'tableDeleteColumn',
  'tableFormat'
] as const
export type FormatCommand = (typeof FORMAT_COMMANDS)[number]

export function isFormatCommand(name: string): name is FormatCommand {
  return (FORMAT_COMMANDS as readonly string[]).includes(name)
}

// ---------------------------------------------------------------------------
// Pure line transforms (exported for tests)
// ---------------------------------------------------------------------------

/** Indent a single line by one level (2 spaces). */
export function indentLine(text: string): string {
  if (text.trim() === '') return text
  return '  ' + text
}

/** The list marker, indentation and body of a line, or null when not a list item. */
function parseListLine(text: string): { indent: string; body: string } | null {
  const task = /^(\s*)[-*+]\s+\[[ xX]\]\s?(.*)$/.exec(text)
  if (task) return { indent: task[1], body: task[2] }
  const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(text)
  if (bullet) return { indent: bullet[1], body: bullet[2] }
  const number = /^(\s*)\d+\.\s+(.*)$/.exec(text)
  if (number) return { indent: number[1], body: number[2] }
  return null
}

/**
 * Outdent a single line by one level (2 spaces). At level 0 the list marker is
 * stripped, turning the item into plain text.
 */
export function outdentLine(text: string): string {
  const leading = /^ */.exec(text)![0]
  if (leading.length >= 2) return text.slice(2)
  const parsed = parseListLine(text)
  if (parsed) return parsed.indent + parsed.body
  return text
}

/** Toggle a single `> ` blockquote prefix. */
export function quoteLine(text: string): string {
  if (/^>\s?/.test(text)) return text.replace(/^>\s?/, '')
  return '> ' + text
}

/**
 * Toggle a numbered list across `lines`: remove the numbering when every
 * non-empty line is already numbered, otherwise renumber consecutive items 1..n.
 */
export function numberedLines(lines: string[]): string[] {
  const nonEmpty = lines.filter((l) => l.trim() !== '')
  const allNumbered = nonEmpty.length > 0 && nonEmpty.every((l) => /^\s*\d+\.\s+/.test(l))
  if (allNumbered) {
    return lines.map((l) => (/^\s*\d+\.\s+/.test(l) ? l.replace(/^(\s*)\d+\.\s+/, '$1') : l))
  }
  let n = 1
  return lines.map((l) => {
    if (l.trim() === '') return l
    const parsed = parseListLine(l)
    const indent = parsed ? parsed.indent : /^\s*/.exec(l)![0]
    const body = parsed ? parsed.body : l.slice(indent.length)
    return `${indent}${n++}. ${body}`
  })
}

// ---------------------------------------------------------------------------
// Pure planners
// ---------------------------------------------------------------------------

/** Bounds of the line holding `pos` (excluding the trailing newline). */
function lineBounds(text: string, pos: number): { from: number; to: number } {
  const start = text.lastIndexOf('\n', pos - 1) + 1
  let end = text.indexOf('\n', pos)
  if (end === -1) end = text.length
  return { from: start, to: end }
}

/** Map an original-doc position through a set of whole-line replacements. */
function mapPos(pos: number, changes: TextChange[]): number {
  let delta = 0
  for (const c of changes) {
    if (pos < c.from) break
    if (pos < c.to) {
      // Inside a replaced line: keep the position at the same offset relative
      // to the line end (prefix changes shift the caret with the word), clamped
      // to the new line.
      const lineDelta = c.insert.length - (c.to - c.from)
      const lineStart = c.from + delta
      const lineEnd = lineStart + c.insert.length
      return Math.min(Math.max(pos + delta + lineDelta, lineStart), lineEnd)
    }
    delta += c.insert.length - (c.to - c.from)
  }
  return pos + delta
}

/** Apply `fn` to every line touched by the selection, as one plan. */
function transformLines(doc: string, sel: { from: number; to: number }, fn: (lines: string[]) => string[]): FormatPlan {
  const first = lineBounds(doc, sel.from)
  const last = lineBounds(doc, sel.to)
  const lines: string[] = []
  const starts: number[] = []
  const ends: number[] = []
  let pos = first.from
  while (pos <= last.from) {
    const b = lineBounds(doc, pos)
    lines.push(doc.slice(b.from, b.to))
    starts.push(b.from)
    ends.push(b.to)
    if (b.to >= doc.length) break
    pos = b.to + 1
  }
  const next = fn(lines)
  const changes: TextChange[] = []
  for (let i = 0; i < lines.length; i++) {
    if (next[i] !== lines[i]) changes.push({ from: starts[i], to: ends[i], insert: next[i] })
  }
  return {
    changes,
    selection: {
      anchor: Math.max(0, mapPos(sel.from, changes)),
      head: Math.max(0, mapPos(sel.to, changes))
    }
  }
}

/** Replace the selection with `text`, caret at the end. */
function inlineInsert(sel: { from: number; to: number }, text: string): FormatPlan {
  return {
    changes: [{ from: sel.from, to: sel.to, insert: text }],
    selection: { anchor: sel.from + text.length, head: sel.from + text.length }
  }
}

/** Insert a block on its own line, reusing the `/` menu templates. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Map a doc position through a series of deletions/insertions in order. */
function mapPosThrough(pos: number, changes: TextChange[]): number {
  let delta = 0
  for (const c of changes) {
    if (pos <= c.from) return pos + delta
    if (pos >= c.to) {
      delta += c.insert.length - (c.to - c.from)
    } else {
      return Math.min(c.from + delta, c.from + delta + c.insert.length)
    }
  }
  return pos + delta
}

function blockInsert(
  doc: string,
  sel: { from: number; to: number },
  make: (atLineStart: boolean, prevBlank: boolean) => SlashInsertion | null
): FormatPlan | null {
  const line = lineBounds(doc, sel.from)
  const atLineStart = doc.slice(line.from, sel.from).trim() === ''
  const prev = line.from === 0 ? null : lineBounds(doc, line.from - 1)
  const prevBlank = prev === null || doc.slice(prev.from, prev.to).trim() === ''
  const ins = make(atLineStart, prevBlank)
  if (!ins) return null
  return {
    changes: [{ from: sel.from, to: sel.to, insert: ins.text }],
    selection: { anchor: sel.from + ins.cursor, head: sel.from + ins.cursor }
  }
}

/**
 * Pure plan for a command on `doc` with main selection `sel`. Returns null for
 * commands with no text plan (undo/redo/blur and the still-view-based ones).
 */
export function planCommand(
  doc: string,
  sel: { from: number; to: number },
  name: FormatCommand,
  arg?: string
): FormatPlan | null {
  switch (name) {
    case 'indent':
      return transformLines(doc, sel, (lines) => lines.map(indentLine))
    case 'outdent':
      return transformLines(doc, sel, (lines) => lines.map(outdentLine))
    case 'numbered':
      return transformLines(doc, sel, numberedLines)
    case 'quote':
      return transformLines(doc, sel, (lines) => lines.map(quoteLine))
    case 'strike':
      return planFormat(doc, sel, 'strike')
    case 'highlight':
      return planFormat(doc, sel, 'highlight')
    case 'divider':
      return blockInsert(doc, sel, (atLineStart, prevBlank) => slashInsertion('divider', { atLineStart, prevBlank }))
    case 'table':
      return blockInsert(doc, sel, (atLineStart, prevBlank) => slashInsertion('table', { atLineStart, prevBlank }))
    case 'codeblock':
      return blockInsert(doc, sel, (atLineStart, prevBlank) => slashInsertion('code', { atLineStart, prevBlank }))
    case 'callout':
      return blockInsert(doc, sel, (atLineStart) => {
        const lead = atLineStart ? '' : '\n'
        const text = lead + '> [!note] '
        return { text, cursor: text.length }
      })
    case 'tableAddRow':
      return planTableOp(doc, sel.from, 'addRow')
    case 'tableAddColumn':
      return planTableOp(doc, sel.from, 'addColumn')
    case 'tableDeleteRow':
      return planTableOp(doc, sel.from, 'deleteRow')
    case 'tableDeleteColumn':
      return planTableOp(doc, sel.from, 'deleteColumn')
    case 'tableFormat':
      return planTableOp(doc, sel.from, 'format')
    case 'date':
      return inlineInsert(sel, todayIso())
    case 'linkNote':
      return inlineInsert(sel, '[[')
    case 'insertText':
      return inlineInsert(sel, arg ?? '')
    case 'removeImage': {
      const hash = arg
      if (!hash) return null
      const re = new RegExp(String.raw`!\[[^\]]*\]\(attachment:${escapeRegExp(hash)}\)`, 'g')
      const changes: TextChange[] = []
      let match: RegExpExecArray | null
      while ((match = re.exec(doc)) !== null) {
        changes.push({ from: match.index, to: match.index + match[0].length, insert: '' })
      }
      if (changes.length === 0) return null
      return {
        changes,
        selection: {
          anchor: mapPosThrough(sel.from, changes),
          head: mapPosThrough(sel.to, changes)
        }
      }
    }
    default:
      return null
  }
}

// ---------------------------------------------------------------------------
// View commands (original mobile toolbar set)
// ---------------------------------------------------------------------------

/** Toggle an inline marker (`**`, `*`, `` ` ``) around the selection. */
function toggleWrap(view: EditorView, mark: string): void {
  const { state } = view
  const len = mark.length
  view.dispatch(
    state.changeByRange((range) => {
      const before = state.sliceDoc(Math.max(0, range.from - len), range.from)
      const after = state.sliceDoc(range.to, Math.min(state.doc.length, range.to + len))
      if (before === mark && after === mark) {
        // Already wrapped: unwrap.
        return {
          changes: [
            { from: range.from - len, to: range.from },
            { from: range.to, to: range.to + len }
          ],
          range: EditorSelection.range(range.from - len, range.to - len)
        }
      }
      return {
        changes: [
          { from: range.from, insert: mark },
          { from: range.to, insert: mark }
        ],
        // Selection (or caret) ends up inside the new markers.
        range: EditorSelection.range(range.from + len, range.to + len)
      }
    })
  )
}

/** Apply `fn` to every line touched by the selection (as one transaction). */
function mapLines(view: EditorView, fn: (text: string) => string): void {
  const { state } = view
  const changes: { from: number; to: number; insert: string }[] = []
  const seen = new Set<number>()
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number
    const last = state.doc.lineAt(range.to).number
    for (let n = first; n <= last; n++) {
      if (seen.has(n)) continue
      seen.add(n)
      const line = state.doc.line(n)
      const next = fn(line.text)
      if (next !== line.text) changes.push({ from: line.from, to: line.to, insert: next })
    }
  }
  if (changes.length) view.dispatch({ changes })
}

function cycleHeading(view: EditorView, arg?: string): void {
  const levelArg = arg === '1' ? 1 : arg === '2' ? 2 : arg === '3' ? 3 : null
  if (levelArg !== null) {
    const prefix = '#'.repeat(levelArg) + ' '
    mapLines(view, (text) => {
      const m = /^(#{1,6})\s+/.exec(text)
      if (m && m[1].length === levelArg) return text
      if (m) return prefix + text.slice(m[0].length)
      return prefix + text
    })
    return
  }
  mapLines(view, (text) => {
    const m = /^(#{1,6})\s+/.exec(text)
    if (!m) return '# ' + text
    // H1 -> H2 -> H3 -> plain text.
    if (m[1].length >= 3) return text.slice(m[0].length)
    return '#' + text
  })
}

function toggleList(view: EditorView): void {
  mapLines(view, (text) => {
    if (/^\s*[-*+]\s+\[[ xX]\]\s/.test(text)) return text.replace(/^(\s*)[-*+]\s+\[[ xX]\]\s/, '$1- ')
    if (/^\s*[-*+]\s/.test(text)) return text.replace(/^(\s*)[-*+]\s/, '$1')
    return '- ' + text
  })
}

function toggleChecklist(view: EditorView): void {
  mapLines(view, (text) => {
    if (/^\s*[-*+]\s+\[[ xX]\]\s/.test(text)) return text.replace(/^(\s*)[-*+]\s+\[[ xX]\]\s/, '$1')
    if (/^\s*[-*+]\s/.test(text)) return text.replace(/^(\s*)[-*+]\s/, '$1- [ ] ')
    return '- [ ] ' + text
  })
}

function insertLink(view: EditorView): void {
  const { state } = view
  const r = state.selection.main
  const label = state.sliceDoc(r.from, r.to)
  const insert = `[${label}](url)`
  const urlFrom = r.from + label.length + 3
  view.dispatch({
    changes: { from: r.from, to: r.to, insert },
    selection: { anchor: urlFrom, head: urlFrom + 3 }
  })
}

function toggleCode(view: EditorView): void {
  const { state } = view
  const r = state.selection.main
  const multiline = state.doc.lineAt(r.from).number !== state.doc.lineAt(r.to).number
  if (!multiline) {
    toggleWrap(view, '`')
    return
  }
  const first = state.doc.lineAt(r.from)
  const last = state.doc.lineAt(r.to)
  view.dispatch({
    changes: [
      { from: first.from, insert: '```\n' },
      { from: last.to, insert: '\n```' }
    ]
  })
}

/** Dispatch a plan (skipping no-op changes) as a single undoable transaction. */
function dispatchPlan(view: EditorView, plan: FormatPlan | null): void {
  if (!plan) return
  const changes = plan.changes.filter((c) => c.from !== c.to || c.insert.length > 0)
  if (changes.length === 0) return
  view.dispatch({ changes, selection: plan.selection, scrollIntoView: true })
}

export function runFormatCommand(view: EditorView, name: FormatCommand, arg?: string, pos?: number): void {
  if (name === 'removeImage' && pos !== undefined) {
    const range = attachmentImageRange(view.state, pos, arg)
    if (range) view.dispatch({ changes: { ...range, insert: '' }, scrollIntoView: true })
    return
  }
  switch (name) {
    case 'bold':
      toggleWrap(view, '**')
      break
    case 'italic':
      toggleWrap(view, '*')
      break
    case 'heading':
      cycleHeading(view, arg)
      break
    case 'scrollToLine': {
      const line = Math.max(1, parseInt(arg ?? '1', 10) || 1)
      const doc = view.state.doc
      const pos = doc.line(Math.min(line, doc.lines)).from
      view.dispatch({ selection: { anchor: pos, head: pos }, scrollIntoView: true })
      break
    }
    case 'list':
      toggleList(view)
      break
    case 'checklist':
      toggleChecklist(view)
      break
    case 'link':
      insertLink(view)
      break
    case 'code':
      toggleCode(view)
      break
    case 'undo':
      yUndoManagerKeymap[0].run?.(view)
      break
    case 'redo':
      yUndoManagerKeymap[1].run?.(view)
      break
    case 'strike':
      applyFormat(view, 'strike')
      break
    case 'highlight':
      applyFormat(view, 'highlight')
      break
    case 'linkNote': {
      const main = view.state.selection.main
      dispatchPlan(view, planCommand(view.state.doc.toString(), { from: main.from, to: main.to }, name))
      startCompletion(view)
      break
    }
    default: {
      const main = view.state.selection.main
      dispatchPlan(view, planCommand(view.state.doc.toString(), { from: main.from, to: main.to }, name, arg))
    }
  }
}

/** Run a table operation at the caret as one transaction; false when the caret is not in a table. */
export function runTableOp(view: EditorView, op: TableOp, pos = view.state.selection.main.head): boolean {
  const plan = planTableOp(view.state.doc.toString(), pos, op)
  if (!plan) return false
  view.dispatch({ changes: plan.changes, selection: plan.selection, scrollIntoView: true, userEvent: 'input.table' })
  return true
}

/** Tab / Shift-Tab move between cells, Enter adds a row (an empty last row leaves the table). */
export const tableKeymap: readonly KeyBinding[] = [
  { key: 'Tab', run: (v) => v.state.selection.main.empty && runTableOp(v, 'nextCell') },
  { key: 'Shift-Tab', run: (v) => v.state.selection.main.empty && runTableOp(v, 'prevCell') },
  { key: 'Enter', run: (v) => v.state.selection.main.empty && runTableOp(v, 'enter') },
  { key: 'Mod-Alt-ArrowDown', run: (v) => runTableOp(v, 'addRow') },
  { key: 'Mod-Alt-ArrowRight', run: (v) => runTableOp(v, 'addColumn') }
]

/** Rewrite the image alt suffix at `pos` as one undoable transaction. */
export function setImageSize(view: EditorView, pos: number, size: ImageSize | null): void {
  const tr = applyImageSize(view.state, pos, size)
  if (tr) view.dispatch(tr)
}

/** Show the touch resize handles on the image at `pos`. No-op on desktop. */
export function beginImageResize(view: EditorView, pos: number): void {
  const dom = view.domAtPos(pos)
  const el = dom.node instanceof Element ? (dom.node as Element) : dom.node.parentElement
  const wrap = el?.closest<HTMLElement>('.peernotes-img-wrap')
  if (wrap) wrap.classList.add('resizing')
}
