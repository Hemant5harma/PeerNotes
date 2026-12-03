import React, { useEffect, useRef, useState } from 'react'

export interface TextInputDialogProps {
  open: boolean
  title: string
  label: string
  placeholder?: string
  initialValue?: string
  submitLabel?: string
  cancelLabel?: string
  submitError?: string | null
  /** Return an error message when the value is invalid, or null/undefined when valid. */
  validate?: (value: string) => string | null
  onSubmit: (value: string) => void | Promise<void>
  onCancel: () => void
}

/**
 * In-app replacement for `window.prompt`. Enter submits (when valid), Esc
 * cancels, the input is auto-focused, and an empty name is rejected.
 */
export function TextInputDialog({
  open,
  title,
  label,
  placeholder,
  initialValue = '',
  submitLabel = 'Create',
  cancelLabel = 'Cancel',
  validate,
  submitError,
  onSubmit,
  onCancel
}: TextInputDialogProps) {
  const [value, setValue] = useState(initialValue)
  const [submitting, setSubmitting] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setValue(initialValue)
      const raf = requestAnimationFrame(() => inputRef.current?.focus())
      return () => cancelAnimationFrame(raf)
    }
  }, [open, initialValue])

  if (!open) return null

  const trimmed = value.trim()
  const error = validate ? validate(trimmed) : null
  const canSubmit = trimmed.length > 0 && !error

  async function submit() {
    if (!canSubmit || submitting) return
    setSubmitting(true)
    try {
      await onSubmit(trimmed)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="modal-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal-header">
          <h2 className="modal-title">{title}</h2>
          <button className="modal-close button-ghost" onClick={onCancel} aria-label="Close">
            ×
          </button>
        </div>
        <div className="modal-body">
          <div className="form-row">
            <label htmlFor="peernotes-text-input-dialog">{label}</label>
            <input
              id="peernotes-text-input-dialog"
              ref={inputRef}
              className="text-input"
              value={value}
              aria-invalid={!!(error || submitError)}
              aria-describedby={error || submitError ? 'peernotes-text-input-error' : undefined}
              placeholder={placeholder}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  submit()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  onCancel()
                }
              }}
            />
            {error || submitError ? (
              <div id="peernotes-text-input-error" className="error-text" role="alert">
                {error || submitError}
              </div>
            ) : null}
          </div>
        </div>
        <div className="modal-actions">
          <button className="button-secondary" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button className="button-primary" onClick={submit} disabled={!canSubmit || submitting}>
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
