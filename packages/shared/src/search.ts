// Search query language parser.
//
// Grammar: words, "phrase", -exclude, tag:#work/clients, in:"Folder/Sub",
// is:pinned|favorite|shared|untitled, has:attachment|image|task|link,
// task:open|done, created:>2026-01-01, updated:<7d, space:Personal,
// prop:status=active.
//
// Pure logic — no DOM / React / RN imports (consumed by both UIs and the core).

export type DateOp = '>' | '>=' | '<' | '<=' | '='

export interface DateFilter {
  op: DateOp
  value: string // ISO date (YYYY-MM-DD) or a duration like "7d"/"30d"
}

export interface SearchQuery {
  terms: string[]
  phrases: string[]
  exclude: string[]
  tags: string[]
  folders: string[]
  is: string[]
  has: string[]
  tasks: Array<'open' | 'done'>
  created: DateFilter | null
  updated: DateFilter | null
  space: string | null
  props: Array<{ key: string; value: string }>
}

export function emptyQuery(): SearchQuery {
  return {
    terms: [],
    phrases: [],
    exclude: [],
    tags: [],
    folders: [],
    is: [],
    has: [],
    tasks: [],
    created: null,
    updated: null,
    space: null,
    props: []
  }
}

// Tokenize respecting "double quotes": a quoted span is one token.
function tokenize(input: string): string[] {
  const out: string[] = []
  let i = 0
  const n = input.length
  while (i < n) {
    if (/\s/.test(input[i])) {
      i++
      continue
    }
    if (input[i] === '"') {
      i++
      let buf = ''
      while (i < n && input[i] !== '"') {
        buf += input[i]
        i++
      }
      i++ // closing quote
      out.push(buf)
    } else {
      let buf = ''
      while (i < n && !/\s/.test(input[i])) {
        buf += input[i]
        i++
      }
      out.push(buf)
    }
  }
  return out
}

const IS_VALUES = new Set(['pinned', 'favorite', 'shared', 'untitled'])
const HAS_VALUES = new Set(['attachment', 'image', 'task', 'link'])

function splitColon(tok: string): [string, string] {
  const idx = tok.indexOf(':')
  if (idx === -1) return [tok, '']
  return [tok.slice(0, idx), tok.slice(idx + 1)]
}

function parseDateValue(raw: string): DateFilter | null {
  let op: DateOp = '='
  let value = raw
  if (value.startsWith('>=')) {
    op = '>='
    value = value.slice(2)
  } else if (value.startsWith('<=')) {
    op = '<='
    value = value.slice(2)
  } else if (value.startsWith('>')) {
    op = '>'
    value = value.slice(1)
  } else if (value.startsWith('<')) {
    op = '<'
    value = value.slice(1)
  }
  // value is a date (YYYY-MM-DD) or a duration (Nd / Nw / Nm)
  if (/^\d{4}-\d{2}-\d{2}$/.test(value) || /^\d+[dwmy]$/i.test(value)) {
    return { op, value }
  }
  return null
}

export function parseQuery(input: string): SearchQuery {
  const q = emptyQuery()
  for (const tok of tokenize(input || '')) {
    if (tok === '') continue

    if (tok.startsWith('-') && tok.length > 1) {
      q.exclude.push(tok.slice(1))
      continue
    }

    const [head, rest] = splitColon(tok)
    const lower = head.toLowerCase()
    const rlower = rest.toLowerCase()

    if (lower === 'tag' && rest !== '') {
      q.tags.push(rest)
      continue
    }
    if (lower === 'in' && rest !== '') {
      q.folders.push(rest)
      continue
    }
    if (lower === 'is' && IS_VALUES.has(rlower)) {
      q.is.push(rlower)
      continue
    }
    if (lower === 'has' && HAS_VALUES.has(rlower)) {
      q.has.push(rlower)
      continue
    }
    if (lower === 'task' && (rlower === 'open' || rlower === 'done')) {
      q.tasks.push(rlower)
      continue
    }
    if (lower === 'created') {
      const f = parseDateValue(rest)
      if (f) {
        q.created = f
        continue
      }
    }
    if (lower === 'updated') {
      const f = parseDateValue(rest)
      if (f) {
        q.updated = f
        continue
      }
    }
    if (lower === 'space' && rest !== '') {
      q.space = rest
      continue
    }
    if (lower === 'prop') {
      const eq = rest.indexOf('=')
      if (eq > 0) {
        q.props.push({ key: rest.slice(0, eq), value: rest.slice(eq + 1) })
        continue
      }
    }

    // Bare word or quoted phrase: quoted tokens are detected by containing a
    // space (from the tokenizer) or we track quotes separately.
    if (/\s/.test(tok)) {
      q.phrases.push(tok)
    } else {
      q.terms.push(tok)
    }
  }
  return q
}
