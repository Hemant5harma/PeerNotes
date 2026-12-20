import type { EditorView } from '@codemirror/view'
import type { EditorMode } from './editor.ts'
import { liveLinkAt } from './live-preview.ts'
import { markdownPreviewSource, renderMarkdown, splitWikilinkTarget, type EmbedResolvers } from './markdown.ts'

export interface WikilinkNote {
  title: string
  body: string
}

export function buildWikilinkPreview(note: WikilinkNote, heading: string, attachments: EmbedResolvers = {}) {
  const excerpt = markdownPreviewSource(note.body, heading)
  return {
    title: note.title,
    html: renderMarkdown(excerpt, {
      ...attachments,
      mermaid: false,
      attachmentImagesOnly: true
    }).html
  }
}

const HINT_KEY = 'peernotes.liveLinkHintCount'

export function takeLiveLinkHint(storage: Pick<Storage, 'getItem' | 'setItem'>): boolean {
  const stored = Number(storage.getItem(HINT_KEY))
  const count = Number.isSafeInteger(stored) && stored >= 0 ? stored : 0
  if (count >= 3) return false
  storage.setItem(HINT_KEY, String(count + 1))
  return true
}

function showNear(element: HTMLElement, rect: DOMRect) {
  const win = element.ownerDocument.defaultView!
  element.showPopover()
  const width = element.offsetWidth
  const height = element.offsetHeight
  const left = Math.min(rect.left, win.innerWidth - width - 8)
  const top = rect.bottom + height <= win.innerHeight - 8 ? rect.bottom : rect.top - height
  element.style.left = `${Math.max(8, left)}px`
  element.style.top = `${Math.max(8, top)}px`
}

function readingLink(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLElement>('[data-wikilink]') : null
}

