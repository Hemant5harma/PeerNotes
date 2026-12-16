// `[[` note-title autocomplete. Ranking and the insertion
// edit are pure (test/slash.test.mjs); `wikilinkCompletion()` is the
// CodeMirror glue.

import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import {
  escapeWikilinkPart,
  extractHeadings,
  unescapeWikilinkPart,
  wikilinkDelimiter
} from '../../shared/src/note-info.ts'

export type TitleProvider = () => Promise<readonly string[]> | readonly string[]
export type HeadingProvider = (title: string, currentText: string) => ReturnType<TitleProvider>

/** Lower-case, accent-stripped form used for matching. */
export function normalizeTitle(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

/** Match score (higher is better), -1 for no match. */
export function titleScore(query: string, title: string): number {
  const q = normalizeTitle(query).trim()
  const t = normalizeTitle(title)
  if (q === '') return 1
  if (t === q) return 1000
  if (t.startsWith(q)) return 800 - Math.min(t.length - q.length, 200)
  const idx = t.indexOf(q)
  if (idx !== -1) {
    const wordStart = /[\s\-_/.]/.test(t[idx - 1] ?? ' ')
    return (wordStart ? 600 : 400) - Math.min(idx, 200)
  }
  // Subsequence ("prjplan" -> "Project plan").
  let ti = 0
  let gaps = 0
  for (const ch of q) {
    const found = t.indexOf(ch, ti)
    if (found === -1) return -1
    gaps += found - ti
    ti = found + 1
  }
  return Math.max(1, 200 - gaps)
}

/** Titles matching `query`, best first (ties: shorter, then alphabetical). */
export function rankTitles(query: string, titles: readonly string[], limit = 50): string[] {
  const seen = new Set<string>()
  const scored: { title: string; score: number }[] = []
  for (const title of titles) {
    if (!title || seen.has(title)) continue
    seen.add(title)
    const score = titleScore(query, title)
    if (score >= 0) scored.push({ title, score })
  }
  scored.sort((a, b) => b.score - a.score || a.title.length - b.title.length || a.title.localeCompare(b.title))
  return scored.slice(0, limit).map((s) => s.title)
}

/** True when `query` equals one of `titles` (accent/case-insensitive). */
export function hasExactTitle(query: string, titles: readonly string[]): boolean {
  const q = normalizeTitle(query).trim()
  return titles.some((t) => normalizeTitle(t).trim() === q)
}

/**
 * Replace the full title or heading, even when the caret is in the middle.
 * A following heading or alias keeps its original text and closing brackets.
 */
export function wikilinkInsertion(
  title: string,
  following: string,
  inHeading = false
): { insert: string; extraTo: number; cursor: number } {
  const escaped = escapeWikilinkPart(title)
  const suffix = /^(?:\\[^\r\n]|[^[\]\\\r\n])*\]\]/.exec(following)?.[0]
  if (suffix) {
    const delimiter = wikilinkDelimiter(suffix, inHeading ? '|' : '#|')
    if (delimiter !== -1) return { insert: escaped, extraTo: delimiter, cursor: escaped.length }
  }
  return { insert: escaped + ']]', extraTo: suffix?.length ?? 0, cursor: escaped.length + 2 }
}

const WIKI_TRIGGER_RE = /(?<!\\)(?:\\\\)*\[\[((?:\\[^\r\n]|[^[\]|#\\\r\n])*)(?:#((?:\\[^\r\n]|[^[\]|\\\r\n])*))?$/

/** Completion source for [[ and [[Note#. */
export function wikilinkCompletion(getTitles: () => TitleProvider | undefined, getHeadings?: HeadingProvider) {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    if (context.state.readOnly) return null
    const line = context.state.doc.lineAt(context.pos)
    const before = line.text.slice(0, context.pos - line.from)
    const match = WIKI_TRIGGER_RE.exec(before)
    if (!match) return null
    const inHeading = match[2] !== undefined
    const raw = inHeading ? match[2] : match[1]
    const query = unescapeWikilinkPart(raw)
    const from = context.pos - raw.length
    let names: readonly string[] | undefined
    try {
      if (inHeading) {
        const title = unescapeWikilinkPart(match[1]).trim()
        const currentText = context.state.doc.toString()
        names = title
          ? await getHeadings?.(title, currentText)
          : extractHeadings(currentText).map((heading) => heading.text)
      } else names = await getTitles()?.()
    } catch {
      return null
    }
    if (!names) return null
    const apply =
      (name: string) => (view: import('@codemirror/view').EditorView, _c: Completion, f: number, t: number) => {
        if (view.state.readOnly) return
        const following = view.state.sliceDoc(t, view.state.doc.lineAt(t).to)
        const ins = wikilinkInsertion(name, following, inHeading)
        view.dispatch({
          changes: { from: f, to: t + ins.extraTo, insert: ins.insert },
          selection: { anchor: f + ins.cursor },
          userEvent: 'input.complete'
        })
      }
    const options: Completion[] = rankTitles(query, names).map((name, idx) => ({
      label: name,
      type: 'text',
      boost: -idx,
      apply: apply(name)
    }))
    const trimmed = query.trim()
    if (!inHeading && trimmed !== '' && !hasExactTitle(trimmed, names)) {
      options.push({ label: "Create '" + trimmed + "'", type: 'text', boost: -10_000, apply: apply(trimmed) })
    }
    if (options.length === 0) return null
    return { from, options, filter: false }
  }
}
