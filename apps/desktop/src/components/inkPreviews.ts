import { parseInkLine } from '@peernotes/shared/ink'

type Trace = {
  id: string
  page: string
  end: number
  points: number[]
  path: SVGPathElement
  expiry: ReturnType<typeof setTimeout>
}

// Follow the pen's direction on both sides of a missing section. Keep
// control points close to their endpoints even when many packets were lost.
function bridgeGap(before: number[], after: number[], steps: number) {
  const last = before.length - 3
  const x = before[last] / 4
  const y = before[last + 1] / 4
  const nx = after[0] / 4
  const ny = after[1] / 4
  const distance = Math.hypot(nx - x, ny - y)
  if (!last || after.length < 6 || distance > 64 || distance === 0) return 'L' + nx + ' ' + ny
  const control = (px: number, py: number, dx: number, dy: number) => {
    const speed = Math.hypot(dx, dy)
    const factor = speed ? Math.min(steps / 3, distance / (2 * speed)) : 0
    return (px + dx * factor).toFixed(2) + ' ' + (py + dy * factor).toFixed(2)
  }
  const from = control(x, y, x - before[last - 3] / 4, y - before[last - 2] / 4)
  const to = control(nx, ny, nx - after[3] / 4, ny - after[4] / 4)
  return 'C' + from + ' ' + to + ' ' + nx + ' ' + ny
}

// Only mutate the temporary SVG layer. Replaying a notebook or refreshing
// every page on each pen sample gets expensive on long notes.
export class InkPreviews {
  private traces = new Map<string, Trace>()
  private pages = new Map<string, { svg: SVGSVGElement; saved: Set<string> }>()

  mount(page: string, svg: SVGSVGElement | null, saved: Set<string>) {
    if (svg) this.pages.set(page, { svg, saved })
    else this.pages.delete(page)
  }

  loaded(page: string) {
    const layer = this.pages.get(page)
    for (const [key, trace] of this.traces) {
      if (trace.page === page && layer?.saved.has(trace.id)) this.remove(key)
    }
  }

  receive(writer: string, line: string) {
    if (typeof line !== 'string' || line.length > 1024) return
    let frame
    try {
      frame = JSON.parse(line)
    } catch {
      return
    }
    if (typeof frame?.id !== 'string') return
    const key = writer + ':' + frame.id
    if (frame.kind === 'cancel') return this.remove(key)
    const stroke = parseInkLine(line)
    if (stroke?.kind !== 'draw' || stroke.points.length > 48) return
    const { page, id, points } = stroke
    const layer = this.pages.get(page)
    if (!layer || layer.saved.has(id)) return
    const offset = frame.offset
    if (!Number.isInteger(offset) || offset < 0) return
    const end = offset + points.length / 3
    if (end > 3000) return
    const previous = this.traces.get(key)
    if (previous && (previous.page !== page || end <= previous.end)) return
    if (!previous && this.traces.size >= 16) this.remove(this.traces.keys().next().value!)
    const path = previous?.path ?? document.createElementNS('http://www.w3.org/2000/svg', 'path')
    if (!previous) {
      // Inherit the current palette, including changes while the pen is down.
      path.setAttribute('stroke', `var(--${stroke.marker ? 'marker' : 'pen'}-${stroke.color})`)
      path.setAttribute('stroke-width', String(stroke.width))
      path.setAttribute('opacity', stroke.marker ? '0.36' : '1')
      layer.svg.appendChild(path)
    } else clearTimeout(previous.expiry)
    // A skipped packet isn't a pen lift. Bridge gaps within this writer's
    // stroke until the saved page supplies all the original samples.
    let d = path.getAttribute('d') ?? ''
    const start = previous?.end ?? 0
    let i = Math.max(offset, start)
    if (previous && offset > start) {
      d += bridgeGap(previous.points, points, offset - start + 1)
      i++
    }
    for (; i < end; i++) {
      const n = (i - offset) * 3
      d += (d ? 'L' : 'M') + points[n] / 4 + ' ' + points[n + 1] / 4
    }
    if (!previous && points.length === 3) d += 'l0 0' // Round cap for a stationary tap.
    path.setAttribute('d', d)
    const expiry = setTimeout(() => this.remove(key), 1500)
    this.traces.set(key, { id, page, path, end, points, expiry })
  }

  private remove(key: string) {
    const trace = this.traces.get(key)
    if (!trace) return
    clearTimeout(trace.expiry)
    trace.path.remove()
    this.traces.delete(key)
  }

  clear() {
    for (const key of this.traces.keys()) this.remove(key)
  }
}
