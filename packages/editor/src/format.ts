// Desktop formatting helpers (Ctrl+B, Ctrl+L, heading levels, ...).
//
// `planFormat` is a pure function (text + selection in, changes + new
// selection out) so it can be unit-tested in Node without CodeMirror or a DOM.
// `applyFormat` is the thin adapter that dispatches a plan to an EditorView;
// the Yjs binding turns the resulting transaction into Y.Text edits, so every
// format is collaborative and undoable like typing.
//
// The mobile toolbar has its own set in commands.ts; this module is for the
// desktop shortcuts and palette commands.

import type { EditorView } from '@codemirror/view'

export const FORMAT_KINDS = ['bold', 'italic', 'strike', 'highlight', 'code', 'task', 'h1', 'h2', 'h3'] as const
export type FormatKind = (typeof FORMAT_KINDS)[number]

export interface TextChange {
  from: number
  to: number
  insert: string
}

export interface FormatPlan {
  changes: TextChange[]
  /** Selection after the changes are applied (positions in the NEW document). */
  selection: { anchor: number; head: number }
}

export interface Range {
  from: number
  to: number
}

const WORD_CHAR = /[\p{L}\p{M}\p{N}_]/u

function runLength(text: string, pos: number, dir: 1 | -1, ch: string): number {
  let n = 0
  let i = dir === 1 ? pos : pos - 1
  while (i >= 0 && i < text.length && text[i] === ch) {
    n++
    i += dir
  }
  return n
}

/** Asterisks at both edges of the text between `from` and `to` (the smaller count). */
function insideStarRun(text: string, from: number, to: number): number {
  let a = 0
  while (from + a < to && text[from + a] === '*') a++
  let b = 0
  while (to - 1 - b >= from + a && text[to - 1 - b] === '*') b++
  return Math.min(a, b)
}

function unwrapPlan(from: number, to: number, len: number, inside: boolean): FormatPlan {
  if (inside) {
    return {
      changes: [
        { from, to: from + len, insert: '' },
        { from: to - len, to, insert: '' }
      ],
      selection: { anchor: from, head: to - len * 2 }
    }
  }
  return {
    changes: [
      { from: from - len, to: from, insert: '' },
      { from: to, to: to + len, insert: '' }
    ],
    selection: { anchor: from - len, head: to - len }
  }
}

function wrapPlan(text: string, sel: Range, mark: string): FormatPlan {
  let { from, to } = sel
  const len = mark.length
  const isStar = mark === '*' || mark === '**'

  // Selection includes its own markers: `**bold**` selected -> unwrap. For
  // asterisks the run length decides (`**x**` is bold, `*x*` italic,
  // `***x***` both) so bold is never mistaken for italic and vice versa.
  const inside = isStar
    ? mark === '*'
      ? insideStarRun(text, from, to) % 2 === 1
      : insideStarRun(text, from, to) >= 2
    : to - from >= len * 2 && text.startsWith(mark, from) && text.startsWith(mark, to - len)
  if (inside && to - from >= len * 2) return unwrapPlan(from, to, len, true)

  // Empty selection inside / touching a word: act on the word.
  if (from === to) {
    let a = from
    let b = to
    while (a > 0 && WORD_CHAR.test(text[a - 1])) a--
    while (b < text.length && WORD_CHAR.test(text[b])) b++
    if (a !== b) {
      from = a
      to = b
    }
  }

  // Already wrapped by exactly this mark just outside the selection -> unwrap.
  let wrapped: boolean
  if (mark === '*') {
    wrapped = Math.min(runLength(text, from, -1, '*'), runLength(text, to, 1, '*')) % 2 === 1
  } else if (mark === '**') {
    wrapped = Math.min(runLength(text, from, -1, '*'), runLength(text, to, 1, '*')) >= 2
  } else {
    wrapped = text.slice(from - len, from) === mark && text.slice(to, to + len) === mark
  }
  if (wrapped && from - len >= 0 && to + len <= text.length) return unwrapPlan(from, to, len, false)

  // Wrap (an empty selection becomes `****` with the caret in the middle).
  return {
    changes: [
      { from, to: from, insert: mark },
      { from: to, to, insert: mark }
    ],
    selection: { anchor: from + len, head: to + len }
  }
}

