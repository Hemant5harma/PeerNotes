import React, { useEffect, useId, useRef } from 'react'

export function Modal({
  title,
  children,
  actions,
  onClose,
  returnFocusTo,
  wide = false
}: {
  title: React.ReactNode
  children: React.ReactNode
  actions?: React.ReactNode
  onClose: () => void
  returnFocusTo?: HTMLElement | null
  wide?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const titleId = useId()

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const previous = returnFocusTo?.isConnected ? returnFocusTo : document.activeElement
    const focusable = el.querySelectorAll<HTMLElement>('button, input, textarea, select, [href]')
    if (focusable.length) focusable[0].focus()
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [returnFocusTo])

  return (
    <div
      className="modal-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className={`modal ${wide ? 'modal-wide' : ''}`}
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(e) => {
          if (e.key !== 'Tab') return
          const controls = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>('button, input, textarea, select, [href]')
          ).filter(
            (control) =>
              !control.hasAttribute('disabled') && control.tabIndex >= 0 && control.getClientRects().length > 0
          )
          const first = controls[0]
          const last = controls[controls.length - 1]
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault()
            last?.focus()
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault()
            first?.focus()
          }
        }}
      >
        <div className="modal-header">
          <h2 className="modal-title" id={titleId}>
            {title}
          </h2>
          <button className="modal-close button-ghost" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {actions ? <div className="modal-actions">{actions}</div> : null}
      </div>
    </div>
  )
}
