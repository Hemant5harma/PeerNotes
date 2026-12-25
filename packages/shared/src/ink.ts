// Portable ink v1. Each whole action occupies one line of the synced Y.Text.
// Undo toggles only one action. Never replace a page or erase unseen strokes.
export const INK_HEADER = '<!-- peernotes:ink:1 -->\nHandwritten note · Open in PeerNotes on Android.\n'
export const isHandwritten = (body: string) => body.startsWith(INK_HEADER)
export const papers = ['plain', 'ruled', 'dotted', 'grid'] as const
export type Paper = (typeof papers)[number]
export const colors = ['#202839', '#2058B0', '#B72845', '#007763', '#7543AB', '#BA6500', '#E8B520']
export const darkColors = ['#F7F6EE', '#9CBFFF', '#FF96A9', '#6CE1C6', '#D3AEFF', '#FFB66B', '#FFE779']
export const PAGE_WIDTH = 1024
export const PAGE_HEIGHT = 1448
export type Stroke = { id: string; page: string; points: number[]; color: number; width: number; marker: boolean }
export type Page = { id: string; paper: Paper; removed: boolean; strokes: Map<string, Stroke> }
export type InkAction =
  | (Stroke & { kind: 'draw' })
  | { kind: 'erase'; id: string; page: string; ids: string[] }
  | { kind: 'move'; id: string; page: string; ids: string[]; dx: number; dy: number; scale: number }
  | { kind: 'paper' | 'page'; id: string; page: string; paper: Paper }
  | { kind: 'remove' | 'restore'; id: string; page: string }
  | { kind: 'order'; id: string; page: string; before: string }
  | { kind: 'toggle'; id: string; page: string; target: string; enabled: boolean }

const validId = (id: string) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id)
const range = (x: number, max: number) => Number.isInteger(x) && x >= 0 && x <= max
export function parseInkLine(line: string): InkAction | null {
  if (!line || line.length > 48000) return null
  try {
    const a: InkAction = JSON.parse(line)
    if (!a || !validId(a.id) || !validId(a.page)) return null
    switch (a.kind) {
      case 'draw':
        if (
          !range(a.color, colors.length - 1) ||
          !range(a.width, 48) ||
          !a.width ||
          typeof a.marker !== 'boolean' ||
          !Array.isArray(a.points) ||
          a.points.length < 3 ||
          a.points.length % 3 !== 0 ||
          a.points.length > 9000
        )
          return null
        if (!a.points.every((n, i) => range(n, [PAGE_WIDTH * 4, PAGE_HEIGHT * 4, 100][i % 3]))) return null
        return a
      case 'page':
      case 'paper':
        return papers.includes(a.paper) ? a : null
      case 'remove':
      case 'restore':
        return a
      case 'order':
        return a.before === '' || validId(a.before) ? a : null
      case 'toggle':
        return validId(a.target) && typeof a.enabled === 'boolean' ? a : null
      case 'move':
      case 'erase':
        if (
          a.kind === 'move' &&
          (!Number.isFinite(a.dx) ||
            Math.abs(a.dx) > PAGE_WIDTH ||
            !Number.isFinite(a.dy) ||
            Math.abs(a.dy) > PAGE_HEIGHT ||
            !Number.isFinite(a.scale) ||
            a.scale < 0.25 ||
            a.scale > 4)
        )
          return null
        return Array.isArray(a.ids) && a.ids.length <= 512 && a.ids.every(validId) ? a : null
      default:
        return null
    }
  } catch {
    return null
  }
}

function blank(id: string, paper: Paper): Page {
  return { id, paper, removed: false, strokes: new Map() }
}
const clamp = (x: number, max: number) => Math.max(0, Math.min(max, x))
function transform(page: Page, action: Extract<InkAction, { kind: 'move' }>) {
  const strokes = action.ids.map((id) => page.strokes.get(id)).filter((s): s is Stroke => !!s)
  let x = Infinity,
    y = Infinity
  for (const { points } of strokes)
    for (let i = 0; i < points.length; i += 3) {
      x = Math.min(x, points[i])
      y = Math.min(y, points[i + 1])
    }
  for (const s of strokes) {
    const points = s.points.map((v, i) =>
      i % 3 === 2
        ? v
        : i % 3 === 0
          ? clamp(Math.round(x + (v - x) * action.scale + 4 * action.dx), PAGE_WIDTH * 4)
          : clamp(Math.round(y + (v - y) * action.scale + 4 * action.dy), PAGE_HEIGHT * 4)
    )
    page.strokes.set(s.id, { ...s, points })
  }
}

