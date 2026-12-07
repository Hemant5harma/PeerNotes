import { TreeFragment, type SyntaxNode, type Tree } from '@lezer/common'
import { GFM, parser, type InlineContext, type MarkdownConfig, type MarkdownParser } from '@lezer/markdown'
import { findFrontMatter, FRONT_MATTER_RE } from '../../core/lib/front-matter.mjs'
import { frontMatterExtension } from './front-matter-parser.ts'
import {
  addPreviewReference,
  FOOTNOTE_DEFINITION_RE,
  decodeMarkdownText,
  previewInlineEnd,
  previewBareLinkEnd,
  previewLink,
  previewTaskMarker,
  type LiveFootnote,
  type PreviewReferences
} from './markdown.ts'
import { calloutHeader, parseTableMeta } from './live-preview-blocks.ts'

export { FRONT_MATTER_RE }

export const livePreviewClasses = {
  heading1: 'peernotes-h1',
  heading2: 'peernotes-h2',
  heading3: 'peernotes-h3',
  heading4: 'peernotes-h4',
  heading5: 'peernotes-h5',
  heading6: 'peernotes-h6',
  strong: 'peernotes-strong',
  em: 'peernotes-em',
  code: 'peernotes-code',
  wikilink: 'peernotes-wikilink',
  embed: 'peernotes-embed',
  tag: 'peernotes-tag',
  callout: 'peernotes-callout',
  calloutMarker: 'peernotes-callout-marker',
  task: 'peernotes-task',
  taskChecked: 'peernotes-task-checked',
  taskBox: 'peernotes-task-box',
  highlight: 'peernotes-highlight'
} as const

export function calloutTypeClass(type: string): string {
  return `peernotes-callout-${type.toLowerCase()}`
}

export type DecorationSpecType = 'mark' | 'line'

export interface DecorationSpec {
  from: number
  to: number
  class: string
  type: DecorationSpecType
}

export function frontMatterEnd(text: string, from: number): number {
  const block = findFrontMatter(text)
  return block?.start === from ? block.to + 1 : -1
}

const customInline = { WikiLink: 91, Embed: 33, Tag: 35, Highlight: 61, FootnoteReference: 91 } as const
const angleLink = /<[^<>\s]+>/y
const inlineKinds = Object.keys(customInline) as (keyof typeof customInline)[]

const previewExtension: MarkdownConfig = {
  remove: ['HTMLBlock', 'HTMLTag'],
  defineNodes: [
    ...inlineKinds,
    'CRLFHardBreak',
    { name: 'TableMetadata', block: true },
    { name: 'FootnoteDefinition', block: true }
  ],
  parseInline: [
    {
      name: 'CRLFHardBreak',
      before: 'Escape',
      parse(cx, next, pos) {
        if (next !== 92 || cx.char(pos + 1) !== 32 || cx.char(pos + 2) !== 10) return -1
        return cx.addElement(cx.elt('CRLFHardBreak', pos, pos + 3))
      }
    },
    {
      name: 'AngleLink',
      before: 'Link',
      parse(cx, next, pos) {
        if (next !== 60) return -1
        angleLink.lastIndex = pos - cx.offset
        const match = angleLink.exec(cx.text)
        if (!match || !previewLink(match[0])) return -1
        const to = pos + match[0].length - 1
        return cx.addElement(cx.elt('Autolink', pos, to + 1, [cx.elt('URL', pos + 1, to)]))
      }
    },
    {
      name: 'BareLink',
      before: 'Autolink',
      parse(cx, next, pos) {
        if (cx.hasOpenLink || (next !== 72 && next !== 104)) return -1
        const end = previewBareLinkEnd(cx.text, pos - cx.offset)
        return end < 0 ? -1 : cx.addElement(cx.elt('URL', pos, end + cx.offset))
      }
    },
    ...inlineKinds.map((name) => ({
      name,
      before: 'Link',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== customInline[name] || (name === 'FootnoteReference' && cx.hasOpenLink)) return -1
        const end = previewInlineEnd(name, cx.text, pos - cx.offset)
        return end < 0 ? -1 : cx.addElement(cx.elt(name, pos, end + cx.offset))
      }
    }))
  ],
  parseBlock: [
    {
      name: 'FootnoteDefinition',
      before: 'LinkReference',
      endLeaf(_cx, line) {
        return (
          line.next === 91 &&
          line.indent - line.baseIndent < 4 &&
          FOOTNOTE_DEFINITION_RE.test(line.text.slice(line.pos))
        )
      },
      parse(cx, line) {
        if (
          line.next !== 91 ||
          line.indent - line.baseIndent >= 4 ||
          !FOOTNOTE_DEFINITION_RE.test(line.text.slice(line.pos))
        )
          return false
        const from = cx.lineStart + line.pos
        let to = cx.lineStart + line.text.length
        const base = line.baseIndent
        let quotes = 0
        for (let depth = 1; depth < cx.depth; depth++) {
          if (cx.parentType(depth).name === 'Blockquote') quotes++
        }
        while (cx.nextLine()) {
          // An unquoted blank line ends the quote, even before another quote.
          if (line.markers.length < quotes) break
          if (line.pos === line.text.length) continue
          if (line.baseIndent < base || line.indent - line.baseIndent < 4) break
          to = cx.lineStart + line.text.length
        }
        cx.addElement(cx.elt('FootnoteDefinition', from, to))
        return true
      }
    },
    {
      name: 'TableMetadata',
      before: 'Table',
      endLeaf(_cx, line) {
        return line.next === 60 && line.indent - line.baseIndent < 4 && !!parseTableMeta(line.text.slice(line.pos))
      },
      parse(cx, line) {
        if (line.next !== 60 || line.indent - line.baseIndent >= 4 || !parseTableMeta(line.text.slice(line.pos)))
          return false
        const from = cx.lineStart + line.pos
        const to = cx.lineStart + line.text.length
        cx.nextLine()
        cx.addElement(cx.elt('TableMetadata', from, to))
        return true
      }
    }
  ]
}

