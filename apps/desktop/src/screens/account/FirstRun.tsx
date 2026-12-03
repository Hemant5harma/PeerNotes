// First run: create an account, or join an existing one
// with an 8-digit code, the 24-word recovery phrase or a recovery file.

import React, { useEffect, useRef, useState } from 'react'
import { call, ApiError } from '../../api'
import { useBackendEvent } from '../../hooks/useBackendEvent'
import { userMessage } from '../../labels'
import { PhraseEntry, emptyPhrase, phraseComplete } from './PhraseEntry'
import { PhraseFlow } from './PhraseFlow'
import { defaultDeviceName, type AccountStatus } from './useAccount'

type Step = 'start' | 'create' | 'phrase' | 'existing' | 'code' | 'enterPhrase' | 'enterFile' | 'restoring'

const WAIT_MS = 30_000

export function FirstRun({
  status,
  onDone,
  initialRestoring = false
}: {
  status: AccountStatus | null
  onDone: () => void
  /** The app was closed while waiting for other devices. */
  initialRestoring?: boolean
}) {
  const [step, setStep] = useState<Step>(initialRestoring ? 'restoring' : 'start')
  const [name, setName] = useState('')
  const [deviceName, setDeviceName] = useState('')
  const [deviceEdited, setDeviceEdited] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const platform = status?.devices.find((d) => d.thisDevice)?.platform ?? undefined
  const shownDevice = deviceEdited ? deviceName : defaultDeviceName(name, platform)

  async function createAccount() {
    if (busy || !name.trim()) return
    setBusy(true)
    setError('')
    try {
      await call('account.profile.set', {
        displayName: name.trim(),
        deviceName: shownDevice.trim() || defaultDeviceName(name)
      })
      setStep('phrase')
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="welcome-screen first-run">
      <div className="welcome-card first-run-card" role="main">
        <h1>PeerNotes</h1>

        {step === 'start' ? (
          <>
            <p>Your notes stay on your devices. Make an account to keep them in sync and safe.</p>
            <div className="modal-actions welcome-actions">
              <button className="button-primary welcome-primary" onClick={() => setStep('create')}>
                Create account
              </button>
              <button className="button-secondary" onClick={() => setStep('existing')}>
                I already use PeerNotes
              </button>
            </div>
          </>
        ) : null}

        {step === 'create' ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void createAccount()
            }}
          >
            <h2 className="first-run-title">Create account</h2>
            <div className="form-row">
              <label htmlFor="fr-name">Your name</label>
              <input
                id="fr-name"
                className="text-input"
                autoFocus
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Alex"
              />
            </div>
            <div className="form-row">
              <label htmlFor="fr-device">Name this device</label>
              <input
                id="fr-device"
                className="text-input"
                value={shownDevice}
                maxLength={60}
                onChange={(e) => {
                  setDeviceEdited(true)
                  setDeviceName(e.target.value)
                }}
              />
            </div>
            {error ? (
              <div className="error-text" role="alert">
                {error}
              </div>
            ) : null}
            <div className="modal-actions">
              <button type="button" className="button-secondary" onClick={() => setStep('start')}>
                Back
              </button>
              <button type="submit" className="button-primary" disabled={busy || !name.trim()}>
                Continue
              </button>
            </div>
          </form>
        ) : null}

        {step === 'phrase' ? (
          <>
            <h2 className="first-run-title">Save your recovery phrase</h2>
            <PhraseFlow mode="create" ownerName={name.trim()} onFinish={onDone} onSkip={onDone} />
          </>
        ) : null}

        {step === 'existing' ? (
          <>
            <h2 className="first-run-title">I already use PeerNotes</h2>
            <p>Add this device to your account.</p>
            <div className="modal-actions welcome-actions">
              <button className="button-primary welcome-primary" onClick={() => setStep('code')}>
                Enter the 8-digit code
              </button>
              <button className="button-secondary" onClick={() => setStep('enterPhrase')}>
                Enter recovery phrase
              </button>
              <button className="button-secondary" onClick={() => setStep('enterFile')}>
                Restore from recovery file
              </button>
              <button className="button-ghost" onClick={() => setStep('start')}>
                Back
              </button>
            </div>
          </>
        ) : null}

        {step === 'code' ? (
          <CodeStep initialDevice={status?.deviceName ?? ''} onBack={() => setStep('existing')} onDone={onDone} />
        ) : null}

        {step === 'enterPhrase' ? (
          <PhraseStep
            initialDevice={status?.deviceName ?? ''}
            onBack={() => setStep('existing')}
            onStarted={() => setStep('restoring')}
          />
        ) : null}

        {step === 'enterFile' ? (
          <FileStep
            initialDevice={status?.deviceName ?? ''}
            onBack={() => setStep('existing')}
            onStarted={() => setStep('restoring')}
          />
        ) : null}

        {step === 'restoring' ? (
          <RestoringStep
            initialState={status?.account.state}
            onDone={onDone}
            onStartFresh={() => setStep('start')}
            onEnterPhrase={() => setStep('enterPhrase')}
          />
        ) : null}
      </div>
    </div>
  )
}

