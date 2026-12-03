// OS URLs are forwarded by the main process. A code link
// (peernotes://link?c=12345678) prefills the Join dialog. Pure for plain-Node tests.

/** Returns the 8-digit code from a code link, or null for any other URL. */
export function parseJoinLink(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const match = /^peernotes:\/\/link\/?(?:\?(.*))?$/i.exec(url.trim())
  if (!match) return null
  const code = new URLSearchParams(match[1]).get('c')
  return code && /^\d{8}$/.test(code) ? code : null
}
