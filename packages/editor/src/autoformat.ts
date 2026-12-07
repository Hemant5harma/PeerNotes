// Automatic Markdown corrections that fire when typing a whole-line trigger outside code.

import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { Prec, StateField, type EditorState, type Extension } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import type { UndoManager } from 'yjs'

/** The replacement for a whole line, or null when it is not an autoformat rule. */
export function autoformatLine(line: string): string | null {
  const task = /^(?:- )?\[([ xX]?)\] $/.exec(line)
  if (task) {
    const marker = task[1].toLowerCase() || ' '
    const replacement = `- [${marker}] `
    return replacement === line ? null : replacement
  }
  if (line === '* ') return '- '
  if (line === '1) ') return '1. '
  return null
}

/** True when `pos` sits inside a fenced, indented or inline code span. */
export function insideCode(state: EditorState, pos: number, includeInline = true): boolean {
  const tree = includeInline
    ? syntaxTree(state)
    : (ensureSyntaxTree(state, state.doc.lineAt(pos).to) ?? syntaxTree(state))
  // Resolve both sides so a caret on the boundary of a code span still counts
  // (the same approach computeContext uses).
  for (const side of [-1, 1] as const) {
    for (let node: SyntaxNode | null = tree.resolveInner(pos, side); node; node = node.parent) {
      const name = node.name
      if (
        name === 'FencedCode' ||
        (includeInline && name === 'InlineCode') ||
        name === 'CodeText' ||
        name === 'CodeBlock'
      )
        return true
    }
  }
  return false
}

export interface AutoformatChange {
  from: number
  to: number
  insert: string
}

/** Plan a correction only when typing at a caret makes the whole line a trigger. */
export function autoformatChange(state: EditorState, from: number, to: number, text: string): AutoformatChange | null {
  if (from !== to || text === '') return null
  if (insideCode(state, from)) return null
  const line = state.doc.lineAt(from)
  const content = line.text.endsWith('\r') ? line.text.slice(0, -1) : line.text
  const offset = from - line.from
  const combined = content.slice(0, offset) + text + content.slice(offset)
  const replacement = autoformatLine(combined)
  if (replacement === null) return null
  return { from: line.from, to: line.from + content.length, insert: replacement }
}

const recentAutoformat = StateField.define<boolean>({
  create: () => false,
  update(recent, tr) {
    if (tr.isUserEvent('input.autoformat')) return true
    if (tr.docChanged || (tr.selection && !tr.selection.eq(tr.startState.selection))) return false
    return recent
  }
})

export function autoformat(undo: UndoManager): Extension[] {
  return [
    recentAutoformat,
    Prec.highest(
      keymap.of([
        {
          key: 'Backspace',
          run: ({ state }) => !state.readOnly && state.field(recentAutoformat) && undo.undo() !== null
        }
      ])
    ),
    EditorView.inputHandler.of((view, from, to, text, defaultInsert) => {
      // Android IMEs can replace composing text, and CodeMirror distributes ordinary input to all cursors.
      if (view.composing || view.state.readOnly || view.state.selection.ranges.length !== 1) return false
      const change = autoformatChange(view.state, from, to, text)
      if (change === null) return false

      const typed = defaultInsert()
      const start = typed.changes.mapPos(change.from, -1)
      // A cursor can sit after the CR in a CRLF line. Keep that CR at the end of the corrected line.
      const afterCR = from > change.to
      const end = typed.changes.mapPos(Math.max(from, change.to), 1)
      const literal = typed.newDoc.sliceString(start, end)
      const trigger = afterCR ? literal.replace('\r', '') : literal
      if (autoformatLine(trigger) !== change.insert) return false
      view.dispatch(typed)

      // Keep the literal keystroke in history and isolate the correction from subsequent typing.
      undo.stopCapturing()
      view.dispatch({
        changes: { from: start, to: end, insert: change.insert + (afterCR ? '\r' : '') },
        selection: { anchor: start + change.insert.length },
        userEvent: 'input.autoformat',
        scrollIntoView: true
      })
      undo.stopCapturing()
      return true
    })
  ]
}
