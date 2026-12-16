import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'

export interface Toast {
  id: string
  message: string
  action?: { label: string; onClick: () => void }
  /** Auto-hide delay in ms. Defaults to 4000; Undo toasts use 6000. */
  durationMs?: number
}

interface ToastsApi {
  add: (toast: Omit<Toast, 'id'>) => void
  remove: (id: string) => void
}

const ToastsContext = createContext<ToastsApi | null>(null)

export function ToastsProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const timeouts = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  const schedule = useCallback((id: string, durationMs: number) => {
    timeouts.current.set(
      id,
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id))
      }, durationMs)
    )
  }, [])

  const add = useCallback(
    (toast: Omit<Toast, 'id'>) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const item: Toast = { durationMs: 4000, ...toast, id }
      setToasts((prev) => {
        const next = [...prev, item]
        if (next.length > 3) next.shift()
        return next
      })
      schedule(id, item.durationMs ?? 4000)
    },
    [schedule]
  )

  const remove = useCallback((id: string) => {
    const t = timeouts.current.get(id)
    if (t) clearTimeout(t)
    timeouts.current.delete(id)
    setToasts((prev) => prev.filter((toast) => toast.id !== id))
  }, [])

  useEffect(() => {
    const timers = timeouts.current
    return () => {
      timers.forEach((t) => clearTimeout(t))
    }
  }, [])

  return (
    <ToastsContext.Provider value={{ add, remove }}>
      {children}
      <Toasts toasts={toasts} onDismiss={remove} />
    </ToastsContext.Provider>
  )
}

export function useToasts(): ToastsApi {
  const ctx = useContext(ToastsContext)
  if (!ctx) throw new Error('useToasts must be used inside ToastsProvider')
  return ctx
}

function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: string) => void }) {
  return (
    <div className="toasts-root" aria-live="polite" aria-atomic="true">
      {toasts.map((toast) => (
        <div key={toast.id} className="toast-item">
          <span className="toast-message">{toast.message}</span>
          <div className="toast-actions">
            {toast.action ? (
              <button
                className="toast-action-button"
                onClick={() => {
                  toast.action?.onClick()
                  onDismiss(toast.id)
                }}
              >
                {toast.action.label}
              </button>
            ) : null}
            <button className="toast-close-button" aria-label="Dismiss" onClick={() => onDismiss(toast.id)}>
              ×
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