export class InkBook {
  private actions = new Map<string, InkAction>()
  private pages = new Map<string, Page>([['first', blank('first', 'plain')]])
  private order = ['first']
  constructor(body = INK_HEADER) {
    if (!isHandwritten(body)) throw new Error('Unknown handwriting format')
    for (const line of body.slice(INK_HEADER.length).split('\n')) {
      if (!line) continue
      const a = parseInkLine(line)
      if (!a) throw new Error('This page contains unreadable pen data. Update PeerNotes or open an earlier version.')
      if (!this.actions.has(a.id)) this.actions.set(a.id, a)
    }
    this.rebuild()
  }
  get all() {
    return this.order.map((id) => this.pages.get(id)!)
  }
  get visible() {
    return this.all.filter((p) => !p.removed)
  }
  get(id: string) {
    return this.pages.get(id)
  }
  has(id: string) {
    return this.actions.has(id)
  }
  add(a: InkAction) {
    if (this.actions.has(a.id)) return
    this.actions.set(a.id, a)
    if (a.kind === 'toggle') this.rebuild()
    else this.apply(a)
  }
  private rebuild() {
    this.pages = new Map([['first', blank('first', 'plain')]])
    this.order = ['first']
    const disabled = new Set<string>()
    for (const a of this.actions.values())
      if (a.kind === 'toggle') {
        if (a.enabled) disabled.delete(a.target)
        else disabled.add(a.target)
      }
    for (const a of this.actions.values()) {
      // Retain a hidden page when its creation is undone so concurrent marks remain recoverable.
      if (!disabled.has(a.id) || a.kind === 'page') this.apply(a)
      if (a.kind === 'page' && disabled.has(a.id)) {
        const p = this.pages.get(a.page)
        if (p) p.removed = true
      }
    }
  }
  private apply(a: InkAction) {
    const p = this.pages.get(a.page)
    if (!p) {
      if (a.kind === 'page') {
        this.pages.set(a.page, blank(a.page, a.paper))
        this.order.push(a.page)
      }
      return
    }
    switch (a.kind) {
      case 'draw':
        p.strokes.set(a.id, a)
        break
      case 'erase':
        for (const id of a.ids) p.strokes.delete(id)
        break
      case 'move':
        transform(p, a)
        break
      case 'paper':
        p.paper = a.paper
        break
      case 'remove':
        p.removed = true
        break
      case 'restore':
        p.removed = false
        break
      case 'order': {
        if (a.before === p.id) break
        this.order = this.order.filter((id) => id !== p.id)
        const index = this.order.indexOf(a.before)
        this.order.splice(index < 0 ? this.order.length : index, 0, p.id)
        break
      }
    }
  }
}

// Print and export always use the original paper, regardless of the viewer's theme.
export function inkPrintHtml(pages: Page[]) {
  return (
    '<!doctype html><style>@page{margin:0}body{margin:0}svg{display:block;width:100%;height:99vh;break-after:page}svg:last-child{break-after:auto}</style>' +
    pages.map((p) => inkSvg(p)).join('')
  )
}

export const originalInk = { paper: '#FFFEFA', guides: '#D3DFEB', pens: colors, markers: colors }
const nightInk = { paper: '#1D232B', guides: '#414D5A', pens: darkColors, markers: darkColors }
export type InkPalette = typeof originalInk

export function inkSvg(page: Page, dark = false) {
  const palette = dark ? nightInk : originalInk
  const { guides } = palette
  let background = ''
  if (page.paper !== 'plain') {
    for (let i = 48; i < PAGE_HEIGHT; i += 48) {
      if (page.paper === 'dotted') {
        for (let j = 32; j < PAGE_WIDTH; j += 48)
          background += '<circle cx="' + j + '" cy="' + i + '" r="2" fill="' + guides + '"/>'
      } else background += '<path d="M0 ' + i + 'H1024" stroke="' + guides + '"/>'
    }
    if (page.paper === 'grid')
      for (let i = 32; i < PAGE_WIDTH; i += 48) background += '<path d="M' + i + ' 0V1448" stroke="' + guides + '"/>'
  }
  return renderInk(page, palette, '<rect width="1024" height="1448" fill="' + palette.paper + '"/>' + background)
}

// A transparent layer lets the desktop extend the paper to the edges of the viewport.
export function inkLayer(page: Page, palette: InkPalette) {
  return renderInk(page, palette, '')
}

function renderInk(page: Page, palette: InkPalette, background: string) {
  const paths = Array.from(page.strokes.values()).map((s) => {
    const colour = (s.marker ? palette.markers : palette.pens)[s.color]
    if (!/^#[0-9a-f]{6}$/i.test(colour)) throw new Error('Invalid ink colour')
    const pts = s.points
    let d = 'M' + pts[0] / 4 + ' ' + pts[1] / 4
    if (pts.length === 3) d += 'l0.1 0'
    for (let i = 3; i < pts.length; i += 3) d += 'L' + pts[i] / 4 + ' ' + pts[i + 1] / 4
    return (
      '<path d="' +
      d +
      '" stroke="' +
      colour +
      '" stroke-width="' +
      s.width +
      '" opacity="' +
      (s.marker ? 0.36 : 1) +
      '"/>'
    )
  })
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1448">' +
    background +
    '<g fill="none" stroke-linejoin="round" stroke-linecap="round">' +
    paths.join('') +
    '</g></svg>'
  )
}
