// Parsing of the QR codes PeerNotes shows. Pure (no React / native imports) so it can be unit-tested.

/** Every PeerNotes QR is `peernotes://link?c=12345678`. */
export const LINK_QR_PREFIX = 'peernotes://link?c='

/** Returns the 8-digit code from a PeerNotes QR or code link, or null for anything else. */
export function parseLinkQr(data: string): string | null {
  if (!data.startsWith(LINK_QR_PREFIX)) return null
  const digits = data.slice(LINK_QR_PREFIX.length).replace(/\D/g, '')
  return digits.length === 8 ? digits : null
}