let liveParser: MarkdownParser | undefined

export interface LiveSyntax {
  tree: Tree
  blocks: SyntaxNode[]
  fragments: readonly TreeFragment[]
  references: PreviewReferences
  footnotes: ReadonlyMap<string, LiveFootnote>
}

const compositeBlocks = new Set(['Document', 'Blockquote', 'BulletList', 'OrderedList', 'ListItem'])

export function visitLiveBlocks(tree: Tree, visit: (node: SyntaxNode) => void): void {
  tree.iterate({
    enter(ref) {
      if (ref.name === 'Blockquote') visit(ref.node)
      if (compositeBlocks.has(ref.name)) return
      if (
        ref.name === 'LinkReference' ||
        ref.name === 'FootnoteDefinition' ||
        ref.name === 'FencedCode' ||
        ref.name === 'Table' ||
        ref.name === 'SetextHeading2' ||
        ref.name === 'FrontMatter'
      ) {
        visit(ref.node)
      }
      return false
    }
  })
}

export type ReadSource = (from: number, to: number) => string

export function nodeSource(node: SyntaxNode, read: ReadSource): string {
  let from = node.from
  let source = ''
  for (const mark of node.getChildren('QuoteMark')) {
    source += read(from, mark.from)
    from = mark.to
    if (read(from, from + 1) === ' ') from++
  }
  return source + read(from, node.to)
}

export function isMermaidFence(node: SyntaxNode, read: ReadSource): boolean {
  const info = node.getChild('CodeInfo')
  return !!info && decodeMarkdownText(read(info.from, info.to)).trim().split(/\s+/, 1)[0] === 'mermaid'
}

export function parseLiveMarkdown(text: string, fragments: readonly TreeFragment[] = []): LiveSyntax {
  const markdownParser = (liveParser ??= parser.configure([GFM, frontMatterExtension, previewExtension]))
  // Treat CRLF as a single line break while keeping the original offsets.
  const input = text.includes('\r') ? text.replace(/\r(?=\n)/g, ' ') : text
  let tree = markdownParser.parse(input, fragments)
  const read: ReadSource = (from, to) => text.slice(from, to)
  let blocks: SyntaxNode[] = []
  visitLiveBlocks(tree, (node) => blocks.push(node))
  const openMermaid = blocks.filter(
    (node) => node.name === 'FencedCode' && isMermaidFence(node, read) && node.getChildren('CodeMark').length < 2
  )

  // An unfinished diagram is still being typed. Keep the opener visible and
  // let the normal parser recover at the next block using the same offsets.
  if (openMermaid.length) {
    let source = input
    for (const node of openMermaid) {
      const mark = node.getChild('CodeMark')!
      source = source.slice(0, mark.from) + '!'.repeat(mark.to - mark.from) + source.slice(mark.to)
    }
    tree = markdownParser.parse(source)
    blocks = []
    visitLiveBlocks(tree, (node) => blocks.push(node))
  }

  const references: PreviewReferences = Object.create(null)
  const footnotes = new Map<string, LiveFootnote>()
  for (const node of blocks) {
    if (node.name === 'LinkReference') addPreviewReference(nodeSource(node, read).replace(/\r\n/g, '\n'), references)
    if (node.name === 'FootnoteDefinition') {
      const end = text.indexOf('\n', node.from)
      const label = FOOTNOTE_DEFINITION_RE.exec(read(node.from, end < 0 ? node.to : end))![1]
      if (!footnotes.has(label)) footnotes.set(label, { from: node.from, number: 0 })
    }
  }
  if (footnotes.size) {
    let number = 0
    tree.iterate({
      enter(ref) {
        if (ref.name !== 'FootnoteReference') return
        const note = footnotes.get(read(ref.from + 2, ref.to - 1))
        if (note && !note.number) note.number = ++number
      }
    })
  }
  return {
    tree,
    blocks,
    references,
    footnotes,
    fragments: openMermaid.length ? [] : TreeFragment.addTree(tree, fragments)
  }
}

