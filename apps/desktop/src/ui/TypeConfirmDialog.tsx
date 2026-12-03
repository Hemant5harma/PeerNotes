import React, { useEffect, useRef, useState } from 'react'

export interface TypeConfirmDialogProps {
  open: boolean
  title: string
  message: React.ReactNode
  /** The text the person must type (trimmed, case-insensitive); an empty value falls back to "delete". */
  expected: string
  confirmLabel?: string
  cancelLabel?: string
  onConfirm: () => void
  onCancel: () => void
}

/**
 * A destructive confirmation that cannot be dismissed by a stray click: the
 * person must type the expected text (e.g. the space name) before the button
 * enables. Used for actions that cannot be undone (leave / delete a space).
 */
export function TypeConfirmDialog({
  open,
  title,
  message,
  expected,
  confirmLabel = 'Delete',
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel
}: TypeConfirmDialogProps) {
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (open) {
      setValue('')
      const raf = requestAnimationFrame(() => inputRef.current?.focus())
      return () => cancelAnimationFrame(raf)
    }
  }, [open])

  if (!open) return null

  const phrase = expected.trim() || 'delete'
  const matches = value.trim().toLowerCase() === phrase.toLowerCase()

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
        <div className="modal-body">
          <div className="modal-message">{message}</div>
          <div className="form-row">
            <label htmlFor="peernotes-type-confirm-input">
              Type <strong>{phrase}</strong> to confirm
            </label>
            <input
              id="peernotes-type-confirm-input"
              ref={inputRef}
              className="text-input"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && matches) {
                  e.preventDefault()
                  onConfirm()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  onCancel()
                }
              }}
            />
          </div>
        </div>
        <div className="modal-actions">
          <button ref={cancelRef} className="button-secondary" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button className="button-danger" onClick={onConfirm} disabled={!matches}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
