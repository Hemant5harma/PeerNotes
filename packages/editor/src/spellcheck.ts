// Spell-check helpers for PeerNotes.
//
// Provides the content-attribute toggle (`spellCheckExtension`) and the
// ranges that should be skipped by the browser's spell checker (code, URLs,
// wikilinks, tags, front matter and math). The skip logic is pure so it can
// be unit-tested headless; the ViewPlugin only maps those ranges onto
// `spellcheck="false"` mark decorations over the visible viewport.

import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { type EditorState, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { frontMatterEnd, FRONT_MATTER_RE } from './live-preview-scan.ts'

/** A half-open `[from, to)` document span. */
interface Span {
  from: number
  to: number
}

/**
 * Content attributes applied to `.cm-content` when spell checking is on or off.
 * These are the values Chromium / WebKit expect: `'true'` / `'false'` for
 * `spellcheck`, `'on'` / `'off'` for `autocorrect`, and `'sentences'` /
 * `'off'` for `autocapitalize`.
 */
export function spellCheckAttributes(on: boolean): {
  spellcheck: 'true' | 'false'
  autocorrect: 'on' | 'off'
  autocapitalize: 'sentences' | 'off'
} {
  return on
    ? { spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences' }
    : { spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }
}

/**
 * Editor extension that toggles the contenteditable spell-check attributes
 * and, when on, the `spellcheck="false"` skip decorations over URLs, code,
 * wikilinks, tags, math and front matter. Hosts wrap this in a `Compartment`
 * to change the value at runtime (see `Editor.setSpellCheck`).
 */
export function spellCheckExtension(on: boolean): Extension {
  return [EditorView.contentAttributes.of(spellCheckAttributes(on)), ...(on ? [spellSkipPlugin()] : [])]
}

// Mirrors `WIKILINK_RE` / `TAG_RE` in `live-preview-scan.ts` and `markdown.ts`.
const WIKILINK_G = /!?\[\[([^\[\]|]+)(?:\|[^\[\]|]*)?\]\]/g
const TAG_G = /#([\p{L}\p{N}_/-]+)/gu
const TAG_WORD_RE = /[\p{L}_]/u

const BLOCK_MATH_RE = /^\$\$[\s\S]*?^\$\$\s*$/gm

/**
 * Collect all wikilink / embed spans (`[[...]]` / `![[...]]`) in `text`.
 * Mirrors the wikilink scanner in `live-preview-scan.ts`.
 */
function scanWikilinks(text: string): Span[] {
  const out: Span[] = []
  WIKILINK_G.lastIndex = 0
  for (const m of text.matchAll(WIKILINK_G)) {
    const index = m.index ?? 0
    out.push({ from: index, to: index + m[0].length })
  }
  return out
}

/**
 * Collect all `#tag` spans in `text`.
 * Mirrors the tag scanner in `live-preview-scan.ts` / `markdown.ts`.
 */
function scanTags(text: string): Span[] {
  const out: Span[] = []
  TAG_G.lastIndex = 0
  for (const m of text.matchAll(TAG_G)) {
    const index = m.index ?? 0
    const prev = text[index - 1] ?? ''
    if (prev !== '' && prev !== ' ' && prev !== '\t' && prev !== '\n' && prev !== '(') continue
    const tag = m[1] ?? ''
    if (!TAG_WORD_RE.test(tag)) continue
    out.push({ from: index, to: index + m[0].length })
  }
  return out
}

/** `$...$` and paragraph `$$...$$` math (display math inside blocks is handled by {@link scanBlockMath}). */
function scanInlineMath(text: string): Span[] {
  const out: Span[] = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') {
      i++
      continue
    }
    if (text[i] !== '$') continue
    const double = text[i + 1] === '$'
    const start = i
    const pos = start + (double ? 2 : 1)
    const next = text[pos]
    if (next === ' ' || next === '\t' || next === '\n' || next === '\r' || (!double && /\d/.test(next ?? ''))) continue

    let close = -1
    for (let p = pos; p < text.length; p++) {
      if (text[p] === '\\') {
        p++
        continue
      }
      if (text[p] !== '$') continue
      if (double && text[p + 1] !== '$') continue
      const before = text[p - 1]
      if (before === ' ' || before === '\t' || before === '\n' || (before === '$' && !double)) continue
      close = p
      break
    }
    if (close === -1) continue
    const end = double ? close + 2 : close + 1
    out.push({ from: start, to: end })
    i = end - 1
  }
  return out
}

