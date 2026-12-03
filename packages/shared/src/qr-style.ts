// One look for every QR the apps show (space share, add device): dark modules
// on a white card in every theme, error-correction level H, and the PeerNotes
// tile in the centre. Level H rebuilds up to 30 % of the code; the logo and its
// white padding cover about 7 % of a version-3 code, so it always scans.
// The encoded value never changes here; see apps/mobile/src/qr.ts.

export const QR_ECL = 'H' as const

// Fixed on purpose: light-on-dark ("inverted") QR codes fail on many scanners.
export const QR_DARK = '#15191F'
export const QR_LIGHT = '#FFFFFF'

// Logo width as a share of the QR width, and the white padding around it as a
// share of the logo width.
export const QR_LOGO_RATIO = 0.22
export const QR_LOGO_PAD_RATIO = 0.12

// brand/peernotes-tile.svg, kept in sync by packages/shared/test/qr-style.test.mjs.
export const QR_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <rect width="1024" height="1024" rx="224" fill="#15191F"/>
  <g transform="translate(512 512) scale(1.15) translate(-512 -512)">
  <rect x="296" y="289" width="64" height="484" rx="32" fill="#45C4BB"/>
  <circle cx="523" cy="455" r="150" fill="none" stroke="#45C4BB" stroke-width="44"/>
  <circle cx="523" cy="305" r="54" fill="#45C4BB"/>
  <circle cx="673" cy="455" r="54" fill="#8591FF"/>
  <circle cx="523" cy="605" r="54" fill="#D9982B"/>
  </g>
</svg>
`

export const QR_LOGO_DATA_URL = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(QR_LOGO_SVG)

// Pixel sizes for a QR drawn `size` px wide.
export function qrLogoLayout(size: number): { logo: number; pad: number; box: number; radius: number } {
  const logo = Math.round(size * QR_LOGO_RATIO)
  const pad = Math.round(logo * QR_LOGO_PAD_RATIO)
  const box = logo + pad * 2
  return { logo, pad, box, radius: Math.round(box * 0.22) }
}
