/** @type {number[]} PNG-backed Windows icon sizes. */
export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

/** @type {Record<string, number>} PNG-backed macOS icon chunk types. */
export const ICNS_TYPES = { icp4: 16, icp5: 32, icp6: 64, ic07: 128, ic08: 256, ic09: 512, ic10: 1024 }

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

/**
 * Read dimensions from a PNG's first (IHDR) chunk, without decoding pixels.
 * @param {Buffer} buf
 * @returns {{width: number, height: number}}
 */
export function pngSize(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature')
  }
  if (buf.length < 33 || buf.readUInt32BE(8) !== 13 || buf.toString('latin1', 12, 16) !== 'IHDR') {
    throw new Error('Invalid or truncated PNG IHDR chunk')
  }
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  if (!width || !height || width > 0x7fffffff || height > 0x7fffffff) {
    throw new Error('Invalid PNG IHDR dimensions')
  }
  return { width, height }
}

/** @param {Buffer} png @param {number} size @param {string} label */
function checkSquare(png, size, label) {
  const actual = pngSize(png)
  if (actual.width !== size || actual.height !== size) {
    throw new Error(`${label}: PNG size mismatch (expected ${size}x${size}, got ${actual.width}x${actual.height})`)
  }
}

/**
 * Pack square PNGs into an ICO, in ascending size order.
 * @param {{size: number, png: Buffer}[]} entries
 * @returns {Buffer}
 */
export function writeIco(entries) {
  if (!entries.length || entries.length > 65535) throw new Error('ICO needs 1–65535 entries')
  const sorted = [...entries].sort((a, b) => a.size - b.size)
  const directory = Buffer.alloc(6 + sorted.length * 16)
  directory.writeUInt16LE(1, 2)
  directory.writeUInt16LE(sorted.length, 4)
  let offset = directory.length
  const seen = new Set()
  for (const [i, { size, png }] of sorted.entries()) {
    if (!Number.isInteger(size) || size < 1 || size > 256 || seen.has(size)) {
      throw new Error(`Invalid or duplicate ICO size: ${size}`)
    }
    seen.add(size)
    checkSquare(png, size, 'ICO')
    const pos = 6 + i * 16
    directory[pos] = directory[pos + 1] = size === 256 ? 0 : size
    directory.writeUInt16LE(1, pos + 4)
    directory.writeUInt16LE(32, pos + 6)
    directory.writeUInt32LE(png.length, pos + 8)
    directory.writeUInt32LE(offset, pos + 12)
    offset += png.length
  }
  return Buffer.concat([directory, ...sorted.map(({ png }) => png)])
}

/**
 * Read and validate a PNG-backed ICO directory and its image bounds.
 * @param {Buffer} buf
 * @returns {{size: number, png: Buffer}[]}
 */
export function readIco(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 6 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) {
    throw new Error('Invalid ICO header')
  }
  const count = buf.readUInt16LE(4)
  const directoryEnd = 6 + count * 16
  if (!count || directoryEnd > buf.length) throw new Error('Invalid or truncated ICO directory')
  const entries = []
  const ranges = []
  const seen = new Set()
  for (let i = 0; i < count; i++) {
    const pos = 6 + i * 16
    const size = buf[pos] || 256
    if (
      size !== (buf[pos + 1] || 256) ||
      seen.has(size) ||
      buf[pos + 2] !== 0 ||
      buf[pos + 3] !== 0 ||
      buf.readUInt16LE(pos + 4) !== 1 ||
      buf.readUInt16LE(pos + 6) !== 32
    ) {
      throw new Error(`Invalid ICO entry ${i}`)
    }
    seen.add(size)
    const length = buf.readUInt32LE(pos + 8)
    const start = buf.readUInt32LE(pos + 12)
    const end = start + length
    if (!length || start < directoryEnd || end > buf.length || ranges.some(([a, b]) => start < b && end > a)) {
      throw new Error(`ICO entry ${i} payload is out of bounds or overlaps`)
    }
    ranges.push([start, end])
    const png = buf.subarray(start, end)
    checkSquare(png, size, `ICO entry ${i}`)
    entries.push({ size, png })
  }
  return entries
}

/** @param {string} type @param {Buffer} png @returns {number} */
function icnsSize(type, png) {
  if (!/^[\x20-\x7e]{4}$/.test(type)) throw new Error(`Invalid ICNS chunk type: ${type}`)
  const { width, height } = pngSize(png)
  if (width !== height) throw new Error(`ICNS ${type}: PNG must be square`)
  if (Object.hasOwn(ICNS_TYPES, type)) checkSquare(png, ICNS_TYPES[type], `ICNS ${type}`)
  return width
}

/**
 * Pack PNG-backed ICNS chunks (lengths include each eight-byte header).
 * @param {{type: string, png: Buffer}[]} entries
 * @returns {Buffer}
 */
export function writeIcns(entries) {
  const chunks = entries.map(({ type, png }) => {
    icnsSize(type, png)
    const header = Buffer.alloc(8)
    header.write(type, 0, 4, 'ascii')
    header.writeUInt32BE(8 + png.length, 4)
    return Buffer.concat([header, png])
  })
  const header = Buffer.alloc(8)
  header.write('icns', 0, 4, 'ascii')
  header.writeUInt32BE(8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0), 4)
  return Buffer.concat([header, ...chunks])
}

/**
 * Read PNG-backed ICNS chunks and validate their lengths and dimensions.
 * @param {Buffer} buf
 * @returns {{type: string, size: number, png: Buffer}[]}
 */
export function readIcns(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8 || buf.toString('latin1', 0, 4) !== 'icns') {
    throw new Error('Invalid ICNS magic/header')
  }
  if (buf.readUInt32BE(4) !== buf.length) throw new Error('ICNS total length does not match buffer length')
  const entries = []
  let offset = 8
  while (offset < buf.length) {
    if (offset + 8 > buf.length) throw new Error('Truncated ICNS chunk header')
    const type = buf.toString('latin1', offset, offset + 4)
    const length = buf.readUInt32BE(offset + 4)
    if (length < 8 || offset + length > buf.length) throw new Error(`Invalid ICNS ${type} chunk bounds`)
    const png = buf.subarray(offset + 8, offset + length)
    entries.push({ type, size: icnsSize(type, png), png })
    offset += length
  }
  return entries
}
