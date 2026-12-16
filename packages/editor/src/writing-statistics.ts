import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import type { Extension, SelectionRange, Text } from '@codemirror/state'
import { parseLiveMarkdown } from './live-preview-scan.ts'
import { liveMarkdownTree } from './live-preview.ts'
import { decodeMarkdownText, FOOTNOTE_DEFINITION_RE } from './markdown.ts'

interface TextStatistics {
  words: number
  characters: number
}

export interface WritingStatistics {
  total: TextStatistics
  selection: TextStatistics | null
}

interface MarkdownEdit {
  from: number
  to: number
  text?: string
}

const hiddenSyntax = new Set([
  'FrontMatter',
  'Autolink',
  'URL',
  'LinkReference',
  'LinkLabel',
  'LinkTitle',
  'LinkMark',
  'Image',
  'Embed',
  'FootnoteReference',
  'FootnoteIndent',
  'CodeMark',
  'CodeInfo',
  'HeaderMark',
  'QuoteMark',
  'ListMark',
  'TaskMarker',
  'EmphasisMark',
  'StrikethroughMark',
  'HorizontalRule',
  'TableMetadata',
  'Comment',
  'CommentBlock'
])
let words: Intl.Segmenter | undefined
const literalUrl = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi

function omitLiteralUrls(markdown: string, from: number, to: number, edits: MarkdownEdit[]) {
  for (const match of markdown.slice(from, to).matchAll(literalUrl)) {
    const start = from + match.index
    edits.push({ from: start, to: start + match[0].length })
  }
}

function measure(text: string): TextStatistics {
  const plain = text.replace(/\s+/g, ' ').trim()
  let count = 0
  words ??= new Intl.Segmenter(undefined, { granularity: 'word' })
  for (const word of words.segment(plain)) {
    if (word.isWordLike) count++
  }
  return { words: count, characters: [...plain].length }
}

/** Keep Markdown offsets so a selection inside a URL or code block retains its context. */
export function createWritingStatistics(markdown: string, tree = parseLiveMarkdown(markdown).tree) {
  const edits: MarkdownEdit[] = []
  tree.iterate({
    enter({ name, from, to, node }) {
      if (name === 'InlineCode') {
        const marks = node.getChildren('CodeMark')
        edits.push({ from, to: marks[0].to })
        omitLiteralUrls(markdown, marks[0].to, marks[1].from, edits)
        edits.push({ from: marks[1].from, to })
        return false
      }
      if (name === 'CodeText') omitLiteralUrls(markdown, from, to, edits)
      if (hiddenSyntax.has(name)) {
        edits.push({ from, to })
        return false
      }
      if (name === 'TableDelimiter' || name === 'HardBreak' || name === 'CRLFHardBreak') {
        edits.push({ from, to, text: ' ' })
      }
      if (name === 'Escape' || name === 'Entity') {
        edits.push({ from, to, text: decodeMarkdownText(markdown.slice(from, to)) })
      }
      if (name === 'Highlight') {
        edits.push({ from, to: from + 2 })
        omitLiteralUrls(markdown, from + 2, to - 2, edits)
        edits.push({ from: to - 2, to })
      }
      if (name === 'WikiLink') {
        const label = markdown.slice(from + 2, to - 2)
        const pipe = label.indexOf('|')
        const alias = pipe !== -1 && label.slice(pipe + 1).trim()
        const heading = label.split('|', 1)[0].indexOf('#')
        const labelStart = alias ? from + 3 + pipe : from + 2
        const pageEnd = heading > 0 ? heading : pipe
        const labelEnd = !alias && pageEnd !== -1 ? from + 2 + pageEnd : to - 2
        edits.push({ from, to: labelStart }, { from: labelEnd, to })
      }
      if (name === 'FootnoteDefinition') {
        const marker = FOOTNOTE_DEFINITION_RE.exec(markdown.slice(from, to))
        if (marker) edits.push({ from, to: from + marker[0].length })
      }
    }
  })

  const selection = (from: number, to: number): TextStatistics => {
    let first = 0
    let last = edits.length
    while (first < last) {
      const middle = (first + last) >>> 1
      if (edits[middle].to <= from) first = middle + 1
      else last = middle
    }
    const parts: string[] = []
    let pos = from
    for (let i = first; i < edits.length && edits[i].from < to; i++) {
      const edit = edits[i]
      if (edit.from > pos) parts.push(markdown.slice(pos, edit.from))
      if (edit.text && edit.from >= from && edit.to <= to) parts.push(edit.text)
      pos = edit.to
    }
    parts.push(markdown.slice(pos, to))
    return measure(parts.join(''))
  }
  return { total: selection(0, markdown.length), selection }
}

const STATS_DELAY_MS = 160

export function writingStatisticsReporting(report: (stats: WritingStatistics) => void): Extension {
  return ViewPlugin.fromClass(
    class {
      private timer: ReturnType<typeof setTimeout> | undefined
      private doc?: Text
      private stats?: ReturnType<typeof createWritingStatistics>
      private previousSelection: readonly SelectionRange[] = []

      constructor(view: EditorView) {
        this.schedule(view, 0)
      }

      update({ view, docChanged, selectionSet }: ViewUpdate) {
        if (docChanged) this.schedule(view, STATS_DELAY_MS)
        else if (selectionSet && view.state.doc === this.doc) this.schedule(view, 0)
      }

      private schedule(view: EditorView, delay: number) {
        clearTimeout(this.timer)
        this.timer = setTimeout(() => {
          const { doc, selection } = view.state
          const ranges = selection.ranges.filter((range) => !range.empty)
          if (doc !== this.doc || !this.stats) {
            this.doc = doc
            this.stats = createWritingStatistics(doc.toString(), liveMarkdownTree(view.state))
          } else if (
            ranges.length === this.previousSelection.length &&
            ranges.every(
              (range, i) => range.from === this.previousSelection[i].from && range.to === this.previousSelection[i].to
            )
          ) {
            return
          }
          this.previousSelection = ranges
          const selected = ranges.length ? { words: 0, characters: 0 } : null
          if (selected) {
            for (const range of ranges) {
              const counts = this.stats.selection(range.from, range.to)
              selected.words += counts.words
              selected.characters += counts.characters
            }
          }
          report({ total: this.stats.total, selection: selected })
        }, delay)
      }

      destroy() {
        clearTimeout(this.timer)
      }
    }
  )
}