function formatCode(raw: string): string {
  const d = raw.replace(/\D/g, '').slice(0, 8)
  return d.length > 4 ? `${d.slice(0, 4)} ${d.slice(4)}` : d
}

function CodeStep({
  initialDevice,
  onBack,
  onDone
}: {
  initialDevice: string
  onBack: () => void
  onDone: () => void
}) {
  const [code, setCode] = useState('')
  const [device, setDevice] = useState(initialDevice || defaultDeviceName(''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')

  useBackendEvent('join.progress', (data) => {
    const d = data as { message?: string }
    if (d.message) setProgress(d.message)
  })

  async function join() {
    if (busy || code.replace(/\D/g, '').length !== 8) return
    setBusy(true)
    setError('')
    try {
      await call('account.link.join', { code: code.replace(/\D/g, ''), deviceName: device.trim() || undefined })
      onDone()
    } catch (e) {
      setError(userMessage(e))
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void join()
      }}
    >
      <h2 className="first-run-title">Enter the code</h2>
      <p>On your other device open Settings → Your account & devices → Add a device.</p>
      <div className="form-row">
        <label htmlFor="fr-code">8-digit code</label>
        <input
          id="fr-code"
          className="text-input link-code-input"
          autoFocus
          inputMode="numeric"
          autoComplete="off"
          value={code}
          onChange={(e) => setCode(formatCode(e.target.value))}
          placeholder="1234 5678"
          disabled={busy}
        />
      </div>
      <div className="form-row">
        <label htmlFor="fr-code-device">Name this device</label>
        <input
          id="fr-code-device"
          className="text-input"
          value={device}
          maxLength={60}
          onChange={(e) => setDevice(e.target.value)}
          disabled={busy}
        />
      </div>
      {busy ? (
        <div className="progress-row">
          <div className="spinner" />
          <span>{progress || 'Looking for your other device…'}</span>
        </div>
      ) : null}
      {error ? (
        <div className="error-text" role="alert">
          {error}
        </div>
      ) : null}
      <div className="modal-actions">
        <button
          type="button"
          className="button-secondary"
          onClick={() => {
            if (busy) void call('join.cancel', {}).catch(() => {})
            onBack()
          }}
        >
          Back
        </button>
        <button type="submit" className="button-primary" disabled={busy || code.replace(/\D/g, '').length !== 8}>
          Add this device
        </button>
      </div>
    </form>
  )
}

function PhraseStep({
  initialDevice,
  onBack,
  onStarted
}: {
  initialDevice: string
  onBack: () => void
  onStarted: () => void
}) {
  const [words, setWords] = useState<string[]>(emptyPhrase)
  const [device, setDevice] = useState(initialDevice || defaultDeviceName(''))
  const [bad, setBad] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // The typed phrase must not outlive this screen.
  useEffect(() => () => setWords(emptyPhrase()), [])

  async function restore() {
    if (busy || !phraseComplete(words)) return
    setBusy(true)
    setError('')
    setBad([])
    try {
      await call('account.restore', { words, deviceName: device.trim() || undefined })
      setWords(emptyPhrase())
      onStarted()
    } catch (e) {
      setBusy(false)
      if (e instanceof ApiError && e.code === 'INVALID_PHRASE') {
        const d = e.details as { wordIndex?: number | null; suspects?: number[] } | undefined
        const idx = typeof d?.wordIndex === 'number' ? [d.wordIndex] : Array.isArray(d?.suspects) ? d.suspects : []
        setBad(idx)
        setError(e.message)
      } else {
        setError(userMessage(e))
      }
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void restore()
      }}
    >
      <h2 className="first-run-title">Enter your recovery phrase</h2>
      <p className="muted">Type the 24 words in order, or paste them all at once.</p>
      <PhraseEntry
        words={words}
        onChange={(w) => {
          setWords(w)
          setBad([])
        }}
        badIndexes={bad}
        disabled={busy}
      />
      <div className="form-row">
        <label htmlFor="fr-phrase-device">Name this device</label>
        <input
          id="fr-phrase-device"
          className="text-input"
          value={device}
          maxLength={60}
          onChange={(e) => setDevice(e.target.value)}
          disabled={busy}
        />
      </div>
      {error ? (
        <div className="error-text" role="alert">
          {error}
        </div>
      ) : null}
      <div className="modal-actions">
        <button type="button" className="button-secondary" onClick={onBack} disabled={busy}>
          Back
        </button>
        <button type="submit" className="button-primary" disabled={busy || !phraseComplete(words)}>
          Continue
        </button>
      </div>
    </form>
  )
}