export function taskBox(item: SyntaxNode, read: ReadSource): { from: number; to: number } | null {
  let paragraph = item.getChild('ListMark')?.nextSibling
  while (paragraph?.name === 'QuoteMark') paragraph = paragraph.nextSibling
  if (paragraph?.name !== 'Task' && paragraph?.name !== 'Paragraph') return null
  const from = paragraph.from
  const to = from + 3
  const prefix = read(from, Math.min(to + 2, paragraph.to)).replace(/\r\n/g, '\n')
  return previewTaskMarker(prefix) && read(to, paragraph.to).trim() ? { from, to } : null
}

export function parsedCallout(node: SyntaxNode, read: ReadSource) {
  let first = node.firstChild
  while (first?.name === 'QuoteMark') first = first.nextSibling
  if (first?.name !== 'Paragraph') return null
  const content = read(first.from, first.to)
  const end = content.indexOf('\n')
  const header = calloutHeader('>' + (end < 0 ? content : content.slice(0, end)))
  if (!header) return null
  return { ...header, markerFrom: first.from + header.markerFrom - 1, markerTo: first.from + header.markerTo - 1 }
}

export interface SourceLine {
  from: number
  to: number
}

const markClasses: Record<string, string | undefined> = {
  StrongEmphasis: livePreviewClasses.strong,
  Emphasis: livePreviewClasses.em,
  InlineCode: livePreviewClasses.code,
  WikiLink: livePreviewClasses.wikilink,
  Embed: livePreviewClasses.embed,
  Tag: livePreviewClasses.tag,
  Highlight: livePreviewClasses.highlight
}

export function syntaxDecorations(
  node: SyntaxNode,
  read: ReadSource,
  lineAt: (pos: number) => SourceLine
): DecorationSpec[] {
  const specs: DecorationSpec[] = []
  const line = (pos: number, cls: string) => specs.push({ ...lineAt(pos), class: cls, type: 'line' })
  const mark = (from: number, to: number, cls: string) => specs.push({ from, to, class: cls, type: 'mark' })

  if (node.name.startsWith('ATXHeading')) {
    line(node.from, 'peernotes-h' + node.name.at(-1))
  } else if (node.name.startsWith('SetextHeading')) {
    line(node.from, 'peernotes-h' + node.name.at(-1))
  } else if (node.name === 'ListItem') {
    const box = taskBox(node, read)
    if (box) {
      const checked = read(box.from + 1, box.to - 1) !== ' '
      line(box.from, checked ? `${livePreviewClasses.task} ${livePreviewClasses.taskChecked}` : livePreviewClasses.task)
      mark(box.from, box.to, livePreviewClasses.taskBox)
    }
  } else if (node.name === 'Blockquote') {
    const header = parsedCallout(node, read)
    if (header) {
      line(header.markerFrom, `${livePreviewClasses.callout} ${calloutTypeClass(header.type)}`)
      mark(header.markerFrom, header.markerFrom + header.type.length + 3, livePreviewClasses.calloutMarker)
    }
  } else {
    const cls = markClasses[node.name]
    if (cls) mark(node.from, node.to, cls)
  }
  return specs
}

export function scanDecorations(text: string): DecorationSpec[] {
  const specs: DecorationSpec[] = []
  const read: ReadSource = (from, to) => text.slice(from, to)
  const lineAt = (pos: number) => {
    const next = text.indexOf('\n', pos)
    return { from: pos === 0 ? 0 : text.lastIndexOf('\n', pos - 1) + 1, to: next < 0 ? text.length : next }
  }
  parseLiveMarkdown(text).tree.iterate({
    enter(ref) {
      specs.push(...syntaxDecorations(ref.node, read, lineAt))
    }
  })
  return specs.sort((a, b) => a.from - b.from)
}
