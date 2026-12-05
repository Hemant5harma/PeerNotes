// Parsing and planning for incoming peernotes:// links, split out of
// deeplinks.ts. Pure (no React / native imports, like qr.ts) so
// test/deeplinks.test.mjs can unit-test it from Node; deeplinks.ts re-exports
// these and keeps the impure handling.
import { parseLinkQr } from './qr'

// `truncated`: the share text was cut to its first 20,000 characters by that rewrite.
export type DeepLink =
  | { kind: 'new' }
  | { kind: 'today' }
  | { kind: 'share'; text: string; truncated?: true }
  | { kind: 'link'; code: string }

export function parseDeepLink(url: string | null): DeepLink | null {
  if (url === null || !url.startsWith('peernotes://')) return null
  const code = parseLinkQr(url)
  if (code !== null) return { kind: 'link', code }
  const rest = url.slice('peernotes://'.length)
  const q = rest.indexOf('?')
  const host = (q === -1 ? rest : rest.slice(0, q)).replace(/\/+$/, '')
  const query = q === -1 ? '' : rest.slice(q + 1)
  if (host === 'new' || host === 'today') return { kind: host }
  if (host === 'share' && q !== -1) {
    const m = /(?:^|&)text=([^&]*)/.exec(query)
    if (m === null) return null
    let text: string
    try {
      text = decodeURIComponent(m[1].replace(/\+/g, '%20'))
    } catch {
      return null
    }
    if (text.trim() === '') return null
    return /(?:^|&)truncated=1(?:&|$)/.test(query) ? { kind: 'share', text, truncated: true } : { kind: 'share', text }
  }
  return null
}

/** First line, trimmed, at most 60 characters. */
export function shareNoteName(text: string): string {
  const first = text.split(/\r?\n/).find((l) => l.trim() !== '') ?? ''
  const name = first.trim().slice(0, 60).trim()
  return name === '' ? 'Shared note' : name
}

/** The start of a shared text shown in the confirmation dialog, with "…" when cut. */
export function sharePreview(text: string): string {
  return text.length > 120 ? text.slice(0, 120) + '…' : text
}

/**
 * Everything a peernotes://share link wants, decided up front and purely: the
 * note name, the full note text and the preview for the confirmation dialog
 * (which says so when the shared text was cut). deeplinks.ts only turns this
 * into a real note after the user confirms.
 */
export function planShare(text: string, truncated = false): { name: string; text: string; preview: string } {
  const preview = truncated
    ? `${sharePreview(text)}\n\nOnly the first 20,000 characters will be saved.`
    : sharePreview(text)
  return { name: shareNoteName(text), text, preview }
}

/**
 * peernotes://new and peernotes://today create a note, and any web page or app can
 * send them, so they ask first. A shortcut marker in an intent is untrusted.
 * (Share links always ask, through planShare / confirmShareText.)
 */
export function linkNeedsConfirm(link: DeepLink): link is Extract<DeepLink, { kind: 'new' | 'today' }> {
  return link.kind === 'new' || link.kind === 'today'
}
