import { SearchCursor } from '@codemirror/search'
import { StateEffect, StateField, Text, type Range } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'

type Match = { from: number; to: number }
export type FindDirection = 'next' | 'prev' | 'none'
export type FindResult = { count: number; index: number }

const findMark = Decoration.mark({ class: 'pn-find-match' })
const activeFindMark = Decoration.mark({ class: 'pn-find-match pn-find-current' })
const setFindMarks = StateEffect.define<DecorationSet>()
export const findMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setFindMarks)) return effect.value
    }
    return marks.map(tr.changes)
  },
  provide: (field) => EditorView.decorations.from(field)
})

function matchesIn(text: Text, query: string): Match[] {
  const cursor = new SearchCursor(text, query, 0, text.length, (value) => value.toLowerCase())
  const matches: Match[] = []
  for (const { from, to } of cursor) matches.push({ from, to })
  return matches
}

/** Index rendered prose, preserving offsets across inline emphasis and links. */
function markReadingMatches(root: HTMLElement, query: string): HTMLElement[][] {
  const doc = root.ownerDocument
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: { node: TextNode; from: number; to: number }[] = []
  const chunks: string[] = []
  let block: Element | null = null
  let offset = 0
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const node = current as TextNode
    const parent = node.parentElement
    if (
      !parent ||
      parent.closest(
        'svg, .katex-mathml, .peernotes-attachment-placeholder, .mermaid, .peernotes-mermaid, .pn-document-title, ' +
          '.pn-code-copy, .pn-code-wrap, .pn-code-copy-status'
      )
    )
      continue
    const container = parent.closest('p,li,th,td,h1,h2,h3,h4,h5,h6,pre,figcaption,div') ?? root
    const preformatted = container.tagName === 'PRE'
    if (!preformatted && !node.data.trim() && node.data.includes('\n') && parent === root) continue
    if (block && block !== container) {
      chunks.push('\n')
      offset++
    }
    block = container
    const text = preformatted ? node.data : node.data.replace(/[\r\n]/g, ' ')
    chunks.push(text)
    nodes.push({ node, from: offset, to: offset + text.length })
    offset += text.length
  }

  const matches = matchesIn(Text.of(chunks.join('').split('\n')), query)
  const marks: HTMLElement[][] = []
  let nodeIndex = nodes.length - 1
  // Work backwards so splitting a node leaves all earlier offsets intact.
  for (let i = matches.length - 1; i >= 0; i--) {
    const { from, to } = matches[i]
    const fragments: HTMLElement[] = []
    while (nodeIndex >= 0 && nodes[nodeIndex].from >= to) nodeIndex--
    for (let j = nodeIndex; j >= 0 && nodes[j].to > from; j--) {
      const entry = nodes[j]
      const start = Math.max(from, entry.from) - entry.from
      const end = Math.min(to, entry.to) - entry.from
      if (end <= start) continue
      if (end < entry.node.length) entry.node.splitText(end)
      const hit = entry.node.splitText(start)
      const mark = doc.createElement('mark')
      mark.className = 'pn-find-match'
      hit.replaceWith(mark)
      mark.appendChild(hit)
      fragments.unshift(mark)
    }
    marks[i] = fragments
  }
  return marks
}

// Use the DOM Text type beside CodeMirror's immutable Text.
type TextNode = globalThis.Text

export class NoteFind {
  private query = ''
  private index = -1
  private live: Match[] = []
  private reading: HTMLElement[][] = []
  private selected: Match | undefined
  private readonly view: EditorView
  private readonly pane: HTMLElement
  private readonly isReading: () => boolean
  private readonly report: (result: FindResult) => void

  constructor(view: EditorView, pane: HTMLElement, isReading: () => boolean, report: (result: FindResult) => void) {
    this.view = view
    this.pane = pane
    this.isReading = isReading
    this.report = report
  }

  search(query: string, direction: FindDirection) {
    if (!query) return this.close()
    const changed = this.query !== query
    if (changed) {
      this.query = query
      this.reindex()
    }
    const count = this.count
    if (!count) this.index = -1
    else if (changed || this.index < 0) this.index = direction === 'prev' ? count - 1 : 0
    else if (direction !== 'none') this.index = (this.index + (direction === 'next' ? 1 : -1) + count) % count
    this.paint(true)
  }

  refresh() {
    if (!this.query) return
    this.reindex()
    this.index = Math.min(Math.max(0, this.index), this.count - 1)
    this.paint(false)
  }

  close() {
    this.query = ''
    this.index = -1
    this.clearReading()
    this.live = []
    this.view.dispatch({
      effects: setFindMarks.of(Decoration.none),
      selection: this.clearLiveSelection()
    })
    this.report({ count: 0, index: 0 })
  }

  private get count() {
    return this.isReading() ? this.reading.length : this.live.length
  }

  private clearLiveSelection() {
    const selection = this.view.state.selection.main
    const owned = this.selected?.from === selection.from && this.selected?.to === selection.to
    this.selected = undefined
    return owned ? { anchor: selection.head } : undefined
  }

  private clearReading() {
    const parents = new Set<Node>()
    for (const fragments of this.reading) {
      for (const mark of fragments) {
        if (mark.parentNode && this.pane.contains(mark)) {
          parents.add(mark.parentNode)
          mark.replaceWith(...Array.from(mark.childNodes))
        }
      }
    }
    for (const parent of parents) parent.normalize()
    this.reading = []
  }

  private reindex() {
    this.clearReading()
    if (this.isReading()) {
      this.reading = markReadingMatches(this.pane, this.query)
    } else {
      this.live = matchesIn(this.view.state.doc, this.query)
    }
  }

  private paint(reveal: boolean) {
    if (this.isReading()) {
      for (let i = 0; i < this.reading.length; i++) {
        for (const mark of this.reading[i]) mark.classList.toggle('pn-find-current', i === this.index)
      }
      if (reveal) this.reading[this.index]?.[0]?.scrollIntoView({ block: 'center', inline: 'nearest' })
    } else {
      const ranges: Range<Decoration>[] = this.live.map(({ from, to }, i) =>
        (i === this.index ? activeFindMark : findMark).range(from, to)
      )
      const hit = reveal ? this.live[this.index] : undefined
      if (hit) this.selected = hit
      const selection = hit ? { anchor: hit.from, head: hit.to } : reveal ? this.clearLiveSelection() : undefined
      this.view.dispatch({
        effects: hit
          ? [setFindMarks.of(Decoration.set(ranges)), EditorView.scrollIntoView(hit.from, { y: 'center' })]
          : setFindMarks.of(Decoration.set(ranges)),
        selection
      })
    }
    this.report({ count: this.count, index: this.index + 1 })
  }
}
