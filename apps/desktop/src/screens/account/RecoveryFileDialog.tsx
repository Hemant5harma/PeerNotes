// Settings -> Account -> "Create recovery file…".
// The main process asks where to save, the engine encrypts the account key under the
// password, and the main process writes the file. Only the password leaves this screen.

import React, { useEffect, useState } from 'react'
import { call } from '../../api'
import { Modal } from '../../components/Modal'
import { userMessage } from '../../labels'
import { recoveryPasswordProblem, RECOVERY_FILE_WARNING } from '@peernotes/shared/recovery-file'

type Step = 'confirm' | 'password' | 'working' | 'done'

export function RecoveryFileDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (fileName: string) => void }) {
  const [step, setStep] = useState<Step>('confirm')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')

  // The typed password must not outlive this dialog.
  useEffect(
    () => () => {
      setPassword('')
      setConfirm('')
    },
    []
  )

  const problem = recoveryPasswordProblem(password, confirm)
  const busy = step === 'working'
  const close = () => {
    if (!busy) onClose()
  }

  async function save() {
    if (problem || busy) return
    setError('')
    setStep('working')
    try {
      const r = await call<{ canceled: boolean; fileName?: string }>('app.recoveryFile.save', { password })
      if (r.canceled) {
        setStep('password')
        return
      }
      setPassword('')
      setConfirm('')
      setStep('done')
      onSaved(r.fileName ?? '')
    } catch (e) {
      setError(userMessage(e))
      setStep('password')
    }
  }

  if (step === 'confirm') {
    return (
      <Modal
        title="Create recovery file"
        onClose={close}
        actions={
          <>
            <button className="button-secondary" onClick={close}>
              Cancel
            </button>
            <button className="button-primary" onClick={() => setStep('password')}>
              Continue
            </button>
          </>
        }
      >
        <p>
          A recovery file gets your account back on a new device, like your 24-word phrase. You open it with a password
          you choose now.
        </p>
        <p className="muted">{RECOVERY_FILE_WARNING}</p>
      </Modal>
    )
  }

  return (
    <Modal
      title="Create recovery file"
      onClose={close}
      actions={
        <>
          <button className="button-secondary" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="button-primary" onClick={() => void save()} disabled={busy || problem !== null}>
            {busy ? 'Saving…' : 'Create file'}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <div className="form-row">
          <label htmlFor="rf-password">Password</label>
          <input
            id="rf-password"
            className="text-input"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={busy}
            autoFocus
          />
        </div>
        <div className="form-row">
          <label htmlFor="rf-confirm">Type it again</label>
          <input
            id="rf-confirm"
            className="text-input"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            disabled={busy}
          />
        </div>
        {problem && (password || confirm) ? (
          <p className="muted" aria-live="polite">
            {problem}
          </p>
        ) : null}
        <p className="muted">PeerNotes cannot recover this password. If you lose it, the file is useless.</p>
        {error ? (
          <div className="error-text" role="alert">
            {error}
          </div>
        ) : null}
      </form>
    </Modal>
  )
}
