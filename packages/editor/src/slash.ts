// `/` insert menu. The item list, filtering, recents
// ordering and insertion templates are pure (test/slash.test.mjs); only
// `slashCompletion()` touches CodeMirror.

import {
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult
} from '@codemirror/autocomplete'
import { ensureSyntaxTree } from '@codemirror/language'
import { countColumn, findColumn, type EditorState, type TransactionSpec } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import type { UndoManager } from 'yjs'

export interface SlashItem {
  id: string
  label: string
  /** Extra search words. */
  keywords: string
  /** Short hint shown to the right of the label. */
  detail: string
  /** Block items start a line (a newline is added when `/` is mid-line). */
  block: boolean
}

export const SLASH_ITEMS: readonly SlashItem[] = [
  { id: 'h1', label: 'Heading 1', keywords: 'h1 title header', detail: '#', block: true },
  { id: 'h2', label: 'Heading 2', keywords: 'h2 header', detail: '##', block: true },
  { id: 'h3', label: 'Heading 3', keywords: 'h3 header', detail: '###', block: true },
  { id: 'h4', label: 'Heading 4', keywords: 'h4 header', detail: '####', block: true },
  { id: 'h5', label: 'Heading 5', keywords: 'h5 header', detail: '#####', block: true },
  { id: 'h6', label: 'Heading 6', keywords: 'h6 header', detail: '######', block: true },
  { id: 'bullet', label: 'Bullet list', keywords: 'ul unordered list', detail: '-', block: true },
  { id: 'numbered', label: 'Numbered list', keywords: 'ol ordered list', detail: '1.', block: true },
  { id: 'task', label: 'Checkbox', keywords: 'task todo checklist', detail: '- [ ]', block: true },
  { id: 'table', label: 'Table', keywords: 'grid columns', detail: '2×2', block: true },
  { id: 'code', label: 'Code block', keywords: 'fence snippet pre', detail: '```', block: true },
  { id: 'quote', label: 'Quote', keywords: 'blockquote', detail: '>', block: true },
  { id: 'callout', label: 'Callout', keywords: 'admonition note tip warning', detail: '> [!note]', block: true },
  { id: 'divider', label: 'Divider', keywords: 'rule hr line separator', detail: '---', block: true },
  { id: 'date', label: 'Date', keywords: 'today now', detail: 'today', block: false },
  { id: 'image', label: 'Image', keywords: 'picture photo', detail: 'Choose image', block: false },
  { id: 'attachment', label: 'Attachment', keywords: 'file upload', detail: 'Choose file', block: false },
  { id: 'linkNote', label: 'Link to note', keywords: 'wikilink wiki backlink link-note', detail: '[[', block: false },
  { id: 'math', label: 'Math block', keywords: 'equation latex tex', detail: '$$', block: true },
  { id: 'mermaid', label: 'Mermaid diagram', keywords: 'diagram chart flowchart', detail: '```mermaid', block: true },
  { id: 'footnote', label: 'Footnote', keywords: 'reference citation', detail: '[^1]', block: false }
]

/** Pad a number to two digits. */
const p2 = (n: number) => String(n).padStart(2, '0')

/** Local date as YYYY-MM-DD. */
export function todayIso(d: Date = new Date()): string {
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
}

/**
 * Items matching `query` (the text after `/`), recent ones first. An empty
 * query lists everything: recents (most recent first), then the default order.
 */
export function filterSlash(
  query: string,
  recents: readonly string[] = [],
  items: readonly SlashItem[] = SLASH_ITEMS
): SlashItem[] {
  const q = query.trim().toLowerCase()
  const rank = (item: SlashItem) => {
    const r = recents.indexOf(item.id)
    return r === -1 ? recents.length + items.indexOf(item) : r
  }
  const scored: { item: SlashItem; score: number }[] = []
  for (const item of items) {
    let score: number
    if (q === '') score = 0
    else {
      const label = item.label.toLowerCase()
      const words = `${item.id} ${item.keywords}`.toLowerCase()
      if (label.startsWith(q) || item.id.toLowerCase() === q) score = 0
      else if (label.split(/\s+/).some((w) => w.startsWith(q)) || words.split(/\s+/).some((w) => w.startsWith(q)))
        score = 1
      else if (label.includes(q) || words.includes(q)) score = 2
      else continue
    }
    scored.push({ item, score })
  }
  scored.sort((a, b) => a.score - b.score || rank(a.item) - rank(b.item))
  return scored.map((s) => s.item)
}

