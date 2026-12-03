// `[[` note-title autocomplete. Ranking and the insertion
// edit are pure (test/wikilink.test.mjs); `wikilinkCompletion()` is the
// CodeMirror glue.

import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'

export type TitleProvider = () => Promise<readonly string[]> | readonly string[]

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
 * The edit that completes a link: replace `[from, to)` (the typed query) with
 * `title]]`, also swallowing an existing `]]` right after the caret (auto-closed
 * brackets). Returns the new text for the range, how many extra chars after
 * `to` to replace and the caret offset.
 */
export function wikilinkInsertion(
  title: string,
  following: string
): { insert: string; extraTo: number; cursor: number } {
  const hasClose = following.startsWith(']]')
  return { insert: `${title}]]`, extraTo: hasClose ? 2 : 0, cursor: title.length + 2 }
}

const WIKI_TRIGGER_RE = /\[\[([^\[\]|#\n]*)$/

/** Completion source for `[[`. `getTitles` is read on every trigger. */
export function wikilinkCompletion(getTitles: () => TitleProvider | undefined) {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const line = context.state.doc.lineAt(context.pos)
    const before = line.text.slice(0, context.pos - line.from)
    const m = WIKI_TRIGGER_RE.exec(before)
    if (!m) return null
    const provider = getTitles()
    if (!provider) return null
    let titles: readonly string[]
    try {
      titles = await provider()
    } catch {
      return null
    }
    const query = m[1]
    const from = line.from + before.length - query.length
    const apply =
      (title: string) => (view: import('@codemirror/view').EditorView, _c: Completion, f: number, t: number) => {
        const following = view.state.sliceDoc(t, t + 2)
        const ins = wikilinkInsertion(title, following)
        view.dispatch({
          changes: { from: f, to: t + ins.extraTo, insert: ins.insert },
          selection: { anchor: f + ins.cursor },
          userEvent: 'input.complete'
        })
      }
    const options: Completion[] = rankTitles(query, titles).map((title, idx) => ({
      label: title,
      type: 'text',
      boost: -idx,
      apply: apply(title)
    }))
    const trimmed = query.trim()
    if (trimmed !== '' && !hasExactTitle(trimmed, titles)) {
      options.push({ label: `Create '${trimmed}'`, type: 'text', boost: -10_000, apply: apply(trimmed) })
    }
    if (options.length === 0) return null
    return { from, options, filter: false }
  }
}