function FileStep({
  initialDevice,
  onBack,
  onStarted
}: {
  initialDevice: string
  onBack: () => void
  onStarted: () => void
}) {
  const [fileName, setFileName] = useState('')
  const [password, setPassword] = useState('')
  const [device, setDevice] = useState(initialDevice || defaultDeviceName(''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // The typed password must not outlive this screen.
  useEffect(() => () => setPassword(''), [])

  async function pick() {
    setError('')
    try {
      const r = await call<{ canceled: boolean; fileName?: string }>('app.recoveryFile.pick', {})
      if (!r.canceled) setFileName(r.fileName ?? '')
    } catch (e) {
      setFileName('')
      setError(userMessage(e))
    }
  }

  async function restore() {
    if (busy || !fileName || !password) return
    setBusy(true)
    setError('')
    try {
      await call('app.recoveryFile.restore', { password, deviceName: device.trim() || undefined })
      setPassword('')
      onStarted()
    } catch (e) {
      setBusy(false)
      setError(userMessage(e))
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void restore()
      }}
    >
      <h2 className="first-run-title">Restore from recovery file</h2>
      <p className="muted">Choose the recovery file you saved and type its password.</p>
      <div className="form-row">
        <button type="button" className="button-secondary" onClick={() => void pick()} disabled={busy}>
          {fileName ? 'Choose another file…' : 'Choose file…'}
        </button>
        {fileName ? <span className="muted"> {fileName}</span> : null}
      </div>
      <div className="form-row">
        <label htmlFor="fr-file-password">Password</label>
        <input
          id="fr-file-password"
          className="text-input"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy || !fileName}
        />
      </div>
      <div className="form-row">
        <label htmlFor="fr-file-device">Name this device</label>
        <input
          id="fr-file-device"
          className="text-input"
          value={device}
          maxLength={60}
          onChange={(e) => setDevice(e.target.value)}
          disabled={busy}
        />
      </div>
      {error ? (
        <div className="error-text" role="alert">
          {error}
        </div>
      ) : null}
      <div className="modal-actions">
        <button type="button" className="button-secondary" onClick={onBack} disabled={busy}>
          Back
        </button>
        <button type="submit" className="button-primary" disabled={busy || !fileName || !password}>
          Continue
        </button>
      </div>
    </form>
  )
}

function RestoringStep({
  initialState,
  onDone,
  onStartFresh,
  onEnterPhrase
}: {
  initialState?: AccountStatus['account']['state']
  onDone: () => void
  onStartFresh: () => void
  onEnterPhrase: () => void
}) {
  const [state, setState] = useState<AccountStatus['account']['state']>(
    initialState === 'ready' ? 'waiting-for-devices' : (initialState ?? 'waiting-for-devices')
  )
  const [slow, setSlow] = useState(false)
  const [keep, setKeep] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const doneRef = useRef(onDone)
  doneRef.current = onDone

  useEffect(() => {
    const t = setTimeout(() => setSlow(true), WAIT_MS)
    let stopped = false
    const check = async () => {
      try {
        const s = await call<AccountStatus>('account.status', {})
        if (stopped) return
        setState(s.account.state)
        if (s.account.state === 'ready') doneRef.current()
      } catch {
        // keep waiting
      }
    }
    void check()
    const poll = setInterval(() => void check(), 1500)
    return () => {
      stopped = true
      clearTimeout(t)
      clearInterval(poll)
    }
  }, [])

  async function cancelRestore(next: () => void) {
    setBusy(true)
    setError('')
    try {
      await call('account.restore.cancel', {})
      next()
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div role="status" aria-live="polite">
      <h2 className="first-run-title">
        {state === 'restoring'
          ? 'Downloading your notes…'
          : state === 'interrupted'
            ? 'Restore interrupted'
            : 'Looking for your other devices…'}
      </h2>
      {error ? (
        <div className="error-text" role="alert">
          {error}
        </div>
      ) : null}
      {state === 'interrupted' ? (
        <>
          <p>The restore was interrupted. Enter your recovery phrase again.</p>
          <button className="button-primary" disabled={busy} onClick={() => void cancelRestore(onEnterPhrase)}>
            Enter recovery phrase again
          </button>
        </>
      ) : state === 'restoring' ? (
        <div className="progress-row">
          <div className="spinner" />
          <span>Keep PeerNotes open while your notes download.</span>
        </div>
      ) : slow ? (
        <>
          <p>None of your devices are online. Your notes will download when one of them opens PeerNotes.</p>
          {keep ? (
            <div className="progress-row">
              <div className="spinner" />
              <span>Still waiting…</span>
            </div>
          ) : (
            <div className="modal-actions">
              <button className="button-secondary" disabled={busy} onClick={() => void cancelRestore(onStartFresh)}>
                Start fresh on this device
              </button>
              <button className="button-primary" onClick={() => setKeep(true)}>
                Keep waiting
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="progress-row">
          <div className="spinner" />
          <span>This can take a moment.</span>
        </div>
      )}
    </div>
  )
}
