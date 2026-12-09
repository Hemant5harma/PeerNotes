import { isolateHistory } from '@codemirror/commands'
import { StateEffect, StateField, type Range, type Text } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import type { UndoManager } from 'yjs'

type Match = { from: number; to: number; value: RegExpMatchArray }
export type FindDirection = 'next' | 'prev' | 'none'
export type FindOptions = { caseSensitive?: boolean; wholeWord?: boolean; regex?: boolean }
export type FindResult = { count: number; index: number; invalid?: boolean; inTitle?: boolean; bodyCount?: number }

class FindPoint extends WidgetType {
  readonly active: boolean

  constructor(active: boolean) {
    super()
    this.active = active
  }

  toDOM(view: EditorView) {
    const mark = view.dom.ownerDocument.createElement('span')
    mark.className = this.active ? 'pn-find-match pn-find-point pn-find-current' : 'pn-find-match pn-find-point'
    mark.setAttribute('aria-hidden', 'true')
    return mark
  }
}

const findPoint = Decoration.widget({ widget: new FindPoint(false) })
const activeFindPoint = Decoration.widget({ widget: new FindPoint(true) })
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

export type FindRange = { from: number; to: number; active: boolean }

export function findRangesIn(marks: DecorationSet | undefined, from: number, to: number): FindRange[] {
  const ranges: FindRange[] = []
  marks?.between(from, to, (start, end, mark) => {
    ranges.push({ from: start, to: end, active: mark === activeFindMark || mark === activeFindPoint })
  })
  return ranges
}

function findPattern(query: string, options: FindOptions): RegExp {
  let source = options.regex
    ? query
    : query
        .split(/(\s+)/u)
        .map((part) => (/^\s/u.test(part) ? '\\s+' : part.replace(/[.*+?^{}()|[\]\\$]/g, '\\$&')))
        .join('')
  if (options.wholeWord) {
    const word = '[\\p{L}\\p{M}\\p{N}\\p{Pc}]'
    const boundary = '(?:(?<!' + word + ')|(?!' + word + '))'
    source = boundary + '(?:' + source + ')' + boundary
  }
  return new RegExp(source, options.caseSensitive ? 'gmu' : 'gimu')
}

function matchesIn(text: string, pattern: RegExp | undefined): Match[] {
  if (!pattern) return []
  const matches: Match[] = []
  for (const value of text.matchAll(pattern)) {
    const from = value.index
    const to = from + value[0].length
    // JavaScript's multiline anchors can match between the two halves of a CRLF.
    if (from === to && text[from - 1] === '\r' && text[from] === '\n') continue
    matches.push({ from, to, value })
  }
  return matches
}

function expandReplacement(replacement: string, match: RegExpMatchArray): string {
  return replacement.replace(/\$(\$|&|<[^>]+>|\d{1,2})/g, (token, code: string) => {
    if (code === '$') return '$'
    if (code === '&') return match[0]
    if (code.startsWith('<')) return match.groups ? (match.groups[code.slice(1, -1)] ?? '') : token
    const group = Number(code)
    if (group > 0 && group < match.length) return match[group] ?? ''
    const first = Number(code[0])
    if (code.length === 2 && first > 0 && first < match.length) return (match[first] ?? '') + code[1]
    return token
  })
}

