import React, { useEffect, useState } from 'react'
import { call, onEvent } from '../api'
import { userMessage } from '../labels'
import { updateAction, updateResult, useUpdateStatus } from '../updates'

export function UpdateRequired({ spaceId }: { spaceId: string | null }) {
  const { status, setStatus } = useUpdateStatus()
  const [requiredSpace, setRequiredSpace] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    async function load() {
      try {
        const spaces = await call<{ spaceId: string; state: string }[]>('sync.status')
        if (alive)
          setRequiredSpace(spaces.find((s) => s.spaceId === spaceId && s.state === 'update-required')?.spaceId ?? null)
      } catch {
        /* Keep the last known sync state during temporary failures. */
      }
    }
    void load()
    const timer = setInterval(() => void load(), 5000)
    const off = onEvent((name) => {
      if (name === 'space.changed' || name === 'sync.changed') void load()
    })
    return () => {
      alive = false
      clearInterval(timer)
      off()
    }
  }, [spaceId])
  if (!spaceId || requiredSpace !== spaceId) return null
  return (
    <div className="editor-banner warning update-banner" aria-live="polite">
      <button
        className="button-primary"
        disabled={busy || status?.state === 'downloading' || status?.state === 'checking'}
        onClick={async () => {
          setBusy(true)
          setError('')
          try {
            setStatus(await updateAction(status))
          } catch (e) {
            setError(userMessage(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        Update to keep syncing this space
      </button>
      <span>{error || updateResult(status)}</span>
    </div>
  )
}
