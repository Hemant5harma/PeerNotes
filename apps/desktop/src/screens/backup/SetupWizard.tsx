import { AlertTriangle, CheckCircle2, FolderOpen, KeyRound, Loader2, ShieldCheck } from 'lucide-react'
import React, { useEffect, useMemo, useState } from 'react'
import { call } from '../../api'
import { useToasts } from '../../hooks/useToasts'
import { errText, fixCopy, useModalGuard, type BackupStatus, type SpaceRow, type TokenState } from './backupApi'
import { TokenField } from './TokenField'

type Host = 'github' | 'other'
type RepoChoice = 'create' | 'existing'
type AuthKind = 'token' | 'ssh'
type Privacy = 'encrypted' | 'hide' | 'readable'
type TestResult = {
  ok: boolean
  code?: string
  message?: string
  visibility?: string
  empty?: boolean
  hasBackup?: boolean
}

const STEP_TITLES = ['Where', 'Sign in', 'Privacy', 'What and when']

export function SetupWizard({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { add: addToast } = useToasts()
  const [step, setStep] = useState(0)
  const [host, setHost] = useState<Host>('github')
  const [repoChoice, setRepoChoice] = useState<RepoChoice>('create')
  const [repoName, setRepoName] = useState('peernotes-backup')
  const [repoUrl, setRepoUrl] = useState('')
  const [authKind, setAuthKind] = useState<AuthKind>('token')
  const [token, setToken] = useState('')
  const [tokenSet, setTokenSet] = useState(false)
  const [tokenState, setTokenState] = useState<TokenState | null>(null)
  const [gitOk, setGitOk] = useState<boolean | null>(null)
  const [test, setTest] = useState<TestResult | null>(null)
  const [testing, setTesting] = useState(false)
  const [privacy, setPrivacy] = useState<Privacy>('encrypted')
  const [spaces, setSpaces] = useState<SpaceRow[]>([])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [limit, setLimit] = useState(50)
  const [dailyAt, setDailyAt] = useState('02:00')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<BackupStatus | null>(null)

  useEffect(() => {
    void call<TokenState>('app.backupTokenState', {})
      .then(setTokenState)
      .catch(() => {})
    void call<{ available: boolean }>('app.backupGitAvailable', {})
      .then((r) => setGitOk(r.available))
      .catch(() => setGitOk(false))
    void call<SpaceRow[]>('spaces.list', {})
      .then(setSpaces)
      .catch(() => {})
  }, [])

  const effAuth: AuthKind = host === 'other' ? 'ssh' : authKind
  const creating = host === 'github' && repoChoice === 'create'
  const haveToken = tokenSet || token.trim().length > 0 || !!tokenState?.hasToken
  const nameOk = /^[A-Za-z0-9._-]{1,100}$/.test(repoName)

  const resetTest = () => {
    setTest(null)
    setError(null)
  }

  const canNext = useMemo(() => {
    if (step === 0) return creating ? nameOk : repoUrl.trim().length > 3
    if (step === 1) {
      if (effAuth === 'token' && !haveToken) return false
      if (effAuth === 'ssh' && gitOk === false) return false
      return creating || (test?.ok === true && test.visibility !== 'public')
    }
    return true
  }, [step, creating, nameOk, repoUrl, effAuth, haveToken, gitOk, test])

  async function ensureToken(): Promise<boolean> {
    if (effAuth !== 'token') return true
    const t = token.trim()
    if (t) {
      try {
        const st = await call<TokenState>('app.backupSetToken', { token: t })
        setTokenState(st)
        setTokenSet(true)
        setToken('')
      } catch (e) {
        setError(errText(e))
        return false
      }
    }
    return true
  }

  async function runTest() {
    setTesting(true)
    setError(null)
    setTest(null)
    try {
      if (!(await ensureToken())) return
      const r = await call<TestResult>('backup.test', { repoUrl: repoUrl.trim(), authKind: effAuth })
      setTest(r)
    } catch (e) {
      setTest({ ok: false, message: errText(e) })
    } finally {
      setTesting(false)
    }
  }

  async function finish() {
    setBusy(true)
    setError(null)
    try {
      if (!(await ensureToken())) return
      const params: Record<string, unknown> = {
        authKind: effAuth,
        mode: privacy === 'readable' ? 'readable' : 'encrypted',
        hideNames: privacy === 'hide',
        spaceIds: [...picked],
        attachmentLimitMB: limit,
        dailyAt,
        runNow: true
      }
      if (creating) params.createRepo = { name: repoName }
      else params.repoUrl = repoUrl.trim()
      const st = await call<BackupStatus>('backup.setup', params)
      if (effAuth === 'token')
        await call('app.backupSaveToken', {})
          .then((s) => setTokenState(s as TokenState))
          .catch(() => {})
      setResult(st)
      onDone()
      addToast({ message: 'Git backup is on' })
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  async function saveKit() {
    try {
      const r = await call<{ canceled: boolean }>('app.saveRecoveryKit', {})
      if (!r.canceled) addToast({ message: 'Backup key file saved' })
    } catch (e) {
      setError(`Saving the backup key file didn't work: ${errText(e)}`)
    }
  }

  async function pickFolder() {
    const r = await call<{ canceled: boolean; path?: string }>('app.backupPickFolder', {}).catch(() => null)
    if (r && !r.canceled && r.path) {
      setRepoUrl(r.path)
      resetTest()
    }
  }

  const isEncrypted = privacy !== 'readable'

  // ---- finished ----
  if (result) {
    const failed = result.state === 'error' || result.state === 'diverged'
    const fix = fixCopy(result.error)
    return (
      <Shell
        title="Git backup"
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
            <strong>{failed ? "Git backup is set up, but the first backup didn't finish" : 'Git backup is on'}</strong>
            <p>
              {failed
                ? fix.text
                : 'Your first backup is in the repository. After that, PeerNotes backs up about 5 minutes after you stop editing, and daily at ' +
                  dailyAt +
                  '.'}
            </p>
          </div>
        </div>
        {isEncrypted ? (
          <div className="backup-callout key">
            <KeyRound size={18} aria-hidden="true" />
            <div>
              <strong>Save your backup key file</strong>
              <p>
                Your backup is encrypted. To restore it on a new computer you'll need your backup key file and your
                24-word phrase.
              </p>
              <button className="button-secondary" onClick={saveKit}>
                Save backup key file…
              </button>
            </div>
          </div>
        ) : null}
        {error ? (
          <div className="error-text" role="alert">
            {error}
          </div>
        ) : null}
      </Shell>
    )
  }

  // ---- steps ----
  return (
    <Shell
      title="Set up Git backup"
      onClose={onClose}
      steps={{ index: step, titles: STEP_TITLES }}
      footer={
        <>
          <button className="button-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          {step > 0 ? (
            <button
              className="button-secondary"
              onClick={() => {
                setStep(step - 1)
                setError(null)
              }}
              disabled={busy}
            >
              Back
            </button>
          ) : null}
          {step < 3 ? (
            <button
              className="button-primary"
              onClick={async () => {
                if (step === 1 && !(await ensureToken())) return
                setStep(step + 1)
              }}
              disabled={!canNext}
            >
              Next
            </button>
          ) : (
            <button className="button-primary" onClick={finish} disabled={busy}>
              {busy ? (
                <>
                  <Loader2 size={16} className="spinner" /> Backing up…
                </>
              ) : (
                'Set up and back up now'
              )}
            </button>
          )}
        </>
      }
    >
      {step === 0 ? (
        <div className="backup-step">
          <p className="backup-lead">
            Back up your notes to a private Git repository (like GitHub). Optional. Your notes stay on your devices too.
          </p>
          <fieldset className="backup-options">
            <legend className="backup-label">Where should the backup go?</legend>
            <Choice
              name="host"
              checked={host === 'github'}
              onChange={() => {
                setHost('github')
                resetTest()
              }}
              title="GitHub (recommended)"
              desc="Sign in with a token. PeerNotes can create the private repository for you."
            />
            <Choice
              name="host"
              checked={host === 'other'}
              onChange={() => {
                setHost('other')
                setRepoChoice('existing')
                resetTest()
              }}
              title="Other Git host or a folder"
              desc="GitLab, Codeberg, your own server, or a folder on this computer. Uses the Git installed on this computer."
            />
          </fieldset>
          {host === 'github' ? (
            <fieldset className="backup-options">
              <Choice
                name="repo"
                checked={repoChoice === 'create'}
                onChange={() => {
                  setRepoChoice('create')
                  resetTest()
                }}
                title="Create a private repository for me"
                desc="Needs a token that is allowed to create repositories."
              />
              {repoChoice === 'create' ? (
                <div className="backup-field backup-indent">
                  <label className="backup-label" htmlFor="backup-repo-name">
                    Repository name
                  </label>
                  <input
                    id="backup-repo-name"
                    className="text-input"
                    value={repoName}
                    onChange={(e) => setRepoName(e.target.value)}
                  />
                  {!nameOk ? (
                    <p className="backup-hint backup-bad">Use letters, numbers, dots, dashes or underscores.</p>
                  ) : null}
                </div>
              ) : null}
              <Choice
                name="repo"
                checked={repoChoice === 'existing'}
                onChange={() => {
                  setRepoChoice('existing')
                  resetTest()
                }}
                title="Use an existing repository"
                desc="It must be private and can be empty."
              />
            </fieldset>
          ) : null}
          {!creating ? (
            <div className="backup-field">
              <label className="backup-label" htmlFor="backup-repo-url">
                {host === 'github' ? 'Repository address' : 'Repository address or folder'}
              </label>
              <div className="backup-inline">
                <input
                  id="backup-repo-url"
                  className="text-input"
                  value={repoUrl}
                  spellCheck={false}
                  placeholder={
                    host === 'github'
                      ? 'https://github.com/you/peernotes-backup'
                      : 'git@host:you/notes.git, or C:\\Backups\\notes.git'
                  }
                  onChange={(e) => {
                    setRepoUrl(e.target.value)
                    resetTest()
                  }}
                />
                {host === 'other' ? (
                  <button className="button-secondary" onClick={pickFolder}>
                    <FolderOpen size={16} /> Choose folder…
                  </button>
                ) : null}
              </div>
              <p className="backup-hint">
                {host === 'other'
                  ? 'Folder paths cannot contain spaces. Use an empty bare repository (git init --bare).'
                  : 'Do not put a password or token in the address.'}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}

      {step === 1 ? (
        <div className="backup-step">
          {host === 'github' ? (
            <fieldset className="backup-options">
              <legend className="backup-label">How do you want to sign in?</legend>
              <Choice
                name="auth"
                checked={authKind === 'token'}
                onChange={() => {
                  setAuthKind('token')
                  resetTest()
                }}
                title="GitHub token"
                desc="Saved on this computer with your system's secure storage."
              />
              <Choice
                name="auth"
                disabled={creating || gitOk === false}
                checked={authKind === 'ssh'}
                onChange={() => {
                  setAuthKind('ssh')
                  resetTest()
                }}
                title="Use my system Git and SSH key"
                desc={
                  creating
                    ? 'Creating a repository needs a token.'
                    : gitOk === false
                      ? "Git isn't installed on this computer."
                      : 'PeerNotes never sees your SSH key. The key must work without a password prompt.'
                }
              />
            </fieldset>
          ) : (
            <p className="backup-lead">
              PeerNotes uses the Git on this computer and your existing sign-in (SSH key or credential helper).
            </p>
          )}
          {effAuth === 'token' ? (
            <>
              {tokenState?.hasToken && !token ? (
                <p className="backup-hint">
                  <ShieldCheck size={14} aria-hidden="true" /> A token is already saved on this computer. Paste a new
                  one to replace it.
                </p>
              ) : null}
              <TokenField
                value={token}
                onChange={(v) => {
                  setToken(v)
                  setTokenSet(false)
                  resetTest()
                }}
                autoFocus
              />
              {tokenState && !tokenState.encryptionAvailable ? (
                <p className="backup-hint backup-bad">
                  Secure storage isn't available here, so the token can't be saved. You'll need to enter it again after
                  restarting. Using SSH avoids this.
                </p>
              ) : null}
              {tokenState?.weakStorage ? (
                <p className="backup-hint backup-bad">
                  No system keyring was found, so the token is only lightly protected on this computer. Using SSH is
                  safer.
                </p>
              ) : null}
            </>
          ) : null}
          {creating ? (
            <p className="backup-hint">PeerNotes creates the private repository when you finish.</p>
          ) : (
            <div className="backup-field">
              <button
                className="button-secondary"
                onClick={runTest}
                disabled={testing || (effAuth === 'token' && !haveToken)}
              >
                {testing ? (
                  <>
                    <Loader2 size={16} className="spinner" /> Testing…
                  </>
                ) : (
                  'Test connection'
                )}
              </button>
              <TestOutcome test={test} />
            </div>
          )}
          {error ? (
            <div className="error-text" role="alert">
              {error}
            </div>
          ) : null}
        </div>
      ) : null}

      {step === 2 ? (
        <div className="backup-step">
          <fieldset className="backup-options">
            <legend className="backup-label">Who can read your backup?</legend>
            <Choice
              name="privacy"
              checked={privacy === 'encrypted'}
              onChange={() => setPrivacy('encrypted')}
              title="Encrypted (recommended)"
              desc="Folder and note names are visible. Note text and attachments are encrypted."
            />
            <Choice
              name="privacy"
              checked={privacy === 'hide'}
              onChange={() => setPrivacy('hide')}
              title="Encrypted, and hide names"
              desc="Everything is encrypted, including names. You can only restore it with PeerNotes."
            />
            <Choice
              name="privacy"
              checked={privacy === 'readable'}
              onChange={() => setPrivacy('readable')}
              title="Readable"
              desc="Plain Markdown files you can open in Obsidian or any editor."
            />
          </fieldset>
          {privacy === 'readable' ? (
            <div className="backup-callout warn" role="alert">
              <AlertTriangle size={18} aria-hidden="true" />
              <div>
                <strong>{host === 'github' ? 'GitHub can read your notes' : 'The host can read your notes'}</strong>
                <p>Anyone with access to the repository can read them, including the Git host.</p>
              </div>
            </div>
          ) : (
            <div className="backup-callout key">
              <KeyRound size={18} aria-hidden="true" />
              <div>
                <strong>Your backup is encrypted</strong>
                <p>
                  To restore it on a new computer you'll need your backup key file and your 24-word phrase. The backup
                  key is created when you finish; save it to a backup key file.
                </p>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {step === 3 ? (
        <div className="backup-step">
          <fieldset className="backup-options">
            <legend className="backup-label">What to back up</legend>
            {spaces.map((s) => {
              const personal = s.kind === 'personal'
              const admin = s.role === 'admin'
              const disabled = personal || !admin
              return (
                <label key={s.spaceId} className={`backup-check ${disabled && !personal ? 'disabled' : ''}`}>
                  <input
                    type="checkbox"
                    checked={personal || picked.has(s.spaceId)}
                    disabled={disabled}
                    onChange={(e) =>
                      setPicked((prev) => {
                        const n = new Set(prev)
                        if (e.target.checked) n.add(s.spaceId)
                        else n.delete(s.spaceId)
                        return n
                      })
                    }
                  />
                  <span>
                    <span className="backup-check-title">{s.name || 'Untitled space'}</span>
                    <span className="backup-hint">
                      {personal
                        ? 'Always included.'
                        : admin
                          ? "Includes other people's notes in this space."
                          : 'Only an admin can back up a shared space.'}
                    </span>
                  </span>
                </label>
              )
            })}
          </fieldset>
          <div className="backup-field backup-row">
            <label className="backup-label" htmlFor="backup-limit">
              Largest attachment to back up (MB)
            </label>
            <input
              id="backup-limit"
              className="text-input backup-small"
              type="number"
              min={1}
              max={95}
              value={limit}
              onChange={(e) => setLimit(Math.min(95, Math.max(1, Number(e.target.value) || 50)))}
            />
          </div>
          <p className="backup-hint">
            Bigger files are skipped and listed in the backup report. The most GitHub allows is 95 MB.
          </p>
          <div className="backup-field backup-row">
            <label className="backup-label" htmlFor="backup-daily">
              Also back up every day at
            </label>
            <input
              id="backup-daily"
              className="text-input backup-small"
              type="time"
              value={dailyAt}
              onChange={(e) => setDailyAt(e.target.value || '02:00')}
            />
          </div>
          <p className="backup-hint">
            PeerNotes also backs up about 5 minutes after you stop editing. If nothing changed, nothing is uploaded.
          </p>
          {error ? (
            <div className="error-text" role="alert">
              {error}
            </div>
          ) : null}
        </div>
      ) : null}
    </Shell>
  )
}

function TestOutcome({ test }: { test: TestResult | null }) {
  if (!test) return null
  if (!test.ok) {
    const f = test.code ? fixCopy({ code: test.code, message: test.message ?? '' }) : null
    return (
      <div className="backup-callout warn" role="alert">
        <AlertTriangle size={18} aria-hidden="true" />
        <div>
          <strong>Couldn't connect</strong>
          <p>
            {test.code && f && f.text !== test.message
              ? f.text
              : test.message || 'Check the address and your sign-in, then test again.'}
          </p>
        </div>
      </div>
    )
  }
  if (test.visibility === 'public') {
    return (
      <div className="backup-callout warn" role="alert">
        <AlertTriangle size={18} aria-hidden="true" />
        <div>
          <strong>This repository is public</strong>
          <p>
            PeerNotes only backs up to private repositories, because anyone could read a public one. On GitHub, open the
            repository, go to Settings, then Danger zone, and choose Change visibility. Then test again.
          </p>
        </div>
      </div>
    )
  }
  return (
    <div className="backup-callout ok" role="status">
      <CheckCircle2 size={18} aria-hidden="true" />
      <div>
        <strong>Connected{test.visibility === 'private' ? ' to a private repository' : ''}</strong>
        <p>
          {test.hasBackup
            ? 'This repository already holds a PeerNotes backup. Continuing makes this computer the backup device.'
            : test.empty
              ? 'The repository is empty and ready.'
              : 'The repository has other files. PeerNotes adds its backup to it.'}
        </p>
      </div>
    </div>
  )
}

export function Choice({
  name,
  checked,
  onChange,
  title,
  desc,
  disabled
}: {
  name: string
  checked: boolean
  onChange: () => void
  title: string
  desc: string
  disabled?: boolean
}) {
  return (
    <label className={`backup-choice ${checked ? 'selected' : ''} ${disabled ? 'disabled' : ''}`}>
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChange} />
      <span>
        <span className="backup-choice-title">{title}</span>
        <span className="backup-hint">{desc}</span>
      </span>
    </label>
  )
}

export function Shell({
  title,
  onClose,
  children,
  footer,
  steps
}: {
  title: string
  onClose: () => void
  children: React.ReactNode
  footer: React.ReactNode
  steps?: { index: number; titles: string[] }
}) {
  useModalGuard()
  return (
    <div
      className="modal-overlay backup-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="modal modal-wide backup-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onClose()
          }
        }}
      >
        <div className="modal-header">
          <h2 className="modal-title">{title}</h2>
          <button className="modal-close button-ghost" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        {steps ? (
          <ol className="backup-steps" aria-label="Steps">
            {steps.titles.map((t, i) => (
              <li
                key={t}
                className={i === steps.index ? 'current' : i < steps.index ? 'done' : ''}
                aria-current={i === steps.index ? 'step' : undefined}
              >
                <span className="backup-step-num">{i + 1}</span> {t}
              </li>
            ))}
          </ol>
        ) : null}
        <div className="modal-body backup-body">{children}</div>
        <div className="modal-actions">{footer}</div>
      </div>
    </div>
  )
}