/** Index rendered prose, preserving offsets across inline emphasis and links. */
function markRenderedMatches(
  root: HTMLElement,
  find: (text: string) => { from: number; to: number }[]
): HTMLElement[][] {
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

  if (!nodes.length) return []
  const matches = find(chunks.join(''))
  const marks: HTMLElement[][] = []
  let nodeIndex = nodes.length - 1
  // Work backwards so splitting a node leaves all earlier offsets intact.
  for (let i = matches.length - 1; i >= 0; i--) {
    const { from, to } = matches[i]
    const fragments: HTMLElement[] = []
    if (from === to) {
      while (nodeIndex >= 0 && nodes[nodeIndex].from > from) nodeIndex--
      const { node, from: start } = nodes[Math.max(nodeIndex, 0)]
      const mark = doc.createElement('mark')
      mark.className = 'pn-find-match pn-find-point'
      mark.setAttribute('aria-hidden', 'true')
      node.splitText(Math.max(0, Math.min(node.length, from - start))).before(mark)
      marks[i] = [mark]
      continue
    }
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

/** Highlight visible cell text. Fall back to the cell when the match is in Markdown syntax. */
export function markTableCellMatches(cell: HTMLElement, source: string, hits: readonly FindRange[]): void {
  cell.classList.remove('pn-find-match', 'pn-find-current')
  if (!hits.length) return

  let unmapped = hits
  if (cell.firstChild && cell.ownerDocument.activeElement !== cell) {
    const visible: FindRange[] = []
    const hidden: FindRange[] = []
    const marks = markRenderedMatches(cell, (text) => {
      for (const hit of hits) {
        if (text === source) {
          visible.push(hit)
          continue
        }
        const needle = source.slice(hit.from, hit.to)
        let from = -1
        // Use the occurrence in the source cell so repeated words can be selected separately.
        for (
          let pos = source.indexOf(needle);
          needle && pos >= 0 && pos <= hit.from;
          pos = source.indexOf(needle, pos + 1)
        ) {
          from = text.indexOf(needle, from + 1)
          if (from < 0) break
        }
        if (from < 0) hidden.push(hit)
        else visible.push({ from, to: from + needle.length, active: hit.active })
      }
      return visible.sort((a, b) => a.from - b.from)
    })
    marks.forEach((fragments, i) => {
      if (visible[i].active) for (const fragment of fragments) fragment.classList.add('pn-find-current')
    })
    if (marks.length) unmapped = hidden
  }
  cell.classList.toggle('pn-find-match', unmapped.length > 0)
  cell.classList.toggle(
    'pn-find-current',
    unmapped.some((hit) => hit.active)
  )
}

// Use the DOM Text type beside CodeMirror's immutable Text.
type TextNode = globalThis.Text

export class NoteFind {
  private query = ''
  private title = ''
  private options: FindOptions = {}
  private pattern?: RegExp
  private index = -1
  private live: Match[] = []
  private reading: HTMLElement[][] = []
  private titleMatches: Match[] = []
  private markedTitle?: HTMLElement
  private indexedDoc?: Text
  private selected: Match | undefined
  private readonly view: EditorView
  private readonly pane: HTMLElement
  private readonly isReading: () => boolean
  private readonly report: (result: FindResult) => void
  private readonly findTitleElement?: () => HTMLElement | null
  private readonly undoManager?: UndoManager

  constructor(
    view: EditorView,
    pane: HTMLElement,
    isReading: () => boolean,
    report: (result: FindResult) => void,
    findTitleElement?: () => HTMLElement | null,
    undoManager?: UndoManager
  ) {
    this.view = view
    this.pane = pane
    this.isReading = isReading
    this.report = report
    this.findTitleElement = findTitleElement
    this.undoManager = undoManager
  }

  search(query: string, direction: FindDirection, options: FindOptions = {}, title = '') {
    if (!query) return this.close()
    const changed =
      this.query !== query ||
      !!this.options.caseSensitive !== !!options.caseSensitive ||
      !!this.options.wholeWord !== !!options.wholeWord ||
      !!this.options.regex !== !!options.regex
    const titleChanged = this.title !== title
    this.title = title
    if (changed) {
      this.query = query
      this.options = options
      try {
        this.pattern = findPattern(query, options)
      } catch {
        this.pattern = undefined
      }
    }
    if (changed || titleChanged || this.indexedDoc !== this.view.state.doc) this.reindex()
    const count = this.count
    if (!count) this.index = -1
    else if (changed || this.index < 0) this.index = direction === 'prev' ? count - 1 : 0
    else {
      this.index = Math.min(this.index, count - 1)
      if (direction !== 'none') this.index = (this.index + (direction === 'next' ? 1 : -1) + count) % count
    }
    this.paint(true, direction !== 'none')
  }

  refresh(reveal = false) {
    if (!this.query) return
    this.reindex()
    this.index = Math.min(Math.max(0, this.index), this.count - 1)
    this.paint(reveal)
  }

  replace(replacement: string, all: boolean) {
    if (!this.pattern || this.isReading() || this.view.state.readOnly || this.view.composing) return
    if (this.indexedDoc !== this.view.state.doc) {
      this.refresh()
      if (!all) return
    }
    const current = this.live[this.index - this.titleMatches.length]
    const hits = all ? this.live : current ? [current] : []
    if (!hits.length) return
    const changes = hits
      .map(({ from, to, value }) => ({
        from,
        to,
        insert: this.options.regex ? expandReplacement(replacement, value) : replacement
      }))
      .filter(({ from, to, insert }) => insert !== this.view.state.sliceDoc(from, to))
    if (!changes.length) {
      if (!all) this.search(this.query, 'next', this.options, this.title)
      return
    }
    const end = changes[0].from + changes[0].insert.length
    this.undoManager?.stopCapturing()
    this.view.dispatch({ changes, selection: { anchor: end }, annotations: isolateHistory.of('full') })
    this.undoManager?.stopCapturing()
    this.reindex()
    const next = all
      ? 0
      : this.live.findIndex((hit) => hit.from > end || (hit.from === end && current?.from !== current?.to))
    this.index = !this.count ? -1 : next < 0 ? 0 : Math.min(this.count - 1, this.titleMatches.length + next)
    this.paint(true)
  }

  close(restoreFocus = false) {
    const titleHit = this.titleMatches[this.index]
    const bodyHit =
      this.indexedDoc === this.view.state.doc && !this.isReading()
        ? this.live[this.index - this.titleMatches.length]
        : undefined
    const focusedTitle = restoreFocus && titleHit && this.revealTitle(titleHit, true)
    if (restoreFocus && this.isReading()) {
      this.reading[this.index - this.titleMatches.length]?.[0]?.scrollIntoView({ block: 'nearest' })
    }
    this.query = ''
    this.pattern = undefined
    this.index = -1
    this.clearReading()
    this.live = []
    this.titleMatches = []
    this.updateTitleMark(false)
    const selection = this.clearLiveSelection()
    this.view.dispatch({
      effects: setFindMarks.of(Decoration.none),
      selection: restoreFocus && bodyHit ? { anchor: bodyHit.to } : selection
    })
    if (restoreFocus && !focusedTitle) {
      if (this.isReading()) this.pane.focus({ preventScroll: true })
      else this.view.focus()
    }
    this.report({ count: 0, index: 0 })
  }

  destroy() {
    this.titleMatches = []
    this.updateTitleMark(false)
  }

  private get bodyCount() {
    return this.isReading() ? this.reading.length : this.live.length
  }

  private get count() {
    return this.titleMatches.length + this.bodyCount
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
    this.indexedDoc = this.view.state.doc
    this.titleMatches = this.title ? matchesIn(this.title, this.pattern) : []
    if (this.isReading()) {
      this.live = []
      const pattern = this.pattern
      if (pattern) this.reading = markRenderedMatches(this.pane, (text) => matchesIn(text, pattern))
    } else {
      this.live = matchesIn(this.indexedDoc.toString(), this.pattern)
    }
  }

  private updateTitleMark(active: boolean) {
    const title = this.titleMatches.length ? (this.findTitleElement?.() ?? undefined) : undefined
    if (this.markedTitle !== title) this.markedTitle?.classList.remove('pn-find-match', 'pn-find-current')
    this.markedTitle = title
    title?.classList.add('pn-find-match')
    title?.classList.toggle('pn-find-current', active)
  }

  private revealTitle(hit: Match, focus: boolean) {
    const title = this.findTitleElement?.()
    if (!title) return false
    title.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (focus) {
      title.focus({ preventScroll: true })
      if (title.tagName === 'INPUT') (title as HTMLInputElement).setSelectionRange(hit.from, hit.to)
    }
    return true
  }

  private paint(reveal: boolean, focusTitle = false) {
    const titleHit = this.titleMatches[this.index]
    const bodyIndex = this.index - this.titleMatches.length
    this.updateTitleMark(!!titleHit)
    if (this.isReading()) {
      for (let i = 0; i < this.reading.length; i++) {
        for (const mark of this.reading[i]) mark.classList.toggle('pn-find-current', i === bodyIndex)
      }
      if (reveal) this.reading[bodyIndex]?.[0]?.scrollIntoView({ block: 'center', inline: 'nearest' })
    } else {
      const ranges: Range<Decoration>[] = this.live.map(({ from, to }, i) => {
        if (from === to) return (i === bodyIndex ? activeFindPoint : findPoint).range(from)
        return (i === bodyIndex ? activeFindMark : findMark).range(from, to)
      })
      const hit = reveal ? this.live[bodyIndex] : undefined
      if (hit) this.selected = hit
      const selection = hit ? { anchor: hit.from, head: hit.to } : reveal ? this.clearLiveSelection() : undefined
      this.view.dispatch({
        effects: hit
          ? [setFindMarks.of(Decoration.set(ranges)), EditorView.scrollIntoView(hit.from, { y: 'center' })]
          : setFindMarks.of(Decoration.set(ranges)),
        selection
      })
      if (hit) {
        this.view.requestMeasure?.({
          key: this,
          read: (view) => {
            for (const table of Array.from(view.contentDOM.querySelectorAll('.peernotes-table'))) {
              const match = table.querySelector('.pn-find-current')
              if (match) return match
            }
          },
          write: (match) => match?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        })
      }
    }
    if (reveal && titleHit) this.revealTitle(titleHit, focusTitle)
    this.report({
      count: this.count,
      index: this.index + 1,
      ...(!this.pattern ? { invalid: true } : {}),
      ...(titleHit ? { inTitle: true } : {}),
      ...(this.titleMatches.length ? { bodyCount: this.bodyCount } : {})
    })
  }
}