function inlineCodePlan(text: string, sel: Range): FormatPlan {
  if (sel.from === sel.to) return wrapPlan(text, sel, '`')
  const { from, to } = sel
  const selected = text.slice(from, to)
  const span = /^(`+)([^`].*?[^`]|[^`])\1$/.exec(selected)
  if (span && !span[2].match(/`+/g)?.some((run) => run.length === span[1].length)) {
    const padded = /^ .* $/.test(span[2]) && /\S/.test(span[2])
    return unwrapPlan(from, to, span[1].length + Number(padded), true)
  }

  const longest = (selected.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0)
  const padded = /[^ ]/.test(selected) && (longest > 0 || /^ .* $/.test(selected))
  const padding = Number(padded && text[from - 1] === ' ' && text[to] === ' ')
  const left = runLength(text, from - padding, -1, '`')
  const right = runLength(text, to + padding, 1, '`')
  if (left > longest && left === right) return unwrapPlan(from, to, left + padding, false)

  // CommonMark strips one space at each end of a padded code span.
  const fence = '`'.repeat(longest + 1)
  const opening = fence + (padded ? ' ' : '')
  const closing = (padded ? ' ' : '') + fence
  return {
    changes: [
      { from, to: from, insert: opening },
      { from: to, to, insert: closing }
    ],
    selection: { anchor: from + opening.length, head: to + opening.length }
  }
}

/** Fenced block for a multi-line selection; inline code otherwise. */
function codePlan(text: string, sel: Range): FormatPlan {
  const first = lineBounds(text, sel.from)
  const last = lineBounds(text, sel.to)
  if (first.from === last.from) return inlineCodePlan(text, sel)
  const fenceOpen = text.slice(first.from, first.to) === '```'
  const fenceClose = text.slice(last.from, last.to) === '```'
  if (fenceOpen && fenceClose && last.from > first.from) {
    // Selection is a whole fenced block: remove both fences.
    const contentLen = Math.max(0, last.from - 1 - (first.to + 1))
    return {
      changes: [
        { from: first.from, to: first.to + 1, insert: '' },
        { from: last.from - 1, to: last.to, insert: '' }
      ],
      selection: { anchor: first.from, head: first.from + contentLen }
    }
  }
  // Selection sits just inside a fenced block (as left by wrapping): remove the fences.
  const before = first.from > 0 ? lineBounds(text, first.from - 1) : null
  const after = last.to < text.length ? lineBounds(text, last.to + 1) : null
  if (before && after && text.slice(before.from, before.to) === '```' && text.slice(after.from, after.to) === '```') {
    const shift = first.from - before.from
    return {
      changes: [
        { from: before.from, to: first.from, insert: '' },
        { from: last.to, to: after.to, insert: '' }
      ],
      selection: { anchor: sel.from - shift, head: sel.to - shift }
    }
  }
  return {
    changes: [
      { from: first.from, to: first.from, insert: '```\n' },
      { from: last.to, to: last.to, insert: '\n```' }
    ],
    selection: { anchor: first.from + 4, head: last.to + 4 }
  }
}

export function lineBounds(text: string, pos: number): Range {
  const start = pos === 0 ? 0 : text.lastIndexOf('\n', pos - 1) + 1
  let end = text.indexOf('\n', pos)
  if (end === -1) end = text.length
  return { from: start, to: end }
}

/** New text for one line when its heading level is toggled to `level`. */
export function headingLine(line: string, level: 1 | 2 | 3): string {
  const m = /^(#{1,6})\s+/.exec(line)
  if (m && m[1].length === level) return line.slice(m[0].length)
  const body = m ? line.slice(m[0].length) : line
  return '#'.repeat(level) + ' ' + body
}

/** Cycle one line: plain/bullet -> `- [ ]` -> `- [x]` -> plain. */
export function taskLine(line: string): string {
  const task = /^(\s*)[-*+]\s+\[([ xX])\]\s?/.exec(line)
  if (task) {
    if (task[2] === ' ') return line.replace(/^(\s*)([-*+])\s+\[ \]/, '$1$2 [x]')
    return task[1] + line.slice(task[0].length)
  }
  const bullet = /^(\s*)[-*+]\s+/.exec(line)
  if (bullet) return bullet[1] + '- [ ] ' + line.slice(bullet[0].length)
  const indent = /^\s*/.exec(line)![0]
  return indent + '- [ ] ' + line.slice(indent.length)
}

function linesPlan(text: string, sel: Range, fn: (line: string) => string): FormatPlan {
  const first = lineBounds(text, sel.from)
  const last = lineBounds(text, sel.to)
  const changes: TextChange[] = []
  // Over several lines, blank lines between paragraphs stay blank.
  const multiline = first.from !== last.from
  let pos = first.from
  while (pos <= last.from) {
    const b = lineBounds(text, pos)
    const line = text.slice(b.from, b.to)
    const next = multiline && line.trim() === '' ? line : fn(line)
    if (next !== line) changes.push({ from: b.from, to: b.to, insert: next })
    if (b.to >= text.length) break
    pos = b.to + 1
  }
  // Keep the caret on the same logical spot: shift by the first line's delta.
  let delta = 0
  for (const c of changes) {
    if (c.from <= sel.from) delta += c.insert.length - (c.to - c.from)
  }
  let headDelta = 0
  for (const c of changes) headDelta += c.insert.length - (c.to - c.from)
  return {
    changes,
    selection: { anchor: Math.max(0, sel.from + delta), head: Math.max(0, sel.to + headDelta) }
  }
}

/** Compute the edit for `kind` on `doc` with selection `sel`. Pure. */
export function planFormat(doc: string, sel: Range, kind: FormatKind): FormatPlan {
  switch (kind) {
    case 'bold':
      return wrapPlan(doc, sel, '**')
    case 'italic':
      return wrapPlan(doc, sel, '*')
    case 'strike':
      return wrapPlan(doc, sel, '~~')
    case 'highlight':
      return wrapPlan(doc, sel, '==')
    case 'code':
      return codePlan(doc, sel)
    case 'task':
      return linesPlan(doc, sel, taskLine)
    case 'h1':
      return linesPlan(doc, sel, (l) => headingLine(l, 1))
    case 'h2':
      return linesPlan(doc, sel, (l) => headingLine(l, 2))
    case 'h3':
      return linesPlan(doc, sel, (l) => headingLine(l, 3))
  }
}

/** Apply `planFormat` to the view's main selection as one transaction. */
export function applyFormat(view: EditorView, kind: FormatKind): void {
  const { state } = view
  if (state.readOnly) return
  const main = state.selection.main
  const plan = planFormat(state.doc.toString(), { from: main.from, to: main.to }, kind)
  if (plan.changes.length === 0) return
  view.dispatch({ changes: plan.changes, selection: plan.selection, scrollIntoView: true })
}
