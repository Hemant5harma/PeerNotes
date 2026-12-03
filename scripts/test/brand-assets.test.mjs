// Brand assets. Checks: Masters exist and are self-contained; Brand colours come from the
// palette; Regeneration produces the full set; Committed assets match the
// generator; Template hashes are absent. Container unit tests need no renderer.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import * as zlib from 'node:zlib'
import { ICO_SIZES, ICNS_TYPES, pngSize, writeIco, readIco, writeIcns, readIcns } from '../brand/containers.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const MASTERS = ['peernotes-mark.svg', 'peernotes-mark-dark.svg', 'peernotes-mark-mono.svg', 'peernotes-tile.svg']
const PNG_OUTPUTS = [
  ['apps/mobile/assets/icon.png', 1024],
  ['apps/mobile/assets/android-icon-foreground.png', 1024],
  ['apps/mobile/assets/android-icon-background.png', 1024],
  ['apps/mobile/assets/android-icon-monochrome.png', 1024],
  ['apps/mobile/assets/splash-icon.png', 1024],
  ['apps/mobile/assets/splash-icon-dark.png', 1024],
  ['apps/mobile/assets/favicon.png', 48],
  ['apps/desktop/build/icon.png', 512],
  ['apps/desktop/build/icon-1024.png', 1024],
  ['brand/peernotes-logo.png', 256]
]

// Expo template SHA-256 hashes recorded before replacement. Include prebuild
// splashscreen_logo.png files so old density variants cannot silently ship.
const TEMPLATE_HASHES = new Set([
  'fb139c2dee362ebf2070e23b96da6fc0d43f8492de38b8af1fd7223e19b5861d', // android-icon-background.png
  '9e3d0315a33c6799de601dd34cd8bf8cc3a8d16f3bf75592baec2ceb7240b391', // android-icon-foreground.png
  '6371fc2c12e33ad2215a86c281db3d682a81bebe7c957a842c13b8bf00cceb83', // android-icon-monochrome.png
  'a4e030697a7571b3e95d31860e4da55d2f98e5e861e2b55e414f45a8556828ba', // favicon.png
  '119462bb78eb240a65c869fc067ee599639b3cb5a41953f25c07b17d2a8c7e0f', // icon.png
  '5f4c0a732b6325bf4071d9124d2ae67e037cb24fcc9c482ef82bea742109a3b8', // splash-icon.png
  '721c895579cb08ec4c9a0fe7dadafe9a97c33ef758d3578ad5e8b540de59f974', // prebuild splashscreen_logo.png densities
  'f84b9b17a4a1c7d7dd840cd272c07a6c3fd66d5a9826b64bb53facb6f176bc24', // prebuild splashscreen_logo.png densities
  'e1c5250e339add5ed7849cb0859d052edb9781abb91db049e68ae3a4059247d7', // prebuild splashscreen_logo.png densities
  '23d97ccb41a821ee345b2c5bb0c9bdab730a751a9227925acbf0af021dc38a9b', // prebuild splashscreen_logo.png densities
  'be9fac5c4cda48c41dce592288c486524bba3e4ca7fa00c0a04a46928154b5bf' // prebuild splashscreen_logo.png densities
])

function read(relative) {
  const file = path.join(ROOT, relative)
  assert.ok(fs.existsSync(file), `missing: ${relative} (run npm run brand:generate)`)
  return fs.readFileSync(file)
}

function crc32Fallback(buf) {
  let crc = 0xffffffff
  for (const byte of buf) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const name = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4)
  const body = Buffer.concat([name, data])
  crc.writeUInt32BE((zlib.crc32 || crc32Fallback)(body))
  return Buffer.concat([length, body, crc])
}

function png(size) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // eight-bit RGBA; the other IHDR fields remain zero
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.alloc(size * (1 + size * 4)))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