/** Push `id` to the front of a recents list (deduped, capped). */
export function pushRecent(recents: readonly string[], id: string, max = 6): string[] {
  return [id, ...recents.filter((r) => r !== id)].slice(0, max)
}

export interface SlashInsertion {
  text: string
  /** Caret offset within `text`. */
  cursor: number
}

/**
 * The text an item inserts. `atLineStart`: only whitespace precedes the `/`.
 * `prevBlank`: the previous line is blank or absent (a `---` right under text
 * would turn it into a setext heading).
 */
export function slashInsertion(
  id: string,
  opts: { atLineStart: boolean; prevBlank: boolean; today?: string }
): SlashInsertion | null {
  const item = SLASH_ITEMS.find((i) => i.id === id)
  if (!item) return null
  const lead = item.block && !opts.atLineStart ? '\n' : ''
  const done = (body: string, cursor = body.length): SlashInsertion => ({
    text: lead + body,
    cursor: lead.length + cursor
  })
  switch (id) {
    case 'h1':
      return done('# ')
    case 'h2':
      return done('## ')
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6':
      return done('#'.repeat(Number(id[1])) + ' ')
    case 'bullet':
      return done('- ')
    case 'numbered':
      return done('1. ')
    case 'task':
      return done('- [ ] ')
    case 'quote':
      return done('> ')
    case 'callout':
      return done('> [!note] Title\n> ', '> [!note] '.length + 'Title'.length)
    case 'code':
      return done('```\n\n```', 4)
    case 'table': {
      const tpl = '| Column 1 | Column 2 |\n| --- | --- |\n|  |  |\n|  |  |'
      return done(tpl, 2)
    }
    case 'divider': {
      const pre = !opts.atLineStart || !opts.prevBlank ? '\n' : ''
      return { text: lead + pre + '---\n', cursor: lead.length + pre.length + 4 }
    }
    case 'date':
      return done(opts.today ?? todayIso())
    case 'linkNote':
      return done('[[')
    case 'math':
      return done('$$\n\n$$', 3)
    case 'mermaid':
      return done('```mermaid\nflowchart TD\n  A[Start] --> B[End]\n```')
  }
  return null
}

// ---------------------------------------------------------------------------
// Recents persistence (best-effort; localStorage may be unavailable)
// ---------------------------------------------------------------------------

const RECENT_KEY = 'peernotes.slash.recent'
let memoryRecents: string[] = []

export function loadRecents(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(RECENT_KEY)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed)) memoryRecents = parsed.filter((x): x is string => typeof x === 'string')
    }
  } catch {
    // keep the in-memory list
  }
  return memoryRecents
}

export function rememberRecent(id: string): void {
  memoryRecents = pushRecent(loadRecents(), id)
  try {
    globalThis.localStorage?.setItem(RECENT_KEY, JSON.stringify(memoryRecents))
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// CodeMirror completion source
// ---------------------------------------------------------------------------

const SLASH_TRIGGER_RE = /(?:^|[ \t])(\/(?:[\w-]+(?: [\w-]+)* ?)?)$/
const HIDDEN_CONTEXTS = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'FrontMatter'])

function blockContainer(state: EditorState, from: number, before: string) {
  const line = state.doc.lineAt(from)
  const tree = ensureSyntaxTree(state, from + 1)
  const containers: SyntaxNode[] = []
  for (let node = tree?.resolveInner(from, 1); node; node = node.parent ?? undefined) {
    if (node.name === 'Blockquote' || node.name === 'ListItem') containers.push(node)
  }

  const inner = containers[0]
  const afterListMarker = inner?.name === 'ListItem' && inner.from >= line.from
  let prefix = ''
  let offset = 0
  let explicit = true
  for (const node of containers.reverse()) {
    if (node.name === 'Blockquote') {
      const quote = /^[ \t]*>[ \t]?/.exec(before.slice(offset))?.[0]
      prefix += quote ?? '> '
      offset += quote?.length ?? 0
      if (!quote) explicit = false
    } else {
      const mark = node.getChild('ListMark')!
      const opening = state.doc.lineAt(mark.from)
      const end = mark.to - opening.from
      const content = end + opening.text.slice(end).search(/\S|$/)
      const width = countColumn(opening.text, 4, content)
      prefix += ' '.repeat(Math.max(0, width - countColumn(prefix, 4)))
      if (opening.number === line.number) {
        offset = content
      } else {
        const continuation = findColumn(before, width, 4, true)
        if (continuation >= offset && /^\s*$/.test(before.slice(offset, continuation))) offset = continuation
        else explicit = false
      }
    }
  }
  return { prefix, atLineStart: explicit && before.slice(offset).trim() === '', afterListMarker }
}

