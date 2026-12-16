const REFERENCE = 'a.pn-footnote-ref'
const BACKLINK = 'a.pn-footnote-back'

export function bindReadingFootnotes(pane: HTMLElement, mobile: boolean) {
  let popup: HTMLDivElement | undefined
  let reference: HTMLAnchorElement | undefined

  const clear = () => {
    popup?.remove()
    popup = undefined
    reference = undefined
  }

  const destination = (link: HTMLAnchorElement) => {
    const hash = link.getAttribute('href')
    return hash && /^#pn-fn(?:ref)?-\d+(?:-\d+)?$/.test(hash) ? pane.querySelector<HTMLElement>(hash) : null
  }

  const show = (link: HTMLAnchorElement) => {
    if (link === reference) return
    clear()
    const body = destination(link)?.querySelector<HTMLElement>('.pn-footnote-body')
    if (!body) return
    const doc = pane.ownerDocument
    popup = doc.createElement('div')
    popup.className = 'pn-footnote-popup'
    const preview = doc.createElement('div')
    preview.textContent = body.innerText || body.textContent
    preview.setAttribute('aria-hidden', 'true')
    popup.append(preview)
    let jump: HTMLAnchorElement | undefined
    if (mobile) {
      jump = doc.createElement('a')
      jump.className = 'pn-footnote-jump'
      jump.href = link.hash
      jump.textContent = 'Go to footnote'
      jump.setAttribute('aria-describedby', body.id)
      popup.append(jump)
    }
    reference = link
    pane.append(popup)
    const anchor = link.getBoundingClientRect()
    const { width, height } = popup.getBoundingClientRect()
    const { clientWidth, clientHeight } = doc.documentElement
    popup.style.left = `${Math.max(8, Math.min(anchor.left, clientWidth - width - 8))}px`
    popup.style.top = `${Math.max(8, anchor.bottom + height + 8 <= clientHeight ? anchor.bottom : anchor.top - height)}px`
    jump?.focus({ preventScroll: true })
  }

  if (!mobile) {
    const showReference = (event: Event) => {
      const link = (event.target as Element | null)?.closest<HTMLAnchorElement>(REFERENCE)
      if (link) show(link)
    }
    const leaveReference = (event: PointerEvent | FocusEvent) => {
      if (
        reference?.contains(event.relatedTarget as Node | null) ||
        popup?.contains(event.relatedTarget as Node | null)
      )
        return
      if (event.type === 'pointerout' && pane.ownerDocument.activeElement === reference) return
      clear()
    }
    pane.addEventListener('pointerover', showReference)
    pane.addEventListener('focusin', showReference)
    pane.addEventListener('pointerout', leaveReference)
    pane.addEventListener('focusout', leaveReference)
  }
  pane.addEventListener(
    'scroll',
    (event) => {
      if (!popup?.contains(event.target as Node | null)) clear()
    },
    true
  )

  pane.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !reference) return
    const link = reference
    clear()
    if (mobile) link.focus({ preventScroll: true })
    event.stopPropagation()
    event.preventDefault()
  })

  return {
    clear,
    click(event: MouseEvent): boolean {
      const link = (event.target as Element | null)?.closest<HTMLAnchorElement>(
        `${REFERENCE}, ${BACKLINK}, a.pn-footnote-jump`
      )
      if (!link) {
        if (!popup?.contains(event.target as Node | null)) clear()
        return false
      }
      event.preventDefault()
      if (mobile && event.detail > 0 && link.matches(REFERENCE)) {
        show(link)
        return true
      }
      const target = destination(link)
      clear()
      // A back-link can point into a callout the reader closed in the meantime.
      for (let parent = target?.parentElement; parent && parent !== pane; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true
      }
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'nearest' })
      return true
    }
  }
}
