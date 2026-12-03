// Pure helpers for the Obsidian-style `![alt|W](url)` / `![alt|WxH](url)` size
// suffix. DOM-free and CodeMirror-free so Node tests can drive them directly.

/** Parsed size from an image alt suffix, or null when no valid size is set. */
export interface ImageSize {
  width: number
  height?: number
}

const SIZE_SUFFIX_RE = /\|(\d{1,5})(?:x(\d{1,5}))?$/
const MAX_SIZE = 10000
const MIN_SIZE = 0

/**
 * Parse an Obsidian-style size suffix from `alt`.
 *
 * Matches `|W` or `|WxH` at the end of the alt text, where W and H are 1-5
 * digits. `0`, values over 10000, and non-numeric tails are ignored and the
 * whole text is kept.
 *
 * Returns `{ text, size }` where `text` is the alt text with a valid suffix
 * removed, and `size` is `{ width }` or `{ width, height }` (or null).
 */
export function parseImageAlt(alt: string): { text: string; size: ImageSize | null } {
  const m = SIZE_SUFFIX_RE.exec(alt)
  if (!m) return { text: alt, size: null }
  const width = Number.parseInt(m[1] ?? '0', 10)
  const heightRaw = m[2]
  const height = heightRaw !== undefined ? Number.parseInt(heightRaw, 10) : undefined
  if (width <= MIN_SIZE || width > MAX_SIZE || (height !== undefined && (height <= MIN_SIZE || height > MAX_SIZE))) {
    return { text: alt, size: null }
  }
  const text = alt.slice(0, m.index)
  return { text, size: height !== undefined ? { width, height } : { width } }
}

/**
 * Build an alt string for the given stripped text and size.
 *
 * - `size: null` strips a valid suffix (leaving non-size `|…` untouched).
 * - A non-size `|…` in the existing alt keeps that text; the size is appended
 *   so existing user text is never overwritten.
 */
export function formatImageAlt(text: string, size: ImageSize | null): string {
  const parsed = parseImageAlt(text)
  if (size === null) {
    // Strip only a valid suffix; leave non-size pipes alone.
    return parsed.size !== null ? parsed.text : text
  }
  const base = parsed.size !== null ? parsed.text : text
  const suffix = size.height !== undefined ? `|${size.width}x${size.height}` : `|${size.width}`
  return base + suffix
}

/** Clamp a number to `[min, max]`. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
