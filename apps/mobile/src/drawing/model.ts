export const PAGE_WIDTH = 1024
export const FIRST_HEIGHT = 1024
export const MAX_HEIGHT = 2048
export const CANVAS_SCALE = 2
export const POINT_SCALE = 8
export const STROKE_CHECKPOINT_INTERVAL = 5000
export const MAX_POINTS = 100_000
const MAX_STROKES = 4000
export const MAX_STROKE_TEXT = 2_000_000
export const widths = [3, 6, 11] as const

export type Point = [x: number, y: number, pressure: number]
export type Stroke = { tool: 'pen' | 'highlighter'; color: number; width: number; points: Point[] }
export type Drawing = { version: 2; dark: boolean; height: number; strokes: Stroke[] }

export function blankDrawing(dark: boolean): Drawing {
  return { version: 2, dark, height: FIRST_HEIGHT, strokes: [] }
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

export function parseDrawing(text: string): Drawing | null {
  if (text.length > MAX_STROKE_TEXT) return null
  try {
    const { version, dark, height, strokes } = JSON.parse(text) as Drawing
    if (version !== 2 || typeof dark !== 'boolean' || !integer(height, FIRST_HEIGHT, MAX_HEIGHT)) return null
    if (!Array.isArray(strokes) || strokes.length > MAX_STROKES) return null
    let count = 0
    const cleaned: Stroke[] = []
    for (const stroke of strokes) {
      const { tool, color, width, points } = stroke
      if ((tool !== 'pen' && tool !== 'highlighter') || !integer(color, 0, 5) || !integer(width, 0, 2)) return null
      if (!Array.isArray(points) || !points.length || (count += points.length) > MAX_POINTS) return null
      if (
        !points.every(
          (p) =>
            Array.isArray(p) &&
            p.length === 3 &&
            integer(p[0], 0, PAGE_WIDTH * POINT_SCALE) &&
            integer(p[1], 0, height * POINT_SCALE) &&
            integer(p[2], 0, 100)
        )
      )
        return null
      cleaned.push({ tool, color, width, points })
    }
    return { version, dark, height, strokes: cleaned }
  } catch {
    return null
  }
}

export function growPage(height: number, y: number) {
  return y >= height - 100 ? Math.min(MAX_HEIGHT, height + 512) : height
}

export function paperPoint(x: number, y: number, pressure: number, height: number): Point {
  return [
    Math.round(Math.max(0, Math.min(PAGE_WIDTH, x)) * POINT_SCALE),
    Math.round(Math.max(0, Math.min(height, y)) * POINT_SCALE),
    Math.round(Math.max(0, Math.min(1, pressure)) * 100)
  ]
}

export function strokeWidth(stroke: Stroke, pressure: number) {
  const width = widths[stroke.width]!
  return stroke.tool === 'highlighter' ? width + 10 : width * (0.4 + (pressure / 100) * 1.2)
}

export type Bounds = [x: number, y: number, width: number, height: number]

export function strokeBounds(stroke: Stroke, height: number): Bounds {
  const margin = Math.ceil(strokeWidth(stroke, 100) / 2) + 1
  let left = PAGE_WIDTH * POINT_SCALE
  let right = 0
  let top = height * POINT_SCALE
  let bottom = 0
  for (const [x, y] of stroke.points) {
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  left = Math.max(0, Math.floor(left / POINT_SCALE) - margin)
  top = Math.max(0, Math.floor(top / POINT_SCALE) - margin)
  return [
    left,
    top,
    Math.min(PAGE_WIDTH, Math.ceil(right / POINT_SCALE) + margin) - left,
    Math.min(height, Math.ceil(bottom / POINT_SCALE) + margin) - top
  ]
}

export function boundsIntersect([x, y, w, h]: Bounds, [left, top, width, height]: Bounds) {
  return x < left + width && x + w > left && y < top + height && y + h > top
}

export function changedStrokes(before: Stroke[], after: Stroke[]) {
  const previous = new Set(before)
  const next = new Set(after)
  return [...before.filter((stroke) => !next.has(stroke)), ...after.filter((stroke) => !previous.has(stroke))]
}

// Each new sample makes the curve up to its midpoint permanent. The last half
// is drawn on lift, so a new sample never needs to replace a painted segment.
export function strokeSegment(points: Point[], index: number) {
  const control = points[Math.max(0, index - 1)]!
  const previous = points[index - 2] ?? control
  const next = points[index] ?? control
  return {
    x: (previous[0] + control[0]) / (2 * POINT_SCALE),
    y: (previous[1] + control[1]) / (2 * POINT_SCALE),
    cx: control[0] / POINT_SCALE,
    cy: control[1] / POINT_SCALE,
    endX: (next[0] + control[0]) / (2 * POINT_SCALE),
    endY: (next[1] + control[1]) / (2 * POINT_SCALE),
    pressure: (control[2] + next[2]) / 2
  }
}

function nearCurve(
  px: number,
  py: number,
  r: number,
  x: number,
  y: number,
  cx: number,
  cy: number,
  ex: number,
  ey: number
): boolean {
  if (
    px < Math.min(x, cx, ex) - r ||
    px > Math.max(x, cx, ex) + r ||
    py < Math.min(y, cy, ey) - r ||
    py > Math.max(y, cy, ey) + r
  )
    return false
  const dx = ex - x
  const dy = ey - y
  if (Math.abs(cx - (x + ex) / 2) <= 1 && Math.abs(cy - (y + ey) / 2) <= 1) {
    const t = Math.min(1, Math.max(0, ((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy || 1)))
    return Math.hypot(px - x - t * dx, py - y - t * dy) <= r
  }
  const ax = (x + cx) / 2
  const ay = (y + cy) / 2
  const bx = (cx + ex) / 2
  const by = (cy + ey) / 2
  const mx = (ax + bx) / 2
  const my = (ay + by) / 2
  return nearCurve(px, py, r, x, y, ax, ay, mx, my) || nearCurve(px, py, r, mx, my, bx, by, ex, ey)
}

export function eraseAt(
  strokes: Stroke[],
  point: Point,
  boundsOf = (stroke: Stroke) => strokeBounds(stroke, MAX_HEIGHT)
): Stroke[] {
  const px = point[0] / POINT_SCALE
  const py = point[1] / POINT_SCALE
  const hit: Bounds = [px - 10, py - 10, 20, 20]
  const kept = strokes.filter((stroke) => {
    if (!boundsIntersect(hit, boundsOf(stroke))) return true
    const { points } = stroke
    const last = points.length === 1 ? 0 : points.length
    for (let index = 0; index <= last; index++) {
      const { x, y, cx, cy, endX, endY, pressure } = strokeSegment(points, index)
      if (nearCurve(px, py, 10 + strokeWidth(stroke, pressure) / 2, x, y, cx, cy, endX, endY)) return false
    }
    return true
  })
  return kept.length === strokes.length ? strokes : kept
}

export function checkpointDue(pending: boolean, nextWhileWriting: number | null, now: number, force: boolean) {
  return pending && (force || nextWhileWriting === null || now >= nextWhileWriting)
}

export function drawingHistory(initial: Stroke[]) {
  let strokes = initial
  const undo: Stroke[][] = []
  const redo: Stroke[][] = []
  return {
    get strokes() {
      return strokes
    },
    get canUndo() {
      return undo.length > 0
    },
    get canRedo() {
      return redo.length > 0
    },
    commit(next: Stroke[]) {
      if (next === strokes) return false
      undo.push(strokes)
      if (undo.length > 30) undo.shift()
      strokes = next
      redo.length = 0
      return true
    },
    undo() {
      const previous = undo.pop()
      if (!previous) return false
      redo.push(strokes)
      strokes = previous
      return true
    },
    redo() {
      const next = redo.pop()
      if (!next) return false
      undo.push(strokes)
      strokes = next
      return true
    }
  }
}

export function canAddPoints(strokes: Stroke[], activePoints: number, total: number) {
  return strokes.length < MAX_STROKES && total + activePoints < MAX_POINTS
}

export function pointerAction(
  type: string,
  penDown: boolean,
  sincePen: number,
  fingerDrawing: boolean,
  fingers: number
): 'ignore' | 'draw' | 'pan' | 'zoom' {
  if (type === 'pen') return 'draw'
  if (type !== 'touch' || penDown || sincePen < 250) return 'ignore'
  if (fingers > 1) return 'zoom'
  return fingerDrawing ? 'draw' : 'pan'
}

export function penErases(button: number, buttons: number) {
  return button === 5 || button === 2 || (buttons & (32 | 2)) !== 0
}