interface SlashPickers {
  undoManager?: Pick<UndoManager, 'stopCapturing'>
  onPickImage?: () => void
  onPickAttachment?: () => void
}

/** Completion source for the `/` menu. */
export function slashCompletion(pickers: SlashPickers = {}) {
  return (context: CompletionContext): CompletionResult | null => {
    const line = context.state.doc.lineAt(context.pos)
    const before = line.text.slice(0, context.pos - line.from)
    const m = SLASH_TRIGGER_RE.exec(before)
    if (!m) return null
    if (context.state.readOnly) return null
    const slashAt = line.from + before.length - m[1].length
    const tree = ensureSyntaxTree(context.state, context.pos)
    if (!tree) return null
    for (let node: SyntaxNode | null = tree.resolveInner(slashAt, 1); node; node = node.parent) {
      if (HIDDEN_CONTEXTS.has(node.name)) return null
    }
    const query = m[1].slice(1)
    const recents = loadRecents()
    const items = filterSlash(query, recents).filter(
      (item) => (item.id !== 'image' || pickers.onPickImage) && (item.id !== 'attachment' || pickers.onPickAttachment)
    )
    if (items.length === 0) return null
    const options: Completion[] = items.map((item, idx) => ({
      label: item.label,
      detail: item.detail,
      type: 'text',
      section:
        query === ''
          ? recents.includes(item.id)
            ? { name: 'Recent', rank: 0 }
            : { name: 'Insert', rank: 1 }
          : undefined,
      boost: -idx,
      apply: (view, _completion, from, to) => {
        if (view.state.readOnly) return
        rememberRecent(item.id)
        const dispatch = (spec: TransactionSpec) => {
          pickers.undoManager?.stopCapturing()
          try {
            view.dispatch(spec)
          } finally {
            pickers.undoManager?.stopCapturing()
          }
        }
        const picker =
          item.id === 'image' ? pickers.onPickImage : item.id === 'attachment' ? pickers.onPickAttachment : undefined
        if (picker) {
          dispatch({ changes: { from, to, insert: '' }, selection: { anchor: from }, userEvent: 'input.complete' })
          picker()
          return
        }
        if (item.id === 'footnote') {
          const doc = view.state.doc.toString()
          const used = new Set(Array.from(doc.matchAll(/\[\^(\d+)\]/g), (match) => match[1]))
          let number = 1
          while (used.has(String(number))) number++
          const reference = '[^' + number + ']'
          const ending = to === doc.length ? reference : doc
          const sep = ending.endsWith('\n\n') ? '' : ending.endsWith('\n') ? '\n' : '\n\n'
          const definition = sep + reference + ': '
          dispatch({
            changes:
              to === doc.length
                ? { from, to, insert: reference + definition }
                : [
                    { from, to, insert: reference },
                    { from: doc.length, insert: definition }
                  ],
            selection: { anchor: doc.length + reference.length - (to - from) + definition.length },
            scrollIntoView: true,
            userEvent: 'input.complete'
          })
          return
        }
        const l = view.state.doc.lineAt(from)
        const before = view.state.sliceDoc(l.from, from)
        const { prefix, atLineStart, afterListMarker } = item.block
          ? blockContainer(view.state, from, before)
          : { prefix: '', atLineStart: before.trim() === '', afterListMarker: false }
        // A divider on the list marker's line can become a top-level thematic break.
        const prevBlank = !afterListMarker && (l.number === 1 || view.state.doc.line(l.number - 1).text.trim() === '')
        const ins = slashInsertion(item.id, { atLineStart, prevBlank })
        if (!ins) return
        const insert = ins.text.replaceAll('\n', '\n' + prefix)
        const cursor = ins.text.slice(0, ins.cursor).replaceAll('\n', '\n' + prefix).length
        dispatch({
          changes: { from, to, insert },
          selection: { anchor: from + cursor },
          userEvent: 'input.complete'
        })
        if (item.id === 'linkNote') startCompletion(view)
      }
    }))
    return { from: slashAt, options, filter: false }
  }
}
