import { useEffect, useRef, useState } from 'react'
import { call, onEvent } from './api'
import { errorMessages } from './labels'

type UpdateState =
  | { state: 'idle' | 'checking' | 'up-to-date' }
  | { state: 'downloading'; percent: number }
  | { state: 'ready'; version: string; notesUrl: string }
  | { state: 'available'; version: string; notesUrl: string; action: 'open-release-page' }
  | { state: 'failed'; reason: string }

export type UpdateStatus = UpdateState & {
  installedVersion: string
  channel: 'stable' | 'beta'
  autoCheck: boolean
  lastCheck: number | null
}

export function useUpdateStatus() {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const revision = useRef(0)
  useEffect(() => {
    let alive = true
    const current = revision.current
    const off = onEvent((name, data) => {
      if (name === 'app.update.changed') {
        revision.current++
        setStatus(data as UpdateStatus)
      }
    })
    void call<UpdateStatus>('app.update.status')
      .then((s) => {
        if (alive && current === revision.current) setStatus(s)
      })
      .catch(() => {
        /* A later check can retry main-process communication. */
      })
    return () => {
      alive = false
      off()
    }
  }, [])
  return { status, setStatus }
}

export function updateResult(status: UpdateStatus | null): string {
  if (!status) return ''
  switch (status.state) {
    case 'checking':
      return 'Checking…'
    case 'downloading':
      return `Downloading… ${Math.round(status.percent)}%`
    case 'up-to-date':
      return "You're up to date"
    case 'ready':
      return 'Update ready'
    case 'available':
      return `Version ${status.version} is available`
    case 'failed':
      return status.reason === 'unverified' ? errorMessages.UPDATE_UNVERIFIED : errorMessages.UPDATE_FAILED
    default:
      return ''
  }
}

export async function updateAction(status: UpdateStatus | null): Promise<UpdateStatus | null> {
  if (status?.state === 'ready') return call<UpdateStatus>('app.update.install')
  if (status?.state === 'available') {
    await call('app.openExternal', { url: status.notesUrl })
    return status
  }
  return call<UpdateStatus>('app.update.check')
}
