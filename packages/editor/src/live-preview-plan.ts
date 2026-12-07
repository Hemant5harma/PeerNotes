import type { SyntaxNode, Tree } from '@lezer/common'
import { wikilinkDelimiter } from '../../shared/src/note-info.ts'
import { previewLink, type PreviewReferences } from './markdown.ts'
import { nodeSource, parseLiveMarkdown, type ReadSource } from './live-preview-scan.ts'

// Pure helpers for the Obsidian-style live preview (marker hiding, link
// hit-testing, task toggling). Like live-preview-scan.ts this module is
// CodeMirror-free and DOM-free so Node tests (test/plan.test.mjs) can run it
// directly.
//
// The rule these helpers implement is Obsidian's: a syntax *construct* (an
// emphasis span, a link, a heading line, ...) shows its raw markers while the
// selection touches the construct, and hides them otherwise. "Touches" is
// inclusive at both ends, so a caret sitting right before or after a construct
// reveals it, and a caret can never sit inside a hidden range.

/** A half-open `[from, to)` document span. */
export interface Span {
  from: number
  to: number
}

/**
 * A construct plus the marker spans that hide when the selection does not
 * touch `[from, to]`.
 */
export interface MarkerGroup extends Span {
  markers: readonly Span[]
}

/** True when any selection range intersects `[from, to]` (inclusive ends). */
export function selectionTouches(selection: readonly Span[], from: number, to: number): boolean {
  for (const range of selection) {
    if (range.from <= to && range.to >= from) return true
  }
  return false
}

/**
 * The marker spans to hide for `groups` given the current `selection`.
 * Groups the selection touches contribute nothing (their markers stay raw);
 * empty markers are dropped.
 */
export function hiddenSpans(groups: readonly MarkerGroup[], selection: readonly Span[]): Span[] {
  const out: Span[] = []
  for (const group of groups) {
    if (selectionTouches(selection, group.from, group.to)) continue
    for (const marker of group.markers) {
      if (marker.to > marker.from) out.push({ from: marker.from, to: marker.to })
    }
  }
  return out
}

/**
 * Marker spans of a scanned wikilink / embed source such as `[[a|b]]` or
 * `![[a]]` (the exact text of a `peernotes-wikilink` / `peernotes-embed`
 * scan span), as absolute offsets (`base` = offset of the source's first
 * char). Hides everything except the visible label: the alias when present
 * and non-empty, else the target. Returns [] for text that is not a wikilink.
 */
export function wikilinkMarkers(src: string, base: number): Span[] {
  const open = src.startsWith('![[') ? 3 : src.startsWith('[[') ? 2 : 0
  if (!open || !src.endsWith(']]')) return []
  const close = src.length - 2
  const inner = src.slice(open, close)
  const delimiter = wikilinkDelimiter(inner, '|')
  const bar = delimiter < 0 ? -1 : open + delimiter
  const target = src.slice(open, bar < 0 ? close : bar)
  const alias = bar < 0 ? '' : src.slice(bar + 1, close)
  const trimmed = target.trim()
  if (!trimmed) return []
  const heading = wikilinkDelimiter(trimmed, '#')
  const page = open === 2 && heading > 0 ? trimmed.slice(0, heading) : trimmed
  const label = alias.trim() || page
  const labelFrom = alias.trim()
    ? bar + 1 + alias.length - alias.trimStart().length
    : open + target.length - target.trimStart().length
  const escapes = Array.from(label.matchAll(/\\[\\|#[\]]/g), ({ index }) => ({
    from: base + labelFrom + index,
    to: base + labelFrom + index + 1
  }))
  return [
    { from: base, to: base + labelFrom },
    ...escapes,
    { from: base + labelFrom + label.length, to: base + src.length }
  ]
}

/** Marker spans (the two `==` pairs) of a scanned `==highlight==` span. */
export function highlightMarkers(span: Span): Span[] {
  if (span.to - span.from < 5) return []
  return [
    { from: span.from, to: span.from + 2 },
    { from: span.to - 2, to: span.to }
  ]
}

/** What a Ctrl/Cmd+click on a line offset should open. */
export type LinkTarget = { kind: 'external'; href: string } | { kind: 'wikilink'; target: string }

export function parsedLink(node: SyntaxNode, read: ReadSource, references: PreviewReferences): LinkTarget | null {
  if (node.name === 'WikiLink' || node.name === 'Embed') {
    const inner = nodeSource(node, read).slice(node.name === 'Embed' ? 3 : 2, -2)
    const bar = wikilinkDelimiter(inner, '|')
    const target = (bar < 0 ? inner : inner.slice(0, bar)).trim()
    return { kind: 'wikilink', target }
  }
  if (node.name !== 'Link' && node.name !== 'Autolink' && node.name !== 'URL') return null
  if (node.name === 'URL' && ['Link', 'Image', 'Autolink', 'LinkReference'].includes(node.parent?.name ?? ''))
    return null
  const href = previewLink(nodeSource(node, read), references)
  return href === null ? null : { kind: 'external', href }
}

export function linkAtPosition(
  tree: Tree,
  read: ReadSource,
  references: PreviewReferences,
  offset: number
): LinkTarget | null {
  if (offset < 0 || offset > tree.length) return null
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(offset, side)
    while (node && node.name !== 'Image' && node.name !== 'LinkReference') {
      const link = parsedLink(node, read, references)
      if (link) return link
      node = node.parent
    }
  }
  return null
}

export function linkAtOffset(text: string, offset: number): LinkTarget | null {
  const { tree, references } = parseLiveMarkdown(text)
  return linkAtPosition(tree, (from, to) => text.slice(from, to), references, offset)
}

/**
 * The replacement for a task checkbox `[ ]` / `[x]` when toggled; null when
 * `box` is not a 3-char checkbox.
 */
export function toggledTaskBox(box: string): string | null {
  if (box === '[ ]') return '[x]'
  if (box === '[x]' || box === '[X]') return '[ ]'
  return null
}

const ATTACHMENT_RE = /^attachment:[0-9a-f]{64}$/i

/** True for image URLs the live preview renders inline (http(s) / data:image / attachment:<hash>). */
export function isPreviewableImageUrl(url: string): boolean {
  return /^(?:https?:\/\/|data:image\/)/i.test(url) || ATTACHMENT_RE.test(url)
}

/** True for `attachment:<64-hex>` references stored in the space. */
export function isAttachmentUrl(url: string): boolean {
  return ATTACHMENT_RE.test(url)
}