function scanBlockMath(text: string): Span[] {
  const out: Span[] = []
  BLOCK_MATH_RE.lastIndex = 0
  for (const m of text.matchAll(BLOCK_MATH_RE)) {
    const index = m.index ?? 0
    out.push({ from: index, to: index + m[0].length })
  }
  return out
}

/** Merge `[from, to)` spans into a sorted, non-overlapping list. */
function mergeSpans(spans: Span[]): Span[] {
  if (spans.length <= 1) return spans.slice()
  const sorted = spans.slice().sort((a, b) => a.from - b.from || a.to - b.to)
  const out: Span[] = []
  let current = sorted[0]
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i]
    if (next.from <= current.to) {
      if (next.to > current.to) current = { from: current.from, to: next.to }
    } else {
      out.push(current)
      current = next
    }
  }
  out.push(current)
  return out
}

/**
 * Pure function returning the ranges that should not be spell-checked.
 *
 * Covers:
 *   - `FencedCode`, `CodeBlock` and `InlineCode` syntax nodes
 *   - `URL` and `Autolink` syntax nodes
 *   - `[[wikilink]]` and `![[embed]]` spans
 *   - `#tag` spans
 *   - YAML front matter at the top of the note
 *   - inline `$...$` and block `$$...$$` math
 *
 * The result is sorted, merged and contains no overlapping ranges.
 */
export function spellSkipRanges(state: EditorState): { from: number; to: number }[] {
  const doc = state.doc
  // Keep typing responsive: don't wait long for the syntax tree; fall back to
  // the current (possibly partial) tree if parsing is not finished yet.
  ensureSyntaxTree(state, doc.length, 50)

  const tree = syntaxTree(state)
  const text = doc.toString()
  const spans: Span[] = []

  tree.iterate({
    enter: (ref) => {
      const name = ref.name
      if (
        name === 'FencedCode' ||
        name === 'CodeBlock' ||
        name === 'InlineCode' ||
        name === 'URL' ||
        name === 'Autolink'
      ) {
        spans.push({ from: ref.from, to: ref.to })
      }
    }
  })

  const fmNode = tree.topNode.getChild('FrontMatter')
  if (fmNode) {
    spans.push({ from: fmNode.from, to: fmNode.to })
  } else if (doc.lines >= 1) {
    const firstLine = doc.line(1)
    if (FRONT_MATTER_RE.test(firstLine.text)) {
      const end = frontMatterEnd(text, firstLine.to + 1)
      if (end !== -1) spans.push({ from: 0, to: end })
    }
  }

  spans.push(...scanInlineMath(text))
  spans.push(...scanBlockMath(text))
  spans.push(...scanWikilinks(text))
  spans.push(...scanTags(text))

  return mergeSpans(spans)
}

const skipMark = Decoration.mark({ attributes: { spellcheck: 'false' } })

function buildSkipDecorations(state: EditorState, visible: readonly { from: number; to: number }[]): DecorationSet {
  const all = spellSkipRanges(state)
  const ranges: Range<Decoration>[] = []
  let i = 0
  for (const v of visible) {
    while (i < all.length && all[i].to <= v.from) i++
    for (let j = i; j < all.length && all[j].from < v.to; j++) {
      const from = Math.max(all[j].from, v.from)
      const to = Math.min(all[j].to, v.to)
      if (to > from) ranges.push(skipMark.range(from, to))
    }
  }
  return Decoration.set(ranges)
}

class SpellSkipPluginClass {
  decorations: DecorationSet

  constructor(view: EditorView) {
    this.decorations = buildSkipDecorations(view.state, view.visibleRanges)
  }

  update(update: ViewUpdate): void {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = buildSkipDecorations(update.state, update.view.visibleRanges)
    } else {
      this.decorations = this.decorations.map(update.changes)
    }
  }
}

/**
 * ViewPlugin that paints `spellcheck="false"` over the skip ranges inside the
 * visible viewport. Rebuilds on document changes, viewport changes and syntax
 * tree changes.
 */
export function spellSkipPlugin(): Extension {
  return ViewPlugin.fromClass(SpellSkipPluginClass, {
    decorations: (plugin) => plugin.decorations
  })
}
