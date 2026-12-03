import { AlertTriangle, CheckCircle2, FolderOpen, Loader2 } from 'lucide-react'
import React, { useEffect, useRef, useState } from 'react'
import { call } from '../../api'
import { errText, relativeTime, type TokenState } from './backupApi'
import { Choice, Shell } from './SetupWizard'
import { TokenField } from './TokenField'

interface Preview {
  restoreId: string
  mode: 'encrypted' | 'readable'
  hideNames: boolean
  lastBackupAt: string | null
  backupDeviceLabel: string | null
  spaces: {
    id: string
    name: string
    kind: string
    notes: number
    folders: number
    attachments: number
    skippedAttachments: number
  }[]
  hasSettings: boolean
  themes: number
  snippets: number
}

interface RestoreReport {
  spaces: { sourceId: string; targetId: string; merge: boolean }[]
  notes: number
  folders: number
  attachments: number
  smartFolders: number
  updated: number
  unchanged: number
  conflicts: number
  skipped: unknown[]
  failed: { kind: string }[]
  warnings: unknown[]
  settings?: number
  themes?: number
  snippets?: number
}

const KEY_RE = /^[0-9a-f]{64}$/i

export function RestoreFlow({ onClose }: { onClose: () => void }) {
  const [stage, setStage] = useState<'source' | 'preview' | 'running' | 'result'>('source')
  const [host, setHost] = useState<'github' | 'other'>('github')
  const [repoUrl, setRepoUrl] = useState('')
  const [token, setToken] = useState('')
  const [tokenState, setTokenState] = useState<TokenState | null>(null)
  const [backupKey, setBackupKey] = useState('')
  const [looking, setLooking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [strategy, setStrategy] = useState<'new' | 'merge'>('new')
  const [themes, setThemes] = useState(false)
  const [settings, setSettings] = useState(false)
  const [report, setReport] = useState<RestoreReport | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void call<TokenState>('app.backupTokenState', {})
      .then(setTokenState)
      .catch(() => {})
  }, [])

  const keyTrim = backupKey.trim()
  const keyBad = keyTrim.length > 0 && !KEY_RE.test(keyTrim)
  const needsToken = host === 'github' && !token.trim() && !tokenState?.hasToken

  async function readKit(file: File | undefined) {
    if (!file) return
    setError(null)
    try {
      const kit = JSON.parse(await file.text()) as { backupKey?: unknown }
      if (typeof kit.backupKey === 'string' && KEY_RE.test(kit.backupKey)) setBackupKey(kit.backupKey)
      else
        setError(
          "That file doesn't contain a backup key. Paste the key instead, or choose a backup key file saved after you turned on an encrypted backup."
        )
    } catch {
      setError("Couldn't read that file. Choose the backup key file (.json) you saved from PeerNotes.")
    }
  }

  async function pickFolder() {
    const r = await call<{ canceled: boolean; path?: string }>('app.backupPickFolder', { title: 'restore' }).catch(
      () => null
    )
    if (r && !r.canceled && r.path) setRepoUrl(r.path)
  }

  async function lookUp() {
    setLooking(true)
    setError(null)
    try {
      if (host === 'github' && token.trim()) {
        const st = await call<TokenState>('app.backupSetToken', { token: token.trim() })
        setTokenState(st)
        setToken('')
      }
      const params: Record<string, unknown> = { repoUrl: repoUrl.trim(), authKind: host === 'github' ? 'token' : 'ssh' }
      if (keyTrim) params.backupKey = keyTrim
      const p = await call<Preview>('backup.restorePreview', params)
      setPreview(p)
      setPicked(new Set(p.spaces.map((s) => s.id)))
      setStage('preview')
    } catch (e) {
      setError(errText(e))
    } finally {
      setLooking(false)
    }
  }

  async function run() {
    if (!preview) return
    setStage('running')
    setError(null)
    try {
      const r = await call<RestoreReport>('backup.restore', {
        restoreId: preview.restoreId,
        strategy,
        spaceIds: [...picked],
        includeThemes: themes,
        includeSettings: settings
      })
      setReport(r)
      setStage('result')
    } catch (e) {
      setError(errText(e))
      setStage('preview')
    }
  }

  if (stage === 'source') {
    return (
      <Shell
        title="Restore from Git backup"
        onClose={onClose}
        footer={
          <>
            <button className="button-secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              className="button-primary"
              onClick={lookUp}
              disabled={looking || repoUrl.trim().length < 4 || needsToken || keyBad}
            >
              {looking ? (
                <>
                  <Loader2 size={16} className="spinner" /> Looking…
                </>
              ) : (
                'Look up backup'
              )}
            </button>
          </>
        }
      >
        <div className="backup-step">
          <p className="backup-lead">
            Bring back the notes from a backup. Nothing is overwritten: by default they are added as new spaces.
          </p>
          <fieldset className="backup-options">
            <Choice
              name="rhost"
              checked={host === 'github'}
              onChange={() => setHost('github')}
              title="GitHub"
              desc="Sign in with a token that can read the repository."
            />
            <Choice
              name="rhost"
              checked={host === 'other'}
              onChange={() => setHost('other')}
              title="Other Git host or a folder"
              desc="Uses the Git installed on this computer and your existing sign-in."
            />
          </fieldset>
          <div className="backup-field">
            <label className="backup-label" htmlFor="restore-url">
              Repository address{host === 'other' ? ' or folder' : ''}
            </label>
            <div className="backup-inline">
              <input
                id="restore-url"
                className="text-input"
                value={repoUrl}
                spellCheck={false}
                onChange={(e) => setRepoUrl(e.target.value)}
                placeholder={
                  host === 'github'
                    ? 'https://github.com/you/peernotes-backup'
                    : 'git@host:you/notes.git, or C:\\Backups\\notes.git'
                }
              />
              {host === 'other' ? (
                <button className="button-secondary" onClick={pickFolder}>
                  <FolderOpen size={16} /> Choose folder…
                </button>
              ) : null}
            </div>
          </div>
          {host === 'github' ? (
            <>
              {tokenState?.hasToken && !token ? (
                <p className="backup-hint">
                  A token is saved on this computer and will be used. Paste another to replace it.
                </p>
              ) : null}
              <TokenField value={token} onChange={setToken} />
            </>
          ) : null}
          <div className="backup-field">
            <label className="backup-label" htmlFor="restore-key">
              Backup key (only if this backup is encrypted)
            </label>
            <input
              id="restore-key"
              className="text-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={backupKey}
              placeholder="64 characters, from your backup key file"
              onChange={(e) => setBackupKey(e.target.value)}
            />
            {keyBad ? (
              <p className="backup-hint backup-bad">The backup key is 64 letters and numbers (0-9, a-f).</p>
            ) : null}
            <p className="backup-hint">
              Leave it empty if this computer already has your notes. Otherwise choose your backup key file.{' '}
              <button type="button" className="backup-link" onClick={() => fileRef.current?.click()}>
                Choose backup key file…
              </button>
            </p>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(e) => {
                void readKit(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </div>
          {error ? (
            <div className="error-text" role="alert">
              {error}
            </div>
          ) : null}
        </div>
      </Shell>
    )
  }

  if (stage === 'running') {
    return (
      <Shell
        title="Restoring"
        onClose={() => {}}
        footer={
          <button className="button-secondary" disabled>
            Restoring…
          </button>
        }
      >
        <div className="backup-progress" role="status" aria-live="polite">
          <Loader2 size={22} className="spinner" aria-hidden="true" />
          <p>Restoring your notes. This can take a few minutes for large backups. Keep PeerNotes open.</p>
        </div>
      </Shell>
    )
  }

  if (stage === 'result' && report) {
    const failed = report.failed.length
    return (
      <Shell
        title="Restore finished"
        onClose={onClose}
        footer={
          <button className="button-primary" onClick={onClose}>
            Done
          </button>
        }
      >
        <div className={`backup-callout ${failed ? 'warn' : 'ok'}`} role="status">
          {failed ? <AlertTriangle size={18} aria-hidden="true" /> : <CheckCircle2 size={18} aria-hidden="true" />}
          <div>
            <strong>{failed ? `Restored, with ${failed} ${failed === 1 ? 'problem' : 'problems'}` : 'Restored'}</strong>
            <p>
              {report.notes} {report.notes === 1 ? 'note' : 'notes'}, {report.folders}{' '}
              {report.folders === 1 ? 'folder' : 'folders'}, {report.attachments}{' '}
              {report.attachments === 1 ? 'attachment' : 'attachments'}
              {report.smartFolders
                ? `, ${report.smartFolders} smart ${report.smartFolders === 1 ? 'folder' : 'folders'}`
                : ''}
              .
              {report.conflicts
                ? ` ${report.conflicts} changed here too, so the backup version was added as "(from backup)".`
                : ''}
            </p>
          </div>
        </div>
        <p className="backup-hint">
          {strategy === 'new'
            ? 'Look for the spaces ending in "(restored)" in your space list.'
            : 'Matching notes were merged into your existing spaces.'}
          {report.themes ? ` ${report.themes} ${report.themes === 1 ? 'theme' : 'themes'} restored.` : ''}
          {report.skipped.length ? ` ${report.skipped.length} skipped.` : ''}
        </p>
      </Shell>
    )
  }

  // preview
  const p = preview!
  const totals = p.spaces
    .filter((s) => picked.has(s.id))
    .reduce(
      (a, s) => ({ n: a.n + s.notes, f: a.f + s.folders, a: a.a + s.attachments, k: a.k + s.skippedAttachments }),
      { n: 0, f: 0, a: 0, k: 0 }
    )
  return (
    <Shell
      title="Restore from Git backup"
      onClose={onClose}
      footer={
        <>
          <button
            className="button-secondary"
            onClick={() => {
              setStage('source')
              setError(null)
            }}
          >
            Back
          </button>
          <button className="button-primary" onClick={run} disabled={picked.size === 0}>
            Restore
          </button>
        </>
      }
    >
      <div className="backup-step">
        <p className="backup-lead">
          Last backup {relativeTime(p.lastBackupAt)}
          {p.backupDeviceLabel ? ` from ${p.backupDeviceLabel}` : ''}.{' '}
          {p.mode === 'encrypted'
            ? 'It is encrypted' + (p.hideNames ? ', with names hidden.' : '.')
            : 'It is readable Markdown.'}
        </p>
        <fieldset className="backup-options">
          <legend className="backup-label">What will be restored</legend>
          {p.spaces.map((s) => (
            <label key={s.id} className="backup-check">
              <input
                type="checkbox"
                checked={picked.has(s.id)}
                onChange={(e) =>
                  setPicked((prev) => {
                    const n = new Set(prev)
                    if (e.target.checked) n.add(s.id)
                    else n.delete(s.id)
                    return n
                  })
                }
              />
              <span>
                <span className="backup-check-title">{s.name || 'Untitled space'}</span>
                <span className="backup-hint">
                  {s.notes} {s.notes === 1 ? 'note' : 'notes'} · {s.folders} {s.folders === 1 ? 'folder' : 'folders'} ·{' '}
                  {s.attachments} {s.attachments === 1 ? 'attachment' : 'attachments'}
                  {s.skippedAttachments ? ` · ${s.skippedAttachments} too large to include` : ''}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="backup-hint">
          Total: {totals.n} {totals.n === 1 ? 'note' : 'notes'}, {totals.f} {totals.f === 1 ? 'folder' : 'folders'},{' '}
          {totals.a} {totals.a === 1 ? 'attachment' : 'attachments'}.
        </p>
        <fieldset className="backup-options">
          <legend className="backup-label">How</legend>
          <Choice
            name="strategy"
            checked={strategy === 'new'}
            onChange={() => setStrategy('new')}
            title="Restore as new spaces"
            desc='Adds each space with "(restored)" in its name. Your current notes are not touched.'
          />
          <Choice
            name="strategy"
            checked={strategy === 'merge'}
            onChange={() => setStrategy('merge')}
            title="Merge into existing spaces"
            desc='Matches notes by identity. The newer version wins. If a note changed here too, the backup version is added as "(from backup)".'
          />
        </fieldset>
        <label className="backup-check">
          <input
            type="checkbox"
            checked={themes}
            disabled={p.themes + p.snippets === 0}
            onChange={(e) => setThemes(e.target.checked)}
          />
          <span>
            <span className="backup-check-title">Include themes and snippets</span>
            <span className="backup-hint">
              {p.themes + p.snippets === 0
                ? 'This backup has none.'
                : `${p.themes} ${p.themes === 1 ? 'theme' : 'themes'}, ${p.snippets} ${p.snippets === 1 ? 'snippet' : 'snippets'}.`}
            </span>
          </span>
        </label>
        <label className="backup-check">
          <input
            type="checkbox"
            checked={settings}
            disabled={!p.hasSettings}
            onChange={(e) => setSettings(e.target.checked)}
          />
          <span>
            <span className="backup-check-title">Include settings</span>
            <span className="backup-hint">
              {p.hasSettings ? 'Appearance and other preferences from the backup.' : 'This backup has none.'}
            </span>
          </span>
        </label>
        {error ? (
          <div className="error-text" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </Shell>
  )
}
