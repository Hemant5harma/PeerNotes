import { useEffect, useRef } from 'react'
import { call } from '../../api'
import { registerCommand, run } from '../../commands'
import { useBackendEvent } from '../../hooks/useBackendEvent'
import { useToasts } from '../../hooks/useToasts'
import { errText, fixCopy, repoWebUrl, requestBackupView, type BackupState, type BackupStatus } from './backupApi'

/**
 * Always mounted. Registers the backup commands and raises the one notification
 * the plan allows: a backup that failed after its retries ("Backup failed: ... Fix").
 */
export function BackupNotifier() {
  const { add: addToast } = useToasts()
  const last = useRef<{ state: BackupState; code: string }>({ state: 'off', code: '' })

  useBackendEvent('backup.changed', (data) => {
    const s = data as BackupStatus
    if (!s || typeof s !== 'object') return
    const code = s.error?.code ?? ''
    const prev = last.current
    last.current = { state: s.state, code }
    if (s.state === prev.state && code === prev.code) return
    if (s.state === 'error' || s.state === 'diverged') {
      const reason =
        s.state === 'diverged'
          ? 'the repository changed outside PeerNotes'
          : fixCopy(s.error)
              .text.split('.')[0]
              .replace(/^./, (c) => c.toLowerCase())
      addToast({
        message: `Backup failed: ${reason}`,
        durationMs: 8000,
        action: {
          label: 'Fix',
          onClick: () => {
            requestBackupView('status')
            run('settings.open')
          }
        }
      })
    }
  })

  useEffect(() => {
    registerCommand('backup.now', () => {
      call<BackupStatus & { ok: boolean; noop?: boolean }>('backup.now', {})
        .then((r) =>
          addToast({
            message: r.ok === false ? "Backup didn't finish" : r.noop ? 'Already backed up. Nothing new' : 'Backed up'
          })
        )
        .catch((e) =>
          addToast({
            message: `Backup didn't start: ${errText(e).replace(/[.\s]+$/, '')}`,
            action: {
              label: 'Set up',
              onClick: () => {
                requestBackupView('status')
                run('settings.open')
              }
            }
          })
        )
    })
    registerCommand('backup.open', () => {
      call<BackupStatus>('backup.status', {})
        .then((s) => {
          const url = s.enabled ? repoWebUrl(s.repoUrl) : null
          if (url) void call('app.openExternal', { url }).catch(() => {})
          else
            addToast({
              message: s.enabled ? 'This backup repository has no web page to open' : "Git backup isn't set up yet"
            })
        })
        .catch(() => addToast({ message: "Git backup isn't available here" }))
    })
    registerCommand('backup.restore', () => {
      requestBackupView('restore')
      run('settings.open')
    })
  }, [addToast])

  return null
}
