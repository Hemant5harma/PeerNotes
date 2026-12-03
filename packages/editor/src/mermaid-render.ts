// Mermaid diagram rendering for Reading mode and the Live-mode widget.
//
// - Mermaid is imported lazily the first time a diagram is drawn, so a note
//   without diagrams never loads it.
// - Diagram source is untrusted (it can come from any member of a shared
//   space). Mermaid runs with securityLevel 'strict' and SVG-only labels, and
//   `secure` stops a diagram's own `%%{init}%%` / front-matter config from
//   loosening that.
// - Renders run one at a time (mermaid.render uses shared global state) and
//   results are cached by theme + source, so re-rendering a note after an
//   unrelated edit reuses drawn diagrams instead of redrawing them.
// - A diagram that cannot be drawn shows its source as a code block plus one
//   error line; every piece of note text goes in through textContent.

/** Mermaid theme used for a diagram. */
export type DiagramTheme = 'default' | 'dark'

/** Outcome of drawing one diagram. */
export type DiagramResult = { svg: string } | { error: string }

/** Draws a diagram; throws when it cannot. Swappable for tests. */
export interface DiagramEngine {
  render(id: string, source: string, theme: DiagramTheme): Promise<string>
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
    theme,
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
      async render(id: string, source: string, theme: DiagramTheme): Promise<string> {
        mermaid.initialize(mermaidConfig(theme))
        try {
          const { svg } = await mermaid.render(id, source)
          return svg
        } finally {
          // Mermaid draws into temporary elements under <body>; on a failure
          // they can be left behind.
          if (typeof document !== 'undefined') {
            document.getElementById(id)?.remove()
            document.getElementById(`d${id}`)?.remove()
          }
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

const cache = new Map<string, DiagramResult>()
const heights = new Map<string, number>()
const inflight = new Map<string, Promise<DiagramResult>>()
let queue: Promise<unknown> = Promise.resolve()
let nextId = 0

function key(source: string, theme: DiagramTheme): string {
  return `${theme}\n${source}`
}

function remember(k: string, result: DiagramResult): void {
  cache.delete(k)
  cache.set(k, result)
  while (cache.size > CACHE_SIZE) {
    const oldest = cache.keys().next().value as string
    cache.delete(oldest)
    heights.delete(oldest)
  }
}

/** Shorten an engine error to one line of plain text. */
export function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown error'
  const flat = raw.replace(/\s+/g, ' ').trim() || 'Unknown error'
  return flat.length > MAX_ERROR_LENGTH ? `${flat.slice(0, MAX_ERROR_LENGTH - 1)}…` : flat
}

/** The cached result for a diagram, if it has been drawn before. */
export function cachedDiagram(source: string, theme: DiagramTheme): DiagramResult | undefined {
  const k = key(source, theme)
  const hit = cache.get(k)
  if (hit) remember(k, hit)
  return hit
}

/** Last measured height of a drawn diagram, for Live-mode height estimates. */
export function diagramHeight(source: string, theme: DiagramTheme): number | undefined {
  return heights.get(key(source, theme))
}

/** Draw a diagram (cached, one at a time). Never rejects. */
export function renderDiagram(source: string, theme: DiagramTheme): Promise<DiagramResult> {
  const k = key(source, theme)
  const hit = cachedDiagram(source, theme)
  if (hit) return Promise.resolve(hit)
  const pending = inflight.get(k)
  if (pending) return pending
  const run = queue.then(async (): Promise<DiagramResult> => {
    let result: DiagramResult
    try {
      const engine = await getEngine()
      result = { svg: await engine.render(`peernotes-mmd-${++nextId}`, source, theme) }
    } catch (err) {
      result = { error: errorMessage(err) }
    }
    remember(k, result)
    inflight.delete(k)
    return result
  })
  queue = run
  inflight.set(k, run)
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

/** Put a drawn diagram, or the source plus an error line, into `container`. */
export function fillDiagram(container: HTMLElement, source: string, result: DiagramResult): void {
  container.textContent = ''
  if ('svg' in result) {
    container.className = 'peernotes-mermaid'
    // Strict-mode Mermaid output, never note HTML.
    container.innerHTML = result.svg
    // Mermaid sizes the SVG to shrink with its container; keep the natural
    // width instead so a wide diagram scrolls rather than becoming unreadable.
    const svg = container.querySelector('svg') as SVGElement | null
    const natural = svg?.style?.maxWidth
    if (svg && natural) {
      svg.style.width = natural
      svg.style.maxWidth = 'none'
      svg.removeAttribute('width')
    }
    return
  }
  container.className = 'peernotes-mermaid peernotes-mermaid-failed'
  container.appendChild(codeBlock(source))
  const line = document.createElement('div')
  line.className = 'peernotes-mermaid-error'
  line.textContent = `Diagram could not be drawn: ${result.error}`
  container.appendChild(line)
}

/** Record the rendered height of a diagram container (ignored when unmeasurable). */
export function rememberHeight(container: HTMLElement, source: string, theme: DiagramTheme): void {
  const h = (container as { offsetHeight?: number }).offsetHeight
  if (typeof h === 'number' && h > 0) heights.set(key(source, theme), h)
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

/**
 * Draw every `div.mermaid` placeholder under `root` (Reading mode). Cached
 * diagrams are filled at once; others show their source until drawn.
 * `isCurrent` returning false drops late results (a newer render or another
 * mode replaced the pane). Does nothing, and loads nothing, without placeholders.
 */
export async function renderDiagrams(root: HTMLElement, isCurrent: () => boolean = () => true): Promise<void> {
  const placeholders = Array.from(root.querySelectorAll<HTMLElement>('.mermaid'))
  if (placeholders.length === 0) return
  const theme = pickTheme(root)
  const jobs: Promise<void>[] = []
  for (const el of placeholders) {
    const source = el.textContent ?? ''
    const hit = cachedDiagram(source, theme)
    if (hit) {
      fillDiagram(el, source, hit)
      continue
    }
    fillPending(el, source)
    jobs.push(
      renderDiagram(source, theme).then((result) => {
        if (!isCurrent()) return
        fillDiagram(el, source, result)
        rememberHeight(el, source, theme)
      })
    )
  }
  await Promise.all(jobs)
}
