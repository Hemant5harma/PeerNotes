// Cursor context for the host (mobile keyboard bar, right sidebar).
//
// `computeContext` is pure: it reads the CodeMirror state and the Lezer
// markdown syntax tree to describe the line holding the cursor, so the host
// can pick the right toolbar without regex-parsing the raw note text. It never
// touches the DOM.

import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import type { BlockFormat, EditorContext, FormatState, InlineFormat, ListKind } from '@peernotes/shared/format-toolbar'
import type * as Y from 'yjs'

export type { EditorContext, ListKind }
export type ReportedContext = EditorContext & { bodyFocused: boolean }

const HEADING_LEVELS: Record<string, EditorContext['heading']> = {
  ATXHeading1: 1,
  ATXHeading2: 2,
  ATXHeading3: 3,
  ATXHeading4: 4,
  ATXHeading5: 5,
  ATXHeading6: 6,
  SetextHeading1: 1,
  SetextHeading2: 2
}

function inlineFormat(node: SyntaxNode): InlineFormat | undefined {
  switch (node.name) {
    case 'StrongEmphasis':
      return 'bold'
    case 'Emphasis':
      return 'italic'
    case 'Strikethrough':
      return 'strike'
    case 'Highlight':
      return 'highlight'
    case 'InlineCode':
      return 'code'
    case 'Link':
    case 'Autolink':
      return 'link'
    case 'URL':
      return node.parent?.name === 'LinkReference' ? undefined : 'link'
  }
}

function blockFormat(node: SyntaxNode): BlockFormat | undefined {
  const level = HEADING_LEVELS[node.name]
  if (level) return `heading${level}`
  switch (node.name) {
    case 'BulletList':
      return 'bullet'
    case 'OrderedList':
      return 'numbered'
    case 'ListItem':
      return node.getChild('Task') ? 'checklist' : undefined
    case 'Blockquote':
      return 'quote'
    case 'FencedCode':
    case 'CodeBlock':
      return 'codeblock'
  }
}

function selectionFormatting(tree: Tree, state: EditorState, from: number, to: number): FormatState {
  const formatting: FormatState = {}
  const inline = new Map<InlineFormat, { end: number; covered: number }>()
  const blocks: BlockFormat[] = ['paragraph']
  const blockCoverage = new Map<BlockFormat, number>()
  let blockEnd = from
  const coverBlock = (end: number) => {
    const next = Math.min(end, to)
    if (next <= blockEnd) return
    const block = blocks[blocks.length - 1]
    blockCoverage.set(block, (blockCoverage.get(block) ?? 0) + next - blockEnd)
    blockEnd = next
  }

  // Count each source position once per mark and give nested blocks precedence.
  tree.iterate({
    from,
    to,
    enter(ref) {
      if (ref.to <= from || ref.from >= to) return false
      const node = ref.node
      const mark = inlineFormat(node)
      if (mark) {
        const coverage = inline.get(mark) ?? { end: from, covered: 0 }
        const end = Math.min(to, node.to)
        coverage.covered += Math.max(0, end - Math.max(coverage.end, node.from))
        coverage.end = Math.max(coverage.end, end)
        inline.set(mark, coverage)
      }
      const block = blockFormat(node)
      if (block) {
        // Lezer starts indented code after its opening indentation.
        coverBlock(node.name === 'CodeBlock' ? state.doc.lineAt(node.from).from : node.from)
        blocks.push(block)
      }
    },
    leave(ref) {
      if (blockFormat(ref.node)) {
        coverBlock(ref.to)
        blocks.pop()
      }
    }
  })
  coverBlock(to)
  for (const [mark, coverage] of inline) formatting[mark] = coverage.covered === to - from ? true : 'mixed'
  for (const [block, covered] of blockCoverage) formatting[block] = covered === to - from ? true : 'mixed'
  return formatting
}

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
  while (content < line.to && isSpace(line.text[content - line.from])) content++
  if (content >= line.to) content = line.from

  const nodes: SyntaxNode[] = []
  const seen = new Set<string>()
  if (pos < content) collect(tree.resolve(content, 1), nodes, seen)
  collect(tree.resolve(pos, 1), nodes, seen)
  collect(tree.resolve(pos, -1), nodes, seen)
  if (pos >= content) collect(tree.resolve(content, 1), nodes, seen)

  let isTask = false
  let listContainer: 'bullet' | 'ordered' | null = null
  let listDepth = 0
  let heading: EditorContext['heading'] = 0
  const caretFormatting: FormatState = {}
  let caretBlock: BlockFormat | undefined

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
    }
    if (heading === 0) heading = HEADING_LEVELS[node.name] ?? 0
    caretBlock ??= blockFormat(node)
    if (node.from < pos && pos < node.to) {
      const mark = inlineFormat(node)
      if (mark) caretFormatting[mark] = true
    }
  }
  caretFormatting[caretBlock ?? 'paragraph'] = true

  return {
    hasSelection: !main.empty,
    list: isTask ? 'task' : listContainer,
    listDepth,
    heading,
    inCode: caretFormatting.code === true || caretBlock === 'codeblock',
    formatting: main.empty ? caretFormatting : selectionFormatting(tree, state, main.from, main.to),
    canUndo: undo !== null && undo.undoStack.length > 0,
    canRedo: undo !== null && undo.redoStack.length > 0
  }
}
