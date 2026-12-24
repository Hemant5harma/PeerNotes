import { colors, parseInkLine } from '@peernotes/shared/ink'

type Trace = {
  id: string
  page: string
  end: number
  path: SVGPathElement
  expiry: ReturnType<typeof setTimeout>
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
      path.setAttribute('stroke', colors[stroke.color])
      path.setAttribute('stroke-width', String(stroke.width))
      path.setAttribute('opacity', stroke.marker ? '0.36' : '1')
      layer.svg.appendChild(path)
    } else clearTimeout(previous.expiry)
    // Overlapping packets fill short gaps. Never invent a connecting line
    // across missing samples when the connection has been congested.
    let d = path.getAttribute('d') ?? ''
    const start = previous?.end ?? 0
    for (let i = Math.max(offset, start); i < end; i++) {
      const n = (i - offset) * 3
      const move = !d || (i === offset && offset > start)
      d += (move ? 'M' : 'L') + points[n] / 4 + ' ' + points[n + 1] / 4
      if (move && i === end - 1) d += 'l0.1 0'
    }
    path.setAttribute('d', d)
    const expiry = setTimeout(() => this.remove(key), 1500)
    this.traces.set(key, { id, page, path, end, expiry })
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
