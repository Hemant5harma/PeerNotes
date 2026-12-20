// Mermaid diagram rendering for Reading mode and the Live-mode widget.
//
// - Mermaid is imported lazily the first time a diagram is drawn, so a note
//   without diagrams never loads it.
// - Diagram source is untrusted (it can come from any member of a shared
//   space). Mermaid runs with securityLevel 'strict' and SVG-only labels, and
//   `secure` stops a diagram's own `%%{init}%%` / front-matter config from
//   loosening that.
// - Renders run one at a time (mermaid.render uses shared global state) and
//   results are cached by theme, width and source. Mounted Reading diagrams
//   also keep their DOM across note refreshes.

/** Mermaid theme used for a diagram. */
export type DiagramTheme = 'default' | 'dark'

/** Outcome of drawing one diagram. */
export type DiagramResult = { svg: string } | { error: string }

/** Draws a diagram; throws when it cannot. Swappable for tests. */
export interface DiagramEngine {
  render(id: string, source: string, theme: DiagramTheme, width: number): Promise<string>
}

/** Longest error message shown under a failed diagram. */
export const MAX_ERROR_LENGTH = 200
/** Number of drawn diagrams kept in memory. */
export const CACHE_SIZE = 64

/** Mermaid configuration for one theme. Exported so tests can check the hardening. */
export function mermaidConfig(theme: DiagramTheme): Record<string, unknown> {
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    theme: theme === 'dark' ? 'dark' : 'neutral',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    suppressErrorRendering: true,
    maxTextSize: 50000,
    maxEdges: 500,
    // Keys a diagram's own config directives may not change.
    secure: [
      'secure',
      'securityLevel',
      'startOnLoad',
      'maxTextSize',
      'maxEdges',
      'suppressErrorRendering',
      'theme',
      'htmlLabels',
      'flowchart'
    ]
  }
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

let engineOverride: DiagramEngine | null = null
let defaultEngine: Promise<DiagramEngine> | null = null

/** Replace the engine (tests). `null` restores the lazy Mermaid engine and clears the cache. */
export function setDiagramEngine(engine: DiagramEngine | null): void {
  engineOverride = engine
  cache.clear()
  heights.clear()
  inflight.clear()
}

function loadMermaidEngine(): Promise<DiagramEngine> {
  defaultEngine ??= import('mermaid').then((mod) => {
    const mermaid = mod.default
    return {
      async render(id: string, source: string, theme: DiagramTheme, width: number): Promise<string> {
        mermaid.initialize(mermaidConfig(theme))
        // Gantt measures the temporary SVG's parent to lay out the chart.
        const host = document.createElement('div')
        host.style.position = 'absolute'
        host.style.visibility = 'hidden'
        host.style.height = '0'
        host.style.overflow = 'hidden'
        host.style.width = width ? `${width}px` : '100%'
        document.body.appendChild(host)
        try {
          const { svg } = await mermaid.render(id, source, host)
          return svg
        } finally {
          host.remove()
        }
      }
    }
  })
  return defaultEngine
}

function getEngine(): Promise<DiagramEngine> {
  return engineOverride ? Promise.resolve(engineOverride) : loadMermaidEngine()
}

// ---------------------------------------------------------------------------
// Cache and serial queue
// ---------------------------------------------------------------------------

type IsCurrent = () => boolean
type PendingRender = { clients: IsCurrent[]; result: Promise<DiagramResult | undefined> }
const cache = new Map<string, DiagramResult>()
const heights = new Map<string, number>()
const inflight = new Map<string, PendingRender>()
let queue: Promise<unknown> = Promise.resolve()
let nextId = 0

function key(source: string, theme: DiagramTheme, width = 0): string {
  return `${theme}:${width}\n${source}`
}

function remember(k: string, result: DiagramResult): void {
  cache.delete(k)
  cache.set(k, result)
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
}

