import {
  AlertTriangle,
  ArchiveRestore,
  CheckCircle2,
  CloudUpload,
  KeyRound,
  Loader2,
  Pause,
  Play,
  ShieldCheck
} from 'lucide-react'
import React, { useCallback, useEffect, useState } from 'react'
import { call } from '../../api'
import { useToasts } from '../../hooks/useToasts'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import {
  errText,
  fixCopy,
  formatBytes,
  futureTime,
  relativeTime,
  repoWebUrl,
  stateLabel,
  takeBackupView,
  useBackupStatus,
  useModalGuard,
  useTick,
  type BackupReport,
  type BackupStatus,
  type TokenState
} from './backupApi'
import { RestoreFlow } from './RestoreFlow'
import { SetupWizard, Shell } from './SetupWizard'
import { TokenField } from './TokenField'
import './backup.css'

type Busy = null | 'now' | 'pause' | 'takeover' | 'disable' | 'token' | 'kit'

/** Settings → Backup: the Git backup status card, setup, restore and token management. */
export function BackupSection() {
  const { status, refresh } = useBackupStatus()
  const { add: addToast } = useToasts()
  const tick = useTick()
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState<string | null>(null)
  const [setupOpen, setSetupOpen] = useState(false)
  const [restoreOpen, setRestoreOpen] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [offOpen, setOffOpen] = useState(false)
  const [deleteLocal, setDeleteLocal] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [changeToken, setChangeToken] = useState(false)
  const [newToken, setNewToken] = useState('')
  const [tokenState, setTokenState] = useState<TokenState | null>(null)
  useModalGuard(offOpen || removeOpen)

  const loadToken = useCallback(() => {
    void call<TokenState>('app.backupTokenState', {})
      .then(setTokenState)
      .catch(() => {})
  }, [])
  useEffect(() => {
    loadToken()
    if (takeBackupView() === 'restore') setRestoreOpen(true)
  }, [loadToken])

  const now = Date.now() + tick * 0
  const s: BackupStatus | null = status
  const on = !!s && s.enabled

  async function act<T>(kind: Exclude<Busy, null>, fn: () => Promise<T>): Promise<T | undefined> {
    if (busy) return undefined
    setBusy(kind)
    setError(null)
    try {
      return await fn()
    } catch (e) {
      setError(errText(e))
      return undefined
    } finally {
      setBusy(null)
    }
  }

  async function backUpNow() {
    const r = await act('now', () => call<BackupStatus & { ok: boolean; noop?: boolean }>('backup.now', {}))
    if (r)
      addToast({
        message: r.ok === false ? "Backup didn't finish" : r.noop ? 'Already backed up. Nothing new' : 'Backed up'
      })
  }

  async function togglePause() {
    if (!s) return
    const pause = !s.paused
    const r = await act('pause', () => call<BackupStatus>('backup.pause', { paused: pause }))
    if (r) addToast({ message: pause ? 'Backups paused' : 'Backups resumed' })
  }

  async function takeOver(newBranch: boolean) {
    const r = await act('takeover', () => call<BackupStatus>('backup.takeOver', { newBranch }))
    if (r) addToast({ message: newBranch ? 'Started a new backup branch' : 'Backups now run on this computer' })
  }

  async function turnOff() {
    setOffOpen(false)
    const r = await act('disable', () => call<BackupStatus>('backup.disable', { deleteLocal }))
    if (r) addToast({ message: 'Git backup turned off' })
    setDeleteLocal(false)
  }

  async function saveNewToken() {
    const t = newToken.trim()
    if (!t) return
    const r = await act('token', () => call<TokenState>('app.backupSetToken', { token: t, persist: true }))
    if (r) {
      setTokenState(r)
      setNewToken('')
      setChangeToken(false)
      addToast({ message: 'Token changed' })
      if (s && s.state === 'error') void call('backup.now', {}).catch(() => {})
    }
  }

  async function removeToken() {
    setRemoveOpen(false)
    const r = await act('token', () => call<TokenState>('app.backupClearToken', {}))
    if (r) {
      setTokenState(r)
      addToast({ message: 'Token removed' })
    }
  }

  async function saveKit() {
    const r = await act('kit', () => call<{ canceled: boolean }>('app.saveRecoveryKit', {}))
    if (r && !r.canceled) addToast({ message: 'Backup key file saved' })
  }

  function openUrl(url: string) {
    void call('app.openExternal', { url }).catch(() => {})
  }

  const web = repoWebUrl(s?.repoUrl)
  const err = s?.state === 'error' ? fixCopy(s.error) : null

  return (
    <section className="settings-category backup-section" aria-labelledby="settings-sec-backup">
      <h3 id="settings-sec-backup" className="settings-category-title">
        Backup
      </h3>
      {error ? (
        <div className="error-text" role="alert">
          {error}
        </div>
      ) : null}

      {s === null ? (
        <div className="settings-row">
          <Loader2 size={16} className="spinner" aria-label="Loading" />
        </div>
      ) : !on ? (
        <div className="settings-row">
          <div className="settings-row-main">
            <div className="settings-row-text">
              <div className="settings-row-label">Git backup</div>
              <p className="settings-row-desc">
                Back up your notes to a private Git repository (like GitHub). Optional. Your notes stay on your devices
                too.
              </p>
            </div>
            <button className="button-primary" onClick={() => setSetupOpen(true)}>
              Set up Git backup
            </button>
          </div>
        </div>
      ) : (
        <div className="settings-row backup-card" data-backup-state={s.state}>
          <div className="backup-card-head">
            <span className={`backup-badge ${s.state}`} role="status">
              {s.state === 'running' ? (
                <Loader2 size={14} className="spinner" aria-hidden="true" />
              ) : s.state === 'ok' ? (
                <CheckCircle2 size={14} aria-hidden="true" />
              ) : s.state === 'paused' ? (
                <Pause size={14} aria-hidden="true" />
              ) : (
                <AlertTriangle size={14} aria-hidden="true" />
              )}
              {stateLabel(s, now)}
            </span>
          </div>

          {s.state === 'error' && err ? (
            <div className="backup-callout warn" role="alert">
              <AlertTriangle size={18} aria-hidden="true" />
              <div>
                <strong>Backup failed</strong>
                <p>{err.text}</p>
                <div className="backup-actions">
                  {err.fix === 'token' && s.authKind === 'token' ? (
                    <button className="button-secondary" onClick={() => setChangeToken(true)}>
                      Change token
                    </button>
                  ) : null}
                  <button className="button-secondary" onClick={backUpNow} disabled={busy !== null}>
                    Retry
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {s.state === 'diverged' ? (
            <div className="backup-callout warn" role="alert">
              <AlertTriangle size={18} aria-hidden="true" />
              <div>
                <strong>This repository changed outside PeerNotes</strong>
                <p>
                  Nothing was uploaded and nothing was overwritten. Start a new branch to keep backing up, or fix the
                  repository and try again.
                </p>
                <div className="backup-actions">
                  <button className="button-primary" onClick={() => void takeOver(true)} disabled={busy !== null}>
                    Use a new branch
                  </button>
                  <button className="button-secondary" onClick={backUpNow} disabled={busy !== null}>
                    Retry
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {s.state === 'taken-over' ? (
            <div className="backup-callout" role="status">
              <ShieldCheck size={18} aria-hidden="true" />
              <div>
                <strong>Backups now run on {s.backupDeviceLabel || 'another device'}</strong>
                <p>Only one device backs up to a repository at a time. You can make this computer the backup device.</p>
                <div className="backup-actions">
                  <button className="button-primary" onClick={() => void takeOver(false)} disabled={busy !== null}>
                    {busy === 'takeover' ? <Loader2 size={16} className="spinner" /> : null} Take over backups on this
                    computer
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          <dl className="backup-facts">
            <dt>Last backup</dt>
            <dd>
              {s.lastSuccessAt ? relativeTime(s.lastSuccessAt, now) : 'never'}
              {web && s.lastCommit ? (
                <>
                  {' '}
                  ·{' '}
                  <button className="backup-link" onClick={() => openUrl(`${web}/commit/${s.lastCommit}`)}>
                    View on GitHub
                  </button>
                </>
              ) : null}
            </dd>
            {s.isBackupDevice ? (
              <>
                <dt>Next backup</dt>
                <dd>{s.paused ? 'paused' : s.running ? 'running now' : futureTime(s.nextRunAt, now)}</dd>
              </>
            ) : null}
            <dt>Repository</dt>
            <dd>
              <span className="backup-repo">{s.repoUrl}</span>
              {web ? (
                <>
                  {' '}
                  ·{' '}
                  <button className="backup-link" onClick={() => openUrl(web)}>
                    Open
                  </button>
                </>
              ) : null}
            </dd>
            <dt>Privacy</dt>
            <dd>
              {s.mode === 'readable'
                ? 'Readable. The Git host can read your notes'
                : s.hideNames
                  ? 'Encrypted, names hidden'
                  : 'Encrypted, names visible'}
            </dd>
            <dt>Backup device</dt>
            <dd>{s.isBackupDevice ? 'This computer' : s.backupDeviceLabel || 'Another device'}</dd>
            {s.filesSkipped ? (
              <>
                <dt>Skipped</dt>
                <dd>
                  {s.filesSkipped} {s.filesSkipped === 1 ? 'file' : 'files'} too large ·{' '}
                  <button className="backup-link" onClick={() => setReportOpen(true)}>
                    View report
                  </button>
                </dd>
              </>
            ) : null}
          </dl>

          <div className="backup-actions">
            {s.isBackupDevice ? (
              <>
                <button className="button-primary" onClick={backUpNow} disabled={busy !== null || s.running}>
                  {busy === 'now' || s.running ? <Loader2 size={16} className="spinner" /> : <CloudUpload size={16} />}{' '}
                  Back up now
                </button>
                <button className="button-secondary" onClick={togglePause} disabled={busy !== null}>
                  {s.paused ? <Play size={16} /> : <Pause size={16} />} {s.paused ? 'Resume backups' : 'Pause backups'}
                </button>
              </>
            ) : null}
            <button className="button-secondary" onClick={() => setReportOpen(true)}>
              View report
            </button>
            <button className="button-danger" onClick={() => setOffOpen(true)} disabled={busy !== null}>
              Turn off…
            </button>
          </div>
        </div>
      )}

      {on && s?.mode === 'encrypted' ? (
        <div className="settings-row">
          <div className="settings-row-main">
            <div className="settings-row-text">
              <div className="settings-row-label">Backup key</div>
              <p className="settings-row-desc">
                Your backup is encrypted. To restore it on a new computer you'll need your backup key file and your
                24-word phrase.
              </p>
            </div>
            <button className="button-secondary" onClick={saveKit} disabled={busy !== null}>
              <KeyRound size={16} /> Save backup key file…
            </button>
          </div>
        </div>
      ) : null}

      {on && s?.authKind === 'token' ? (
        <div className="settings-row">
          <div className="settings-row-main">
            <div className="settings-row-text">
              <div className="settings-row-label">GitHub token</div>
              <p className="settings-row-desc">
                {tokenState?.hasToken
                  ? 'Saved on this computer with secure storage. It is never shown again.'
                  : 'No token on this computer. Add one to keep backing up.'}
                {tokenState?.weakStorage
                  ? ' No system keyring was found, so protection is weak. Using SSH is safer.'
                  : ''}
                {tokenState && !tokenState.encryptionAvailable
                  ? " Secure storage isn't available, so the token is lost when PeerNotes closes."
                  : ''}
              </p>
            </div>
            <div className="backup-actions">
              <button className="button-secondary" onClick={() => setChangeToken((v) => !v)}>
                {tokenState?.hasToken ? 'Change token' : 'Add token'}
              </button>
              {tokenState?.hasToken ? (
                <button className="button-secondary" onClick={() => setRemoveOpen(true)}>
                  Remove token
                </button>
              ) : null}
            </div>
          </div>
          {changeToken ? (
            <div className="backup-token-edit">
              <TokenField value={newToken} onChange={setNewToken} autoFocus onEnter={saveNewToken} />
              <div className="backup-actions">
                <button className="button-primary" onClick={saveNewToken} disabled={!newToken.trim() || busy !== null}>
                  Save token
                </button>
                <button
                  className="button-secondary"
                  onClick={() => {
                    setChangeToken(false)
                    setNewToken('')
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="settings-row">
        <div className="settings-row-main">
          <div className="settings-row-text">
            <div className="settings-row-label">Restore from Git backup</div>
            <p className="settings-row-desc">Bring back notes from a backup repository, on this or a new computer.</p>
          </div>
          <button className="button-secondary" onClick={() => setRestoreOpen(true)}>
            <ArchiveRestore size={16} /> Restore…
          </button>
        </div>
      </div>

      {setupOpen ? (
        <SetupWizard
          onClose={() => {
            setSetupOpen(false)
            void refresh()
            loadToken()
          }}
          onDone={() => {
            void refresh()
            loadToken()
          }}
        />
      ) : null}
      {restoreOpen ? (
        <RestoreFlow
          onClose={() => {
            setRestoreOpen(false)
            loadToken()
          }}
        />
      ) : null}
      {reportOpen ? <ReportDialog onClose={() => setReportOpen(false)} /> : null}

      <ConfirmDialog
        open={offOpen}
        title="Turn off Git backup"
        tone="danger"
        confirmLabel="Turn off"
        message={
          <div>
            <p>Backups stop. The repository and its history stay where they are.</p>
            <label className="backup-check">
              <input type="checkbox" checked={deleteLocal} onChange={(e) => setDeleteLocal(e.target.checked)} />
              <span className="backup-check-title">Also delete the working copy on this computer</span>
            </label>
          </div>
        }
        onConfirm={() => void turnOff()}
        onCancel={() => {
          setOffOpen(false)
          setDeleteLocal(false)
        }}
      />
      <ConfirmDialog
        open={removeOpen}
        title="Remove token"
        tone="danger"
        confirmLabel="Remove token"
        message="PeerNotes forgets the token on this computer. Backups stop until you add a token again."
        onConfirm={() => void removeToken()}
        onCancel={() => setRemoveOpen(false)}
      />
    </section>
  )
}

/** Small state dot for the Settings navigation entry. */
export function BackupNavDot() {
  const { status } = useBackupStatus()
  if (!status || !status.enabled) return null
  return (
    <span
      className={`backup-navdot ${status.state}`}
      role="img"
      aria-label={stateLabel(status)}
      title={stateLabel(status)}
    />
  )
}

function ReportDialog({ onClose }: { onClose: () => void }) {
  const [report, setReport] = useState<BackupReport | null | undefined>(undefined)
  useEffect(() => {
    void call<{ report: BackupReport | null }>('backup.report', {})
      .then((r) => setReport(r.report))
      .catch(() => setReport(null))
  }, [])
  return (
    <Shell
      title="Backup report"
      onClose={onClose}
      footer={
        <button className="button-primary" onClick={onClose}>
          Close
        </button>
      }
    >
      {report === undefined ? (
        <Loader2 size={18} className="spinner" aria-label="Loading" />
      ) : report === null ? (
        <p className="backup-lead">No report yet. It appears after the first backup on this computer.</p>
      ) : (
        <div className="backup-step">
          <p className="backup-lead">
            {relativeTime(report.at)}: {report.counts.added} added, {report.counts.changed} changed,{' '}
            {report.counts.removed} removed.
          </p>
          {report.skipped.length ? (
            <>
              <h4 className="backup-label">Skipped files</h4>
              <ul className="backup-list">
                {report.skipped.map((k) => (
                  <li key={k.hash}>
                    {k.name || 'Attachment'}{' '}
                    <span className="backup-hint">
                      {formatBytes(k.size)} ·{' '}
                      {k.reason === 'too-large' ? 'larger than your attachment limit' : k.reason}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="backup-hint">No files were skipped.</p>
          )}
          {report.warnings.length ? (
            <p className="backup-hint">
              {report.warnings.length} shared {report.warnings.length === 1 ? 'space was' : 'spaces were'} left out
              because you are not an admin there.
            </p>
          ) : null}
        </div>
      )}
    </Shell>
  )
}
