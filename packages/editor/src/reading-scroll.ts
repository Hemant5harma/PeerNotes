export type ScrollDirection = 'up' | 'down'
const SCROLL_REPORT_MS = 150

export function readingLineAtTop(pane: HTMLElement): number {
  const top = pane.getBoundingClientRect().top
  let visible: HTMLElement | undefined
  let lastLine = 1
  for (const block of Array.from(pane.querySelectorAll<HTMLElement>('[data-pn-line]'))) {
    // A list or quote can span the top edge while its first items are above it.
    // Use the first visible item inside it when there is a more precise line.
    if (visible && !visible.contains(block)) break
    lastLine = Number(block.dataset.pnLine)
    if (block.getBoundingClientRect().bottom > top) visible = block
  }
  return visible ? Number(visible.dataset.pnLine) : lastLine
}

export function readingOutlineLine(pane: HTMLElement): number {
  const { top, bottom } = pane.getBoundingClientRect()
  let previous = 0
  const headings = pane.querySelectorAll<HTMLElement>(':is(h1,h2,h3,h4,h5,h6)[data-pn-line]')
  for (const heading of Array.from(headings)) {
    const bounds = heading.getBoundingClientRect()
    if (bounds.bottom <= bounds.top) continue
    if (bounds.top >= bottom) break
    const line = Number(heading.dataset.pnLine)
    if (bounds.bottom > top) return line
    previous = line
  }
  return previous
}

/** Coalesce reversals during the interval and report the latest direction. */
export function watchReadingScroll(pane: HTMLElement, report: (direction: ScrollDirection) => void) {
  let top = Math.max(0, pane.scrollTop)
  let height = pane.clientHeight
  let direction: ScrollDirection | undefined
  let reported: ScrollDirection | undefined
  let lastReport = -Infinity
  let timer: ReturnType<typeof setTimeout> | undefined

  function send() {
    timer = undefined
    if (!direction || direction === reported) return
    const elapsed = performance.now() - lastReport
    if (elapsed < SCROLL_REPORT_MS) {
      timer = setTimeout(send, Math.ceil(SCROLL_REPORT_MS - elapsed))
      return
    }
    lastReport = performance.now()
    reported = direction
    report(direction)
  }

  function onScroll() {
    const next = Math.max(0, pane.scrollTop)
    // Hiding the native bar expands the pane and can clamp scrollTop near
    // the end of a note. That viewport change is not a reversal by the reader.
    if (height !== pane.clientHeight) {
      height = pane.clientHeight
      top = next
      return
    }
    if (next === top) return
    direction = next > top ? 'down' : 'up'
    top = next
    if (timer === undefined) send()
  }

  function reset() {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    top = Math.max(0, pane.scrollTop)
    height = pane.clientHeight
    direction = undefined
    reported = undefined
  }

  pane.addEventListener('scroll', onScroll, { passive: true })
  // A tap shows the host toolbar even if the next scroll stays in the same direction.
  pane.addEventListener('click', reset, true)
  return {
    reset,
    destroy() {
      reset()
      pane.removeEventListener('scroll', onScroll)
      pane.removeEventListener('click', reset, true)
    }
  }
}
