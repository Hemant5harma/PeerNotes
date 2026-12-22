import {
  CANVAS_SCALE,
  FIRST_HEIGHT,
  MAX_HEIGHT,
  MAX_STROKE_TEXT,
  PAGE_WIDTH,
  parseDrawing,
  type Drawing
} from './model'

export const MAX_PNG_BYTES = 22 * 1024 * 1024
export const FALLBACK_SCALE = 1.5
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10]
const keyword = 'PeerNotes drawing\0'

function crc(bytes: Uint8Array) {
  let value = -1
  for (const byte of bytes) {
    value ^= byte
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
  }
  return (value ^ -1) >>> 0
}

function isPng(bytes: Uint8Array) {
  return bytes.length >= 45 && pngSignature.every((byte, index) => bytes[index] === byte)
}

export function drawingImageScale(width?: number, height?: number) {
  if (typeof height !== 'number' || !Number.isInteger(height)) return null
  const scale =
    width === PAGE_WIDTH * CANVAS_SCALE ? CANVAS_SCALE : width === PAGE_WIDTH * FALLBACK_SCALE ? FALLBACK_SCALE : null
  if (!scale) return null
  const pageHeight = Math.round(height / scale)
  return pageHeight >= FIRST_HEIGHT && pageHeight <= MAX_HEIGHT && Math.round(pageHeight * scale) === height
    ? scale
    : null
}

function pngScale(view: DataView) {
  return view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452
    ? drawingImageScale(view.getUint32(16), view.getUint32(20))
    : null
}

export function addDrawingChunk(png: Uint8Array, drawing: Drawing): Uint8Array | null {
  const data = keyword + JSON.stringify(drawing)
  const chunkSize = data.length + 12
  const end = png.length - 12
  if (!isPng(png)) throw new Error('Invalid drawing image')
  const header = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const scale = pngScale(header)
  if (
    !scale ||
    header.getUint32(20) !== Math.round(drawing.height * scale) ||
    !drawing.strokes.length ||
    data.length > MAX_STROKE_TEXT + keyword.length ||
    String.fromCharCode(...png.subarray(end + 4, end + 8)) !== 'IEND'
  )
    throw new Error('Invalid drawing image')
  if (png.length + chunkSize > MAX_PNG_BYTES) return null
  const out = new Uint8Array(png.length + chunkSize)
  out.set(png.subarray(0, end))
  const view = new DataView(out.buffer)
  view.setUint32(end, data.length)
  out.set([116, 69, 88, 116], end + 4) // tEXt
  for (let i = 0; i < data.length; i++) out[end + 8 + i] = data.charCodeAt(i)
  view.setUint32(end + 8 + data.length, crc(out.subarray(end + 4, end + 8 + data.length)))
  out.set(png.subarray(end), end + chunkSize)
  return out
}

export function readDrawingChunk(bytes: Uint8Array): Drawing | null {
  if (bytes.length > MAX_PNG_BYTES || !isPng(bytes)) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const scale = pngScale(view)
  if (!scale) return null
  let drawing: Drawing | null = null
  let pixels = false
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset)
    const type = view.getUint32(offset + 4)
    const start = offset + 8
    const end = start + length
    if (end + 4 > bytes.length) return null
    if (type === 0x49444154 && length > 0) pixels = true // IDAT
    if (type === 0x49454e44) {
      // IEND
      return pixels &&
        length === 0 &&
        end + 4 === bytes.length &&
        drawing &&
        Math.round(drawing.height * scale) === view.getUint32(20)
        ? drawing
        : null
    }
    if (
      type === 0x74455874 &&
      length >= keyword.length &&
      Array.from(keyword).every((char, i) => bytes[start + i] === char.charCodeAt(0))
    ) {
      if (
        drawing ||
        length > MAX_STROKE_TEXT + keyword.length ||
        crc(bytes.subarray(offset + 4, end)) !== view.getUint32(end)
      )
        return null
      let text = ''
      for (let i = start + keyword.length; i < end; i += 8192) {
        text += String.fromCharCode(...bytes.subarray(i, Math.min(i + 8192, end)))
      }
      drawing = parseDrawing(text)
      if (!drawing?.strokes.length) return null
    }
    offset = end + 4
  }
  return null
}
