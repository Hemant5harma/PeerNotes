// Cursor context for the host (mobile keyboard bar, right sidebar).
//
// `computeContext` is pure: it reads the CodeMirror state and the Lezer
// markdown syntax tree to describe the line holding the cursor, so the host
// can pick the right toolbar without regex-parsing the raw note text. It never
// touches the DOM.

import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import type * as Y from 'yjs'

export type ListKind = 'bullet' | 'ordered' | 'task'

export interface EditorContext {
  /** Non-empty main selection. */
  hasSelection: boolean
  /** List kind of the line holding the cursor, or null when not in a list. */
  list: ListKind | null
  /** Nesting depth of that list (0 when not in a list). */
  listDepth: number
  /** ATX heading level of the line holding the cursor (0 when not a heading). */
  heading: 0 | 1 | 2 | 3 | 4 | 5 | 6
  /** Inside a fenced or inline code span. */
  inCode: boolean
  canUndo: boolean
  canRedo: boolean
}

const ATX_HEADING = /^ATXHeading([1-6])$/

function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t'
}

/**
 * Walk `node`'s ancestor chain into `out`, deduped by (name, range). The caret
 * and the line's first visible character are resolved in turn, so a caret in a
 * nested item's leading indentation (a gap between the parent item's text and
 * the nested list) still counts, and a task is found even when the caret sits
 * on its bullet marker.
 */
function collect(node: SyntaxNode | null, out: SyntaxNode[], seen: Set<string>): void {
  for (let cur = node; cur; cur = cur.parent) {
    const key = `${cur.name}:${cur.from}:${cur.to}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cur)
  }
}

export function computeContext(state: EditorState, undo: Y.UndoManager | null): EditorContext {
  const main = state.selection.main
  const pos = main.head
  const tree = syntaxTree(state)
  const line = state.doc.lineAt(pos)

  // First visible character of the line (clamped to the line start for blank /
  // whitespace-only lines).
  let content = line.from
  while (content < line.to && isSpace(state.sliceDoc(content, content + 1))) content++
  if (content >= line.to) content = line.from

  const nodes: SyntaxNode[] = []
  const seen = new Set<string>()
  collect(tree.resolveInner(pos, -1), nodes, seen)
  collect(tree.resolveInner(pos, 1), nodes, seen)
  collect(tree.resolveInner(content, 1), nodes, seen)

  let isTask = false
  let listContainer: 'bullet' | 'ordered' | null = null
  let listDepth = 0
  let heading: EditorContext['heading'] = 0
  let inCode = false

  for (const node of nodes) {
    switch (node.name) {
      case 'BulletList':
      case 'OrderedList':
        listDepth++
        if (listContainer === null) listContainer = node.name === 'OrderedList' ? 'ordered' : 'bullet'
        break
      case 'Task':
        // A task item takes priority over the enclosing bullet list, no matter
        // which resolution chain surfaced it first.
        isTask = true
        break
      case 'FencedCode':
      case 'InlineCode':
        inCode = true
        break
    }
    const h = ATX_HEADING.exec(node.name)
    if (h && heading === 0) heading = Number(h[1]) as EditorContext['heading']
  }

  return {
    hasSelection: !main.empty,
    list: isTask ? 'task' : listContainer,
    listDepth,
    heading,
    inCode,
    canUndo: undo !== null && undo.undoStack.length > 0,
    canRedo: undo !== null && undo.redoStack.length > 0
  }
}