/** Shorten an engine error to one line of plain text. */
export function errorMessage(err: unknown): string {
  const raw = typeof err === 'object' && err !== null && 'message' in err ? err.message : err
  const first = (typeof raw === 'string' ? raw.trim().split(/\r?\n/, 1)[0].trim() : '') || 'Unknown error'
  const location = /^(.*?)\s+on line (\d+)\s*[:.]?\s*(.*)$/i.exec(first)
  const message = location
    ? `Diagram has an error on line ${location[2]}: ${location[3] || location[1]}`
    : `Diagram could not be drawn: ${first}`
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH - 1)}…` : message
}

/** The cached result for a diagram, if it has been drawn before. */
export function cachedDiagram(source: string, theme: DiagramTheme, width = 0): DiagramResult | undefined {
  const k = key(source, theme, width)
  const hit = cache.get(k)
  if (hit) remember(k, hit)
  return hit
}

/** Last measured height of a drawn diagram, for Live-mode height estimates. */
export function diagramHeight(source: string, theme: DiagramTheme): number | undefined {
  return heights.get(key(source, theme))
}

/** Draw a diagram (cached, one at a time), while at least one caller still needs it. */
export function renderDiagram(
  source: string,
  theme: DiagramTheme,
  width = 0,
  isCurrent: IsCurrent = () => true
): Promise<DiagramResult | undefined> {
  const k = key(source, theme, width)
  const hit = cachedDiagram(source, theme, width)
  if (hit) return Promise.resolve(hit)
  const pending = inflight.get(k)
  if (pending?.clients.some((current) => current())) {
    pending.clients.push(isCurrent)
    return pending.result
  }
  // Leave abandoned work in its old slot so a new pane gets its own render order.
  const clients = [isCurrent]
  const run = queue.then(async (): Promise<DiagramResult | undefined> => {
    try {
      if (!clients.some((current) => current())) return
      const cached = cachedDiagram(source, theme, width)
      if (cached) return cached
      const engine = await getEngine()
      if (!clients.some((current) => current())) return
      const result = { svg: await engine.render(`peernotes-mmd-${++nextId}`, source, theme, width) }
      remember(k, result)
      return result
    } catch (err) {
      const result = { error: errorMessage(err) }
      remember(k, result)
      return result
    } finally {
      if (inflight.get(k)?.result === run) inflight.delete(k)
    }
  })
  queue = run
  inflight.set(k, { clients, result: run })
  return run
}

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

function codeBlock(source: string): HTMLElement {
  const pre = document.createElement('pre')
  const code = document.createElement('code')
  code.textContent = source
  pre.appendChild(code)
  return pre
}

/** Show the diagram's source while it is being drawn (never an empty box). */
export function fillPending(container: HTMLElement, source: string): void {
  container.className = 'peernotes-mermaid peernotes-mermaid-pending'
  container.textContent = ''
  container.appendChild(codeBlock(source))
}

/** Put a drawn diagram, or its fallback and error, into the container. */
export function fillDiagram(
  container: HTMLElement,
  source: string,
  result: DiagramResult,
  previousSvg?: string,
  mobileReading = false
): void {
  container.textContent = ''
  container.className = 'peernotes-mermaid'
  const drawn = 'svg' in result
  const markup = drawn ? result.svg : previousSvg
  if (markup) {
    // Strict-mode Mermaid output, never note HTML.
    // Reading and editing can hold the same diagram: shared ids leave one copy without arrowheads.
    const id = `peernotes-mmd-${++nextId}`
    container.innerHTML = markup.replace(/peernotes-mmd-\d+/g, id)
    const svg = container.querySelector('svg')
    if (svg) {
      const graphic = document.createElement('div')
      graphic.className = 'peernotes-mermaid-graphic'
      // Limit the SVG to its own track. A wide track scrolls inside the note column.
      const natural = svg.style.maxWidth || svg.getAttribute('width')
      const width = natural && /^[\d.]+(?:px)?$/.test(natural) ? parseFloat(natural) : svg.viewBox?.baseVal.width
      if (width) graphic.style.width = `${width}px`
      svg.style.width = '100%'
      svg.style.maxWidth = '100%'
      svg.style.height = 'auto'
      svg.style.maxHeight = '360px'
      svg.removeAttribute('width')
      graphic.appendChild(svg)
      container.appendChild(graphic)
      if (mobileReading && drawn) {
        const open = diagramButton('Open diagram full screen')
        open.className = 'peernotes-mermaid-open'
        open.addEventListener('click', () => openDiagramViewer(container, open, markup, width))
        graphic.appendChild(open)
      }
    }
  } else {
    container.appendChild(codeBlock(source))
  }
  if (drawn) return
  container.classList.add('peernotes-mermaid-failed')
  if (previousSvg) container.classList.add('peernotes-mermaid-stale')
  const line = document.createElement('div')
  line.className = 'peernotes-mermaid-error'
  line.setAttribute('role', 'status')
  line.textContent = result.error
  container.appendChild(line)
}

function diagramButton(label: string, text = ''): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.setAttribute('aria-label', label)
  button.textContent = text
  return button
}

function openDiagramViewer(container: HTMLElement, opener: HTMLButtonElement, svg: string, width?: number): void {
  const dialog = document.createElement('dialog')
  dialog.className = 'peernotes-mermaid-viewer'
  dialog.setAttribute('aria-label', 'Diagram viewer')
  const controls = document.createElement('div')
  controls.className = 'peernotes-mermaid-viewer-controls'
  const close = diagramButton('Close diagram viewer', 'Close')
  const zoomOut = diagramButton('Zoom out', '−')
  const zoomIn = diagramButton('Zoom in', '+')
  const viewport = document.createElement('div')
  viewport.className = 'peernotes-mermaid-viewer-scroll'
  viewport.tabIndex = 0
  viewport.setAttribute('role', 'region')
  viewport.setAttribute('aria-label', 'Scrollable diagram')
  const image = document.createElement('img')
  image.alt = container.querySelector('svg title')?.textContent || 'Mermaid diagram'
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  viewport.appendChild(image)
  controls.append(close, zoomOut, zoomIn)
  dialog.append(controls, viewport)
  container.appendChild(dialog)

  let scale = 1
  function zoom(next: number): void {
    scale = Math.max(1, Math.min(4, next))
    image.style.width = `${scale * 100}%`
    if (width) image.style.maxWidth = `${width * scale}px`
    zoomOut.disabled = scale === 1
    zoomIn.disabled = scale === 4
  }
  zoomOut.addEventListener('click', () => zoom(scale / 1.5))
  zoomIn.addEventListener('click', () => zoom(scale * 1.5))
  close.addEventListener('click', () => dialog.close())
  dialog.addEventListener('close', () => {
    dialog.remove()
    if (opener.isConnected) opener.focus({ preventScroll: true })
  })

  let distance = 0
  // The editor viewport disables page zoom. Pinch the image independently
  // and let the scroll container handle panning with one finger.
  const pinch = (event: TouchEvent): void => {
    if (event.touches.length !== 2) {
      distance = 0
      return
    }
    if (event.cancelable) event.preventDefault()
    const [first, second] = Array.from(event.touches)
    const next = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY)
    if (distance && next) zoom((scale * next) / distance)
    distance = next
  }
  viewport.addEventListener('touchstart', pinch, { passive: false })
  viewport.addEventListener('touchmove', pinch, { passive: false })
  dialog.showModal()
  close.focus()
  zoom(1)
}

/** Record the rendered height of a diagram container (ignored when unmeasurable). */
export function rememberHeight(container: HTMLElement, source: string, theme: DiagramTheme): void {
  const h = container.offsetHeight
  if (h > 0) {
    heights.set(key(source, theme), h)
    if (heights.size > CACHE_SIZE) heights.delete(heights.keys().next().value!)
  }
}

/** Relative luminance (0–1) of a CSS `rgb()`/`rgba()` colour, or null when transparent or unparseable. */
export function colorLuminance(color: string): number | null {
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(color.trim())
  if (!m) return null
  if (m[4] !== undefined) {
    const a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4])
    if (a === 0) return null
  }
  const lin = (v: string) => {
    const c = Math.min(255, parseFloat(v)) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(m[1]) + 0.7152 * lin(m[2]) + 0.0722 * lin(m[3])
}

type StyleOf = (el: Element) => { backgroundColor: string }

/**
 * Pick the Mermaid theme from the first ancestor (or `el` itself) with an
 * opaque background: dark below half luminance, light otherwise or when
 * nothing can be read.
 */
export function pickTheme(el: Element | null, styleOf?: StyleOf): DiagramTheme {
  const read: StyleOf | undefined =
    styleOf ?? (typeof getComputedStyle === 'function' ? (e) => getComputedStyle(e) : undefined)
  if (!read) return 'default'
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const lum = colorLuminance(read(cur).backgroundColor ?? '')
    if (lum !== null) return lum < 0.5 ? 'dark' : 'default'
  }
  return 'default'
}

const themeWatchers = new WeakMap<Document, { listeners: Set<() => void>; disconnect(): void }>()

/** Watch desktop theme attributes, mobile theme tokens, and the system color scheme. */
export function observeDiagramTheme(el: HTMLElement, redraw: () => void): () => void {
  if (typeof MutationObserver === 'undefined') return () => {}
  const doc = el.ownerDocument
  let watcher = themeWatchers.get(doc)
  if (!watcher) {
    const listeners = new Set<() => void>()
    const refresh = () => listeners.forEach((listener) => listener())
    const observer = new MutationObserver(refresh)
    observer.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-mode', 'style'] })
    const system = doc.defaultView?.matchMedia('(prefers-color-scheme: dark)')
    system?.addEventListener('change', refresh)
    watcher = {
      listeners,
      disconnect() {
        observer.disconnect()
        system?.removeEventListener('change', refresh)
        themeWatchers.delete(doc)
      }
    }
    themeWatchers.set(doc, watcher)
  }
  const { listeners, disconnect } = watcher
  let theme = pickTheme(el)
  const listener = () => {
    const next = pickTheme(el)
    if (next === theme) return
    theme = next
    redraw()
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) disconnect()
  }
}

type ReadingDiagram = { source: string; theme: DiagramTheme }
const readingDiagrams = new WeakMap<HTMLElement, ReadingDiagram>()

/** Carry matching diagram elements into refreshed Reading content, including pending work. */
export function mountReadingDiagrams(root: HTMLElement, content: DocumentFragment): void {
  const mounted = new Map<string, { el: HTMLElement; scrollLeft: number }[]>()
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('div.peernotes-mermaid'))) {
    const state = readingDiagrams.get(el)
    if (!state) continue
    const matches = mounted.get(state.source)
    const diagram = { el, scrollLeft: el.scrollLeft }
    if (matches) matches.push(diagram)
    else mounted.set(state.source, [diagram])
  }
  root.replaceChildren(content)
  for (const placeholder of Array.from(root.querySelectorAll<HTMLElement>('div.mermaid'))) {
    const diagram = mounted.get(placeholder.textContent ?? '')?.shift()
    if (!diagram) continue
    const { el, scrollLeft } = diagram
    const anchor = placeholder.getAttribute('data-pn-line')
    if (anchor === null) el.removeAttribute('data-pn-line')
    else el.setAttribute('data-pn-line', anchor)
    placeholder.replaceWith(el)
    if (scrollLeft) el.scrollLeft = scrollLeft
  }
}

/** Draw new placeholders and refresh mounted diagrams whose theme changed. */
export async function renderDiagrams(root: HTMLElement, mobile = false): Promise<void> {
  const placeholders = [
    ...Array.from(root.querySelectorAll<HTMLElement>('div.mermaid')),
    ...Array.from(root.querySelectorAll<HTMLElement>('div.peernotes-mermaid'))
  ]
  if (placeholders.length === 0) return
  const theme = pickTheme(root)
  const jobs: Promise<void>[] = []
  for (const el of placeholders) {
    const old = readingDiagrams.get(el)
    if (old?.theme === theme) continue
    const source = old?.source ?? el.textContent ?? ''
    const state = { source, theme }
    readingDiagrams.set(el, state)
    if (!old) fillPending(el, source)
    const width = el.clientWidth || 0
    const hit = cachedDiagram(source, theme, width)
    if (hit) {
      fillDiagram(el, source, hit, undefined, mobile)
      continue
    }
    const isCurrent = () => el.isConnected && root.contains(el) && readingDiagrams.get(el) === state
    jobs.push(
      renderDiagram(source, theme, width, isCurrent).then((result) => {
        if (!result || !isCurrent()) return
        fillDiagram(el, source, result, undefined, mobile)
        rememberHeight(el, source, theme)
      })
    )
  }
  await Promise.all(jobs)
}
