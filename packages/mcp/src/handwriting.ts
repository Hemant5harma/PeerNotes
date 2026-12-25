import { crc32, deflateSync } from 'node:zlib'
import {
  PAGE_WIDTH as W,
  PAGE_HEIGHT as H,
  originalInk,
  papers,
  type Paper,
  type Stroke
} from '../../shared/src/ink.ts'

type Mark = Pick<Stroke, 'points' | 'width' | 'marker' | 'color'>
type Snapshot = { pageNumber: number; pageCount: number; paper: Paper; strokes: Mark[] }
export type PageImage = { pageNumber: number; pageCount: number; data: string }

// RGB scanlines with PNG filter 0. Emit no source strings or optional metadata.
const stride = W * 3 + 1
const rgb = (hex: string) => Buffer.from(hex.slice(1), 'hex')
const pens = originalInk.pens.map(rgb)
const guide = rgb(originalInk.guides)
const blank = Buffer.concat([Buffer.of(0), Buffer.alloc(W * 3, rgb(originalInk.paper))])

function chunk(name: string, bytes: Buffer) {
  const out = Buffer.alloc(12 + bytes.length)
  out.writeUInt32BE(bytes.length, 0)
  out.write(name, 4, 'ascii')
  bytes.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
  return out
}

function png(pixels: Buffer) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(W)
  header.writeUInt32BE(H, 4)
  header[8] = 8
  header[9] = 2
  // Leave space for base64 and JSON in the 4 MiB local transport envelope.
  const compressed = deflateSync(pixels, { level: 1, maxOutputLength: 2560 * 1024 })
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0))
  ]).toString('base64')
}

function paper(kind: Paper) {
  const pixels = Buffer.alloc(stride * H, blank)
  if (kind === 'plain') return pixels
  for (let y = 48; y < H; y += 48) {
    const start = y * stride + 1
    if (kind === 'dotted') {
      for (let x = 32; x < W; x += 48) {
        const at = start + x * 3
        pixels.fill(guide, at, at + 6)
        pixels.fill(guide, at + stride, at + stride + 6)
      }
    } else pixels.fill(guide, start, start + 3 * W)
  }
  if (kind === 'grid') {
    for (let x = 32; x < W; x += 48) for (let y = 0; y < H; y++) guide.copy(pixels, y * stride + 1 + x * 3)
  }
  return pixels
}

// InkBook has validated the pen records. Check the projected work before allocating
// the page: a few long zigzags can cost more than thousands of short pen samples.
function check(value: unknown): asserts value is Snapshot {
  const { pageNumber, pageCount, paper, strokes } = value as Snapshot
  if (
    !Number.isSafeInteger(pageNumber) ||
    !Number.isSafeInteger(pageCount) ||
    pageNumber < 1 ||
    pageNumber > pageCount ||
    !papers.includes(paper) ||
    !Array.isArray(strokes) ||
    strokes.length > 4096
  )
    throw new Error('Invalid page')
  let samples = 0
  let budget = 6_000_000
  for (const { points, width, color, marker } of strokes) {
    if (
      !Number.isInteger(width) ||
      width < 1 ||
      width > 48 ||
      typeof marker !== 'boolean' ||
      !Number.isInteger(color) ||
      !pens[color] ||
      !Array.isArray(points) ||
      points.length % 3 ||
      !points.length ||
      points.length > 9000
    )
      throw new Error('Invalid pen')
    samples += points.length / 3
    if (samples > 100_000) throw new Error('Too many samples')

    for (let i = 0; i < points.length; i += 3) {
      const x = points[i],
        y = points[i + 1]
      if (!Number.isInteger(x) || x < 0 || x > 4 * W || !Number.isInteger(y) || y < 0 || y > 4 * H)
        throw new Error('Invalid point')
      // Bound both the covered area and the row work, including the two round caps.
      const dx = i ? (x - points[i - 3]) / 4 : 0,
        dy = i ? (y - points[i - 2]) / 4 : 0
      budget -= (width + 3) * (width + 2 + Math.hypot(dx, dy)) + 8 * (Math.abs(dy) + width + 2)
    }
    if (budget < 0) throw new Error('Page too complex')
  }
}

export function renderPage(value: unknown): PageImage {
  check(value)
  const { pageNumber, pageCount, strokes } = value
  const pixels = paper(value.paper)
  // Overlapping samples within a highlighter stroke must only tint each pixel once.
  const painted = strokes.some((s) => s.marker) ? new Uint16Array(W * H) : null
  for (const [index, { points, color, width, marker }] of strokes.entries()) {
    const ink = pens[color]
    const radius = Math.max(0.8, width / 2)
    const segment = (ax: number, ay: number, bx: number, by: number) => {
      // Scan each capsule once. Its left and right tangents meet the round
      // end caps at opposite vertical offsets, including on steep diagonals.
      const dx = bx - ax,
        dy = by - ay
      const length = Math.hypot(dx, dy)
      const offset = dy ? (radius * dx) / length : 0
      const halfWidth = dy ? (radius * length) / dy : 0
      const top = Math.max(0, Math.ceil(ay - radius)),
        bottom = Math.min(H - 1, Math.floor(by + radius))
      const cap = (distance: number) => Math.sqrt(Math.max(0, radius * radius - distance * distance))
      for (let row = top; row <= bottom; row++) {
        let lo, hi
        if (dy === 0) {
          const half = cap(row - ay)
          lo = Math.min(ax, bx) - half
          hi = Math.max(ax, bx) + half
        } else {
          const center = ax + ((row - ay) * dx) / dy
          lo = row < ay + offset ? ax - cap(row - ay) : row > by + offset ? bx - cap(row - by) : center - halfWidth
          hi = row < ay - offset ? ax + cap(row - ay) : row > by - offset ? bx + cap(row - by) : center + halfWidth
        }
        const left = Math.max(0, Math.ceil(lo)),
          right = Math.min(W - 1, Math.floor(hi))
        for (let col = left; col <= right; col++) {
          const at = row * stride + 1 + col * 3
          if (marker && painted) {
            const pixel = row * W + col
            if (painted[pixel] === index + 1) continue
            painted[pixel] = index + 1
            for (let c = 0; c < 3; c++) pixels[at + c] = Math.round(pixels[at + c] * 0.64 + ink[c] * 0.36)
          } else {
            pixels[at] = ink[0]
            pixels[at + 1] = ink[1]
            pixels[at + 2] = ink[2]
          }
        }
      }
    }
    // Convert quarter units to pixels and visit segments from top to bottom.
    let x = Math.min(W - 1, points[0] / 4),
      y = Math.min(H - 1, points[1] / 4)
    if (points.length === 3) segment(x, y, x, y)
    for (let i = 3; i < points.length; i += 3) {
      const nextX = Math.min(W - 1, points[i] / 4),
        nextY = Math.min(H - 1, points[i + 1] / 4)
      if (y <= nextY) segment(x, y, nextX, nextY)
      else segment(nextX, nextY, x, y)
      x = nextX
      y = nextY
    }
  }
  return { pageNumber, pageCount, data: png(pixels) }
}
