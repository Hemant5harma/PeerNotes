// Git backup — renderer-side helpers: types, status hook, copy.
// The GitHub token is never handled here after entry: it goes to the main
// process (safeStorage) through app.backupSetToken and is not readable again.
import { useCallback, useEffect, useState } from 'react'
import { ApiError, call } from '../../api'
import { useBackendEvent } from '../../hooks/useBackendEvent'

export type BackupState = 'off' | 'ok' | 'running' | 'paused' | 'taken-over' | 'diverged' | 'error'

export interface BackupStatus {
  configured: boolean
  enabled: boolean
  state: BackupState
  running: boolean
  progress?: { phase: string; done?: number; total?: number } | null
  paused?: boolean
  isBackupDevice: boolean
  backupDeviceLabel?: string | null
  lastSuccessAt?: string | null
  lastCommit?: string | null
  filesSkipped?: number
  error?: { code: string; message: string } | null
  nextRunAt?: string | null
  repoUrl?: string
  branch?: string
  mode?: 'encrypted' | 'readable'
  hideNames?: boolean
  authKind?: 'token' | 'ssh'
  spaceIds?: string[]
  attachmentLimitMB?: number
  dailyAt?: string
}

export interface TokenState {
  hasToken: boolean
  stored: boolean
  encryptionAvailable: boolean
  weakStorage: boolean
}

export interface BackupReport {
  at: string
  commit: string | null
  counts: { changed: number; added: number; removed: number }
  skipped: { spaceId: string; hash: string; name?: string; size?: number; reason: string }[]
  warnings: { code: string; spaceId?: string }[]
}

export interface SpaceRow {
  spaceId: string
  name: string
  kind: 'personal' | 'shared' | null
  role: string | null
  writable: boolean
}

export const OFF_STATUS: BackupStatus = {
  configured: false,
  enabled: false,
  state: 'off',
  running: false,
  isBackupDevice: false
}

/** Live backup status: loaded once, then kept fresh by the `backup.changed` event. */
export function useBackupStatus(): { status: BackupStatus | null; refresh: () => Promise<void> } {
  const [status, setStatus] = useState<BackupStatus | null>(null)
  const refresh = useCallback(async () => {
    try {
      setStatus(await call<BackupStatus>('backup.status', {}))
    } catch {
      setStatus(OFF_STATUS)
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  useBackendEvent('backup.changed', (data) => {
    if (data && typeof data === 'object') setStatus(data as BackupStatus)
  })
  return { status, refresh }
}

/** Re-renders every `ms` so relative times stay current. */
export function useTick(ms = 30_000): number {
  const [n, setN] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setN((v) => v + 1), ms)
    return () => clearInterval(id)
  }, [ms])
  return n
}

export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'never'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return 'never'
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 45) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date(t))
}

export function futureTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'not scheduled'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return 'not scheduled'
  const m = Math.round((t - now) / 60000)
  if (m <= 1) return 'in a minute'
  if (m < 60) return `in ${m} min`
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date(t))
}

export function formatBytes(bytes: number | undefined): string {
  if (typeof bytes !== 'number') return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export type FixKind = 'token' | 'retry' | 'git' | null

/** "Backup failed: reason" copy: what failed, and how to fix it. */
export function fixCopy(err: { code: string; message: string } | null | undefined): { text: string; fix: FixKind } {
  if (!err) return { text: "Backup didn't finish. Try again.", fix: 'retry' }
  switch (err.code) {
    case 'AUTH':
      return {
        text: 'GitHub rejected the token. It may have expired, or it does not have access to this repository. Change the token, then back up again.',
        fix: 'token'
      }
    case 'NOT_FOUND':
      return {
        text: "The repository wasn't found. Check the address, and that your token can open this repository.",
        fix: 'token'
      }
    case 'REPO_PUBLIC':
      return {
        text: 'This repository is public, so anyone could read your notes. Make it private on GitHub (repository Settings, then Danger zone), then back up again.',
        fix: 'retry'
      }
    case 'NO_KEY':
      return {
        text: 'The backup key is missing on this device. Restore it from your backup key file, or take over backups on the device that has it.',
        fix: null
      }
    case 'TOOL_MISSING':
      return { text: "Git isn't installed on this computer. Install Git, or switch to a GitHub token.", fix: 'git' }
    case 'NETWORK':
      return {
        text: "Couldn't reach the server. Check your internet connection. PeerNotes will try again.",
        fix: 'retry'
      }
    default:
      return { text: err.message || "Backup didn't finish. Try again.", fix: 'retry' }
  }
}

export function stateLabel(s: BackupStatus, now = Date.now()): string {
  switch (s.state) {
    case 'ok':
      return s.lastSuccessAt ? `Backed up ${relativeTime(s.lastSuccessAt, now)}` : 'Ready. No backup yet'
    case 'running': {
      const p = s.progress
      if (p && p.phase === 'write' && typeof p.done === 'number' && typeof p.total === 'number')
        return `Backing up · ${p.done} of ${p.total} files`
      return 'Backing up…'
    }
    case 'paused':
      return 'Backups paused'
    case 'taken-over':
      return `Backups now run on ${s.backupDeviceLabel || 'another device'}`
    case 'diverged':
      return 'Repository changed outside PeerNotes'
    case 'error':
      return 'Backup failed'
    default:
      return 'Git backup is off'
  }
}

/** Browser URL for a repository (GitHub only), or null (local paths, other hosts). */
export function repoWebUrl(repoUrl: string | undefined): string | null {
  if (!repoUrl) return null
  const m = repoUrl.match(
    /^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i
  )
  return m ? `https://github.com/${m[1]}/${m[2]}` : null
}

export function errText(e: unknown): string {
  if (e instanceof ApiError) return e.message
  return 'Something went wrong. Your saved notes are safe.'
}

// --- opening Settings on a given backup view (command palette) --------------
export type BackupView = 'status' | 'restore'
let pendingView: BackupView | null = null
export function requestBackupView(v: BackupView): void {
  pendingView = v
}
export function peekBackupView(): BackupView | null {
  return pendingView
}
export function takeBackupView(): BackupView | null {
  const v = pendingView
  pendingView = null
  return v
}

// --- Esc handling: Settings must not close while a backup dialog is open -----
let openModals = 0
export function isBackupModalOpen(): boolean {
  return openModals > 0
}
export function useModalGuard(active = true): void {
  useEffect(() => {
    if (!active) return
    openModals++
    return () => {
      openModals--
    }
  }, [active])
}