export function bindWikilinkHover(
  root: HTMLElement,
  view: EditorView,
  mode: () => EditorMode,
  loadNote: (target: string) => Promise<WikilinkNote | null>,
  attachments: EmbedResolvers
) {
  const doc = root.ownerDocument
  const win = doc.defaultView!
  const listeners = new AbortController()
  const { signal } = listeners
  const shortcut = /Mac/i.test(win.navigator.platform) ? 'Cmd' : 'Ctrl'
  const panel = doc.createElement('div')
  panel.className = 'pn-wikilink-preview'
  panel.setAttribute('popover', 'manual')
  // Not 'dialog': it is always in the page, and hosts turn their shortcuts off while a dialog exists.
  panel.setAttribute('role', 'group')
  const title = doc.createElement('strong')
  const body = doc.createElement('div')
  body.className = 'peernotes-reading pn-wikilink-preview-body'
  const open = doc.createElement('button')
  open.type = 'button'
  open.className = 'button-secondary'
  open.textContent = 'Open'
  panel.append(title, body, open)
  const hint = doc.createElement('div')
  hint.className = 'tooltip-content pn-link-hint'
  hint.setAttribute('popover', 'manual')
  hint.setAttribute('role', 'status')
  root.append(panel, hint)

  let active: { target: string; rect: DOMRect; returnFocus?: HTMLElement } | undefined
  let shown = false
  let pending: ReturnType<typeof setTimeout> | undefined
  let leaving: ReturnType<typeof setTimeout> | undefined
  let hintTimer: ReturnType<typeof setTimeout> | undefined
  let lastPointer: PointerEvent | undefined
  let dismissed: string | undefined
  let plainLinkDown: MouseEvent | undefined

  function clearPreview() {
    clearTimeout(pending)
    pending = undefined
    clearTimeout(leaving)
    if (shown) {
      const focused = panel.contains(doc.activeElement)
      if (panel.matches(':popover-open')) panel.hidePopover()
      body.replaceChildren()
      if (focused) (active?.returnFocus ?? view.contentDOM).focus({ preventScroll: true })
      shown = false
    }
    active = undefined
  }

  function hideHint() {
    if (hint.matches(':popover-open')) hint.hidePopover()
  }

  function clear() {
    clearPreview()
    clearTimeout(hintTimer)
    hideHint()
  }

  async function showPreview(request: NonNullable<typeof active>) {
    pending = undefined
    try {
      const note = await loadNote(request.target)
      if (active !== request) return
      if (!note) {
        dismissed = request.target
        clearPreview()
        return
      }
      const preview = buildWikilinkPreview(note, splitWikilinkTarget(request.target).heading, attachments)
      title.textContent = preview.title
      panel.setAttribute('aria-label', preview.title)
      open.setAttribute('aria-label', `Open ${preview.title}`)
      body.innerHTML = preview.html
      body.querySelectorAll('a[href]').forEach((link) => link.removeAttribute('href'))
      body.querySelectorAll('.pn-code-copy').forEach((copy) => copy.remove())
      body.querySelectorAll('button').forEach((button) => button.replaceWith(...Array.from(button.childNodes)))
      showNear(panel, request.rect)
      shown = true
      if (request.returnFocus) open.focus({ preventScroll: true })
    } catch {
      // The note may be unavailable while syncing.
      if (active === request) {
        dismissed = request.target
        clearPreview()
      }
    }
  }

  function startPreview(target: string, rect: DOMRect, delay: number, returnFocus?: HTMLElement) {
    clear()
    const request = { target, rect, returnFocus }
    active = request
    if (delay) pending = setTimeout(() => void showPreview(request), delay)
    else void showPreview(request)
  }

  function leave() {
    clearTimeout(leaving)
    if (shown) {
      // Keep the Open button reachable while crossing from the link to the popover.
      leaving = setTimeout(clearPreview, 150)
    } else {
      clearPreview()
    }
  }

  function linkAtPointer(event: MouseEvent) {
    if (!(event.target instanceof Node) || !view.contentDOM.contains(event.target)) return null
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
    return pos === null ? null : liveLinkAt(view, pos)
  }

  function hover(event: PointerEvent, modifier: boolean) {
    clearTimeout(leaving)
    if (panel.contains(event.target as Node)) return
    const currentMode = mode()
    const link = currentMode === 'reading' ? readingLink(event.target) : null
    const live = currentMode === 'live' && (modifier || active) ? linkAtPointer(event) : null
    const target = link?.dataset.wikilink ?? (live?.kind === 'wikilink' ? live.target : undefined)
    if (dismissed !== target) dismissed = undefined
    if (!target) {
      leave()
      return
    }
    if (dismissed === target || (active?.target === target && !(modifier && pending))) return
    if (currentMode === 'live' && !modifier) {
      leave()
      return
    }
    const rect = link?.getBoundingClientRect() ?? new DOMRect(event.clientX, event.clientY, 0, 0)
    startPreview(target, rect, modifier ? 0 : 600)
  }

  root.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType === 'touch') return
      lastPointer = event
      hover(event, event.ctrlKey || event.metaKey)
    },
    { signal }
  )
  root.addEventListener(
    'pointerleave',
    () => {
      lastPointer = undefined
      dismissed = undefined
      leave()
    },
    { signal }
  )
  doc.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape' && (active || hint.matches(':popover-open'))) {
        dismissed = active?.target
        clear()
        if (root.contains(event.target as Node)) {
          event.preventDefault()
          event.stopPropagation()
        }
      } else if ((event.key === 'Control' || event.key === 'Meta') && lastPointer) {
        hover(lastPointer, true)
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !panel.contains(event.target as Node)) {
        const anchor = mode() === 'reading' ? readingLink(event.target) : null
        const live = mode() === 'live' && view.hasFocus ? liveLinkAt(view, view.state.selection.main.head) : null
        const target =
          anchor && root.contains(anchor) ? anchor.dataset.wikilink : live?.kind === 'wikilink' ? live.target : null
        const rect = target && (anchor?.getBoundingClientRect() ?? view.coordsAtPos(view.state.selection.main.head))
        if (target && rect) {
          event.preventDefault()
          event.stopPropagation()
          const origin = anchor ?? view.contentDOM
          startPreview(
            target,
            new DOMRect(rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top),
            0,
            origin
          )
        }
      }
    },
    { capture: true, signal }
  )
  root.addEventListener(
    'mousedown',
    (event) => {
      plainLinkDown = undefined
      if (panel.contains(event.target as Node)) return
      clearPreview()
      if (
        mode() === 'live' &&
        event.button === 0 &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !event.altKey &&
        linkAtPointer(event)
      ) {
        plainLinkDown = event
      }
    },
    { capture: true, signal }
  )
  root.addEventListener(
    'click',
    (event) => {
      const down = plainLinkDown
      plainLinkDown = undefined
      if (
        !down ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > 5
      )
        return
      try {
        if (!takeLiveLinkHint(win.localStorage)) return
      } catch {
        return
      }
      clearTimeout(hintTimer)
      hint.textContent = `${shortcut}+click to open`
      showNear(hint, new DOMRect(event.clientX, event.clientY, 0, 0))
      hintTimer = setTimeout(hideHint, 2500)
    },
    { capture: true, signal }
  )
  doc.addEventListener(
    'scroll',
    (event) => {
      if (event.target instanceof Node && !panel.contains(event.target)) clear()
    },
    { capture: true, signal }
  )
  win.addEventListener('resize', clear, { signal })
  open.addEventListener(
    'click',
    () => {
      const target = active?.target
      clear()
      if (target) root.dispatchEvent(new CustomEvent('peernotes:open-wikilink', { detail: { target }, bubbles: true }))
    },
    { signal }
  )

  return {
    clear,
    destroy() {
      clear()
      listeners.abort()
      panel.remove()
      hint.remove()
    }
  }
}
