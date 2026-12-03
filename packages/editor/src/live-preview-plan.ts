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
  if (open === 0 || !src.endsWith(']]') || src.length < open + 3) return []
  const bar = src.indexOf('|', open)
  const closeAt = src.length - 2
  if (bar === -1) {
    return [
      { from: base, to: base + open },
      { from: base + closeAt, to: base + src.length }
    ]
  }
  if (bar + 1 === closeAt) {
    // `[[target|]]` - empty alias, keep the target visible.
    return [
      { from: base, to: base + open },
      { from: base + bar, to: base + src.length }
    ]
  }
  return [
    { from: base, to: base + bar + 1 },
    { from: base + closeAt, to: base + src.length }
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

const WIKILINK_G = /!?\[\[([^[\]|]+)(?:\|[^[\]|]*)?\]\]/g
const MD_LINK_G = /\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g
const BARE_URL_G = /https?:\/\/[^\s<>)\]]+/g

function find(re: RegExp, line: string, offset: number): RegExpExecArray | null {
  re.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(line))) {
    if (offset >= m.index && offset <= m.index + m[0].length) return m
    if (m[0].length === 0) re.lastIndex++
  }
  return null
}

/**
 * The link under `offset` (a position within `line`), or null. Recognizes
 * `[[target|alias]]` / `![[target]]` wikilinks, `[text](url)` Markdown links
 * and bare http(s) URLs, in that priority order.
 */
export function linkAtOffset(line: string, offset: number): LinkTarget | null {
  const wiki = find(WIKILINK_G, line, offset)
  if (wiki) return { kind: 'wikilink', target: wiki[1].trim() }
  const md = find(MD_LINK_G, line, offset)
  if (md) return { kind: 'external', href: md[1] }
  const bare = find(BARE_URL_G, line, offset)
  if (bare) return { kind: 'external', href: bare[0] }
  return null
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
