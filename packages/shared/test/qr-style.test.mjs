// Shared QR look: QR codes show the PeerNotes logo and scan in every theme.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  QR_ECL,
  QR_DARK,
  QR_LIGHT,
  QR_LOGO_RATIO,
  QR_LOGO_PAD_RATIO,
  QR_LOGO_SVG,
  QR_LOGO_DATA_URL,
  qrLogoLayout
} from '../src/qr-style.ts'
import { contrastRatio } from '../src/palette.ts'

assert.equal(QR_ECL, 'H')
assert.equal(QR_DARK, '#15191F')
assert.equal(QR_LIGHT, '#FFFFFF')
assert.ok(contrastRatio(QR_DARK, QR_LIGHT) >= 15, 'modules must be dark on light')

// The logo stays well inside what level H can rebuild (30 %).
assert.ok(QR_LOGO_RATIO > 0 && QR_LOGO_RATIO <= 0.25)
const covered = (QR_LOGO_RATIO * (1 + 2 * QR_LOGO_PAD_RATIO)) ** 2
assert.ok(covered < 0.1, `logo box covers ${(covered * 100).toFixed(1)} % of the QR`)

// The embedded logo is exactly the brand tile.
const tile = fs.readFileSync(new URL('../../../brand/peernotes-tile.svg', import.meta.url), 'utf8')
assert.equal(QR_LOGO_SVG.replace(/\r\n/g, '\n').trim(), tile.replace(/\r\n/g, '\n').trim())
assert.equal(decodeURIComponent(QR_LOGO_DATA_URL.split(',')[1]), QR_LOGO_SVG)

assert.deepEqual(qrLogoLayout(240), { logo: 53, pad: 6, box: 65, radius: 14 })
assert.ok(qrLogoLayout(220).box / 220 <= 0.3)

console.log('qr-style.test: ok')