for (const master of MASTERS) {
  test(`master ${master} is a self-contained square SVG`, () => {
    const svg = read(`brand/${master}`).toString('utf8').trim()
    const root = svg.match(/^<svg\b([^>]*)>[\s\S]*<\/svg>$/)
    assert.ok(root, `${master}: expected an SVG root element`)
    assert.match(root[1], /\bviewBox="0 0 1024 1024"/)
    // Check tag nesting too, rather than accepting a root substring alone.
    const stack = []
    for (const tag of svg.matchAll(/<(\/?)([\w:-]+)\b[^>]*?(\/?)>/g)) {
      if (tag[1]) assert.equal(stack.pop(), tag[2], `${master}: unbalanced SVG tags`)
      else if (!tag[3]) stack.push(tag[2])
    }
    assert.deepEqual(stack, [], `${master}: unclosed SVG tags`)
    // The standard XML namespace identifies SVG; it does not fetch a resource.
    const content = svg.replace(/\sxmlns="http:\/\/www\.w3\.org\/2000\/svg"/, '')
    assert.doesNotMatch(content, /href|url\s*\(|<image\b|<text\b|@import|http/i)
  })
}

test('brand colours come from the palette or the documented mono allow-list', () => {
  const palette = new Set(
    read('packages/shared/src/palette.ts')
      .toString('utf8')
      .match(/#[\da-f]{6}\b/gi)
      .map((c) => c.toLowerCase())
  )
  const readme = read('brand/README.md').toString('utf8')
  assert.match(readme, /only brand-only colour is mono `#000000`/i)
  for (const master of MASTERS) {
    const colours =
      read(`brand/${master}`)
        .toString('utf8')
        .match(/#[\da-f]{6}\b/gi) || []
    assert.ok(colours.length, `${master}: no colour literals found`)
    for (const colour of colours) {
      assert.ok(
        palette.has(colour.toLowerCase()) || colour.toLowerCase() === '#000000',
        `${master}: colour ${colour} is outside the palette`
      )
    }
  }
})

for (const [file, size] of PNG_OUTPUTS) {
  test(`derived PNG ${file} is ${size}x${size}`, () => {
    assert.deepEqual(pngSize(read(file)), { width: size, height: size })
  })
}

test('derived ICO contains exactly the D5 Windows sizes', () => {
  assert.deepEqual(
    readIco(read('apps/desktop/build/icon.ico')).map((entry) => entry.size),
    ICO_SIZES
  )
})

test('derived ICNS contains exactly the D5 macOS types and sizes', () => {
  const entries = readIcns(read('apps/desktop/build/icon.icns'))
  assert.equal(entries.length, Object.keys(ICNS_TYPES).length)
  assert.deepEqual(entries.map(({ type, size }) => [type, size]).sort(), Object.entries(ICNS_TYPES).sort())
})

test('PNG IHDR reader reads sizes and rejects malformed headers', () => {
  assert.deepEqual(pngSize(png(24)), { width: 24, height: 24 })
  assert.equal(crc32Fallback(Buffer.from('123456789')), 0xcbf43926)
  if (zlib.crc32) assert.equal(crc32Fallback(png(16)), zlib.crc32(png(16)))
  const badMagic = png(16)
  badMagic[0] = 0
  assert.throws(() => pngSize(badMagic), /PNG signature/)
  for (const length of [0, 7, 8, 16, 32]) assert.throws(() => pngSize(png(16).subarray(0, length)), /PNG/)
  const badIhdr = png(16)
  badIhdr.write('IDAT', 12)
  assert.throws(() => pngSize(badIhdr), /IHDR/)
  const highBitIhdr = png(16)
  highBitIhdr[12] |= 0x80
  assert.throws(() => pngSize(highBitIhdr), /IHDR/)
  const badLength = png(16)
  badLength.writeUInt32BE(12, 8)
  assert.throws(() => pngSize(badLength), /IHDR/)
  const zero = png(16)
  zero.writeUInt32BE(0, 16)
  assert.throws(() => pngSize(zero), /dimensions/)
})

test('ICO round-trip preserves PNGs, sorts sizes, and encodes 256 as zero', () => {
  const entries = [...ICO_SIZES].reverse().map((size) => ({ size, png: png(size) }))
  const buf = writeIco(entries)
  const result = readIco(buf)
  assert.deepEqual(
    result.map((entry) => entry.size),
    ICO_SIZES
  )
  for (const entry of result) assert.deepEqual(entry.png, entries.find((e) => e.size === entry.size).png)
  assert.equal(buf[6 + (ICO_SIZES.length - 1) * 16], 0)
  assert.equal(buf[7 + (ICO_SIZES.length - 1) * 16], 0)
  assert.deepEqual(
    entries.map((entry) => entry.size),
    [...ICO_SIZES].reverse()
  )
})

test('ICO rejects bad magic, truncation, bounds, non-PNGs and size mismatches', () => {
  const valid = writeIco([{ size: 16, png: png(16) }])
  const badMagic = Buffer.from(valid)
  badMagic.writeUInt16LE(2, 2)
  assert.throws(() => readIco(badMagic), /ICO header/)
  for (const length of [0, 5, 21, valid.length - 1]) assert.throws(() => readIco(valid.subarray(0, length)), /ICO/)
  const badOffset = Buffer.from(valid)
  badOffset.writeUInt32LE(0, 18)
  assert.throws(() => readIco(badOffset), /bounds/)
  const nonPng = Buffer.from(valid)
  nonPng[22] = 0
  assert.throws(() => readIco(nonPng), /PNG signature/)
  const mismatch = Buffer.from(valid)
  mismatch[6] = mismatch[7] = 32
  assert.throws(() => readIco(mismatch), /size mismatch/)
  assert.throws(() => writeIco([{ size: 32, png: png(16) }]), /size mismatch/)
  assert.throws(() => writeIco([{ size: 512, png: png(512) }]), /ICO size/)
  assert.throws(() => writeIco([]), /ICO needs/)
})

test('ICNS round-trip preserves all PNG-backed types and sizes', () => {
  const entries = Object.entries(ICNS_TYPES).map(([type, size]) => ({ type, png: png(size) }))
  const buf = writeIcns(entries)
  assert.equal(buf.readUInt32BE(4), buf.length)
  const result = readIcns(buf)
  assert.deepEqual(
    result.map(({ type, size }) => [type, size]),
    Object.entries(ICNS_TYPES)
  )
  for (const [index, entry] of result.entries()) assert.deepEqual(entry.png, entries[index].png)
})

test('ICNS rejects bad magic, truncation, chunk bounds and size mismatches', () => {
  const valid = writeIcns([{ type: 'icp4', png: png(16) }])
  const badMagic = Buffer.from(valid)
  badMagic.write('nope', 0)
  assert.throws(() => readIcns(badMagic), /ICNS magic/)
  const highBitMagic = Buffer.from(valid)
  highBitMagic[0] |= 0x80
  assert.throws(() => readIcns(highBitMagic), /ICNS magic/)
  for (const length of [0, 7, valid.length - 1]) assert.throws(() => readIcns(valid.subarray(0, length)), /ICNS/)
  const shortHeader = Buffer.from(valid.subarray(0, 12))
  shortHeader.writeUInt32BE(shortHeader.length, 4)
  assert.throws(() => readIcns(shortHeader), /chunk header/)
  for (const length of [0, 7, valid.length]) {
    const badBounds = Buffer.from(valid)
    badBounds.writeUInt32BE(length, 12)
    assert.throws(() => readIcns(badBounds), /chunk bounds/)
  }
  const nonPng = Buffer.from(valid)
  nonPng[16] = 0
  assert.throws(() => readIcns(nonPng), /PNG signature/)
  const mismatch = Buffer.from(valid)
  mismatch.write('icp5', 8)
  assert.throws(() => readIcns(mismatch), /size mismatch/)
  assert.throws(() => writeIcns([{ type: 'icp5', png: png(16) }]), /size mismatch/)
  assert.throws(() => writeIcns([{ type: 'bad', png: png(16) }]), /chunk type/)
})

test('tracked images contain no recorded Expo template artwork', () => {
  const result = spawnSync('git', ['ls-files', '-z', '*.png', '*.ico', '*.icns'], { cwd: ROOT, encoding: 'utf8' })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  const matches = result.stdout
    .split('\0')
    .filter(Boolean)
    .filter((file) => {
      const hash = createHash('sha256').update(read(file)).digest('hex')
      return TEMPLATE_HASHES.has(hash)
    })
  assert.deepEqual(matches, [], `Expo template artwork remains: ${matches.join(', ')}`)
})
