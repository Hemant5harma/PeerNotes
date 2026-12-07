// Automatic writing behaviour: small Markdown corrections that fire
// as you type, plus paste-a-URL-over-a-selection.
//
// Input rules replace what was just typed in ONE dispatch, so each correction
// is a single undo step (undo restores the typed characters). They fire only at
// the very start of a line (the whole resulting line is exactly the pattern)
// and never inside fenced or inline code:
//   - `[] ` / `[ ] `  ->  `- [ ] `
//   - `* `            ->  `- `
//   - `1) `           ->  `1. `
//
// The paste rule turns a non-empty selection into `[selection](url)` when the
// clipboard is a single http(s) URL; anything else falls through to the normal
// paste. editor.ts disables `@codemirror/lang-markdown`'s built-in
// `pasteURLAsLink` (its regex is looser and also rewrites `www.` / `mailto:`),
// so this stricter rule is the only one that runs.
//
// `autoformatLine` / `autoformatChange` / `autoformatPasteChange` are pure, so
// Node tests cover every rule, the code exclusion and undo without a DOM.

import { syntaxTree } from '@codemirror/language'
import type { EditorState, Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'

/** The replacement for a whole line, or null when it is not an autoformat rule. */
export function autoformatLine(line: string): string | null {
  if (line === '[] ' || line === '[ ] ') return '- [ ] '
  if (line === '* ') return '- '
  if (line === '1) ') return '1. '
  return null
}

/** True when `pos` sits inside a fenced, indented or inline code span. */
function insideCode(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state)
  // Resolve both sides so a caret on the boundary of a code span still counts
  // (the same approach computeContext uses).
  for (const side of [-1, 1] as const) {
    for (let node: SyntaxNode | null = tree.resolveInner(pos, side); node; node = node.parent) {
      const name = node.name
      if (name === 'FencedCode' || name === 'InlineCode' || name === 'CodeText' || name === 'CodeBlock') return true
    }
  }
  return false
}

/** A single replacement, applied as one undo step. */
export interface AutoformatChange {
  from: number
  to: number
  insert: string
}

/**
 * The correction for `text` typed at `[from, to)`, or null when no rule
 * applies. Pure: no dispatch, no DOM. Fires only for a collapsed cursor and
 * only when the whole line after the insertion is exactly one of the rules
 * (so it never fires with content before or after the typed pattern).
 */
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

/**
 * The changes that wrap a non-empty selection `[from, to)` in `[text](url)`,
 * or null when the selection is empty or the clipboard is not a single http(s)
 * URL. Pure.
 */
export function autoformatPasteChange(from: number, to: number, text: string): AutoformatChange[] | null {
  if (from === to) return null
  const url = text.trim()
  if (!/^https?:\/\/\S+$/.test(url)) return null
  return [
    { from, to: from, insert: '[' },
    { from: to, to, insert: `](${url})` }
  ]
}

/**
 * The automatic-writing extension: input rules plus paste-a-URL-over-a-
 * selection. Works in both live and source mode (it never touches reading).
 */
export function autoformat(): Extension[] {
  return [
    EditorView.inputHandler.of((view, from, to, text) => {
      // Don't fight an active IME composition (Android keyboards rewrite the
      // composing text node; transforming it mid-composition corrupts it).
      if (view.composing) return false
      const change = autoformatChange(view.state, from, to, text)
      if (change === null) return false
      view.dispatch({
        changes: change,
        selection: { anchor: change.from + change.insert.length },
        userEvent: 'input.type',
        scrollIntoView: true
      })
      return true
    }),
    EditorView.domEventHandlers({
      paste(event, view) {
        const main = view.state.selection.main
        const text = event.clipboardData?.getData('text/plain') ?? ''
        const changes = autoformatPasteChange(main.from, main.to, text)
        if (changes === null) return false
        view.dispatch({ changes, userEvent: 'input.paste', scrollIntoView: true })
        return true
      }
    })
  ]
}
