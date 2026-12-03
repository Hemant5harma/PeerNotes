// `/` insert menu. The item list, filtering, recents
// ordering and insertion templates are pure (test/slash.test.mjs); only
// `slashCompletion()` touches CodeMirror.

import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'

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
  { id: 'bullet', label: 'Bullet list', keywords: 'ul unordered list', detail: '-', block: true },
  { id: 'numbered', label: 'Numbered list', keywords: 'ol ordered list', detail: '1.', block: true },
  { id: 'task', label: 'Checkbox', keywords: 'task todo checklist', detail: '- [ ]', block: true },
  { id: 'table', label: 'Table', keywords: 'grid columns', detail: '2×2', block: true },
  { id: 'code', label: 'Code block', keywords: 'fence snippet pre', detail: '```', block: true },
  { id: 'quote', label: 'Quote', keywords: 'blockquote', detail: '>', block: true },
  { id: 'callout', label: 'Callout', keywords: 'admonition note tip warning', detail: '> [!note]', block: true },
  { id: 'divider', label: 'Divider', keywords: 'rule hr line separator', detail: '---', block: true },
  { id: 'date', label: 'Date', keywords: 'today now', detail: 'today', block: false },
  { id: 'image', label: 'Image', keywords: 'picture photo', detail: '![]()', block: false }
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
      if (label.startsWith(q) || item.id === q) score = 0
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
      return done('### ')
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
      const pre = lead === '' && opts.atLineStart && !opts.prevBlank ? '\n' : ''
      return { text: lead + pre + '---\n', cursor: lead.length + pre.length + 4 }
    }
    case 'date':
      return done(opts.today ?? todayIso())
    case 'image':
      return done('![]()', 2)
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

const SLASH_TRIGGER_RE = /(?:^|[ \t])(\/[\w-]*)$/

/** Completion source for the `/` menu. */
export function slashCompletion() {
  return (context: CompletionContext): CompletionResult | null => {
    const line = context.state.doc.lineAt(context.pos)
    const before = line.text.slice(0, context.pos - line.from)
    const m = SLASH_TRIGGER_RE.exec(before)
    if (!m) return null
    // Not inside code.
    const node = syntaxTree(context.state).resolveInner(context.pos, -1).name
    if (node === 'CodeText' || node === 'InlineCode' || node === 'FencedCode' || node === 'CodeBlock') return null
    const slashAt = line.from + before.length - m[1].length
    const query = m[1].slice(1)
    const items = filterSlash(query, loadRecents())
    if (items.length === 0) return null
    const recents = loadRecents()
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
        const l = view.state.doc.lineAt(from)
        const atLineStart = view.state.sliceDoc(l.from, from).trim() === ''
        const prevBlank = l.number === 1 || view.state.doc.line(l.number - 1).text.trim() === ''
        const ins = slashInsertion(item.id, { atLineStart, prevBlank })
        if (!ins) return
        rememberRecent(item.id)
        view.dispatch({
          changes: { from, to, insert: ins.text },
          selection: { anchor: from + ins.cursor },
          userEvent: 'input.complete'
        })
      }
    }))
    return { from: slashAt, options, filter: false }
  }
}
