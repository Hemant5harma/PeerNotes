import React, { useEffect, useRef } from 'react'

export interface ConfirmDialogProps {
  open: boolean
  title: string
  message: React.ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** 'danger' (default, red) for destructive actions; 'primary' for everything else. */
  tone?: 'danger' | 'primary'
  onConfirm: () => void
  onCancel: () => void
}

/**
 * In-app replacement for `window.confirm`. Esc / overlay click / the Cancel
 * button all cancel; the destructive action is on a red button. Focus lands on
 * Cancel so pressing Enter never deletes by accident.
 */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Delete',
  cancelLabel = 'Cancel',
  tone = 'danger',
  onConfirm,
  onCancel
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (open) {
      const raf = requestAnimationFrame(() => cancelRef.current?.focus())
      return () => cancelAnimationFrame(raf)
    }
  }, [open])

  if (!open) return null

  return (
    <div
      className="modal-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div
        className="modal"
        role="alertdialog"
        aria-label={title}
        aria-modal="true"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            onCancel()
          }
        }}
      >
        <div className="modal-header">
          <h2 className="modal-title">{title}</h2>
          <button className="modal-close button-ghost" onClick={onCancel} aria-label="Close">
            ×
          </button>
        </div>
        {message != null && <div className="modal-body">{message}</div>}
        <div className="modal-actions">
          <button ref={cancelRef} className="button-secondary" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button className={tone === 'danger' ? 'button-danger' : 'button-primary'} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
