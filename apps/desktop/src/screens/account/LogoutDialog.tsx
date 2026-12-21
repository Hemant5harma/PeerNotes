// Settings -> Account -> "Log out of this device…".
// On success the engine erases its data and the main process relaunches the app.

import React, { useState } from 'react'
import { call } from '../../api'
import { Modal } from '../../components/Modal'
import { userMessage } from '../../labels'
import {
  canErase,
  ERASE_WORD,
  logoutParams,
  REMOVED_LOGOUT_MESSAGE,
  stepAfter,
  type LogoutResult,
  type LogoutStep
} from '@peernotes/shared/logout'

export function LogoutDialog({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<LogoutStep>({ kind: 'confirm' })
  const [typed, setTyped] = useState('')
  const [error, setError] = useState('')

  async function run() {
    const params = logoutParams(step, typed)
    setError('')
    setStep({ kind: 'working' })
    try {
      const result = await call<LogoutResult>('account.logout', params)
      setStep(stepAfter(result))
    } catch (e) {
      setError(userMessage(e))
      setStep({ kind: 'confirm' })
    }
  }

  const busy = step.kind === 'working' || step.kind === 'done'
  const close = () => {
    if (!busy) onClose()
  }

  let title = 'Log out of this device'
  let body: React.ReactNode = null
  let action = 'Log out and erase'
  if (step.kind === 'confirm') {
    body = (
      <p>
        This device leaves your account and erases its local copy of your notes. Text that hasn’t synced will be lost.
        PeerNotes restarts afterwards.
      </p>
    )
  } else if (step.kind === 'working') {
    body = <p>Telling your other devices and erasing this device…</p>
  } else if (step.kind === 'done') {
    body = <p>Erased. Restarting PeerNotes…</p>
  } else if (step.kind === 'notDelivered') {
    body = (
      <p>
        PeerNotes couldn’t tell your other devices. You can erase this device now. Text that hasn’t synced will be lost.
      </p>
    )
    action = 'Erase anyway'
  } else if (step.kind === 'removed') {
    body = <p>{REMOVED_LOGOUT_MESSAGE}</p>
    action = 'Erase this device'
  } else if (step.kind === 'lastDevice') {
    title = 'Log out of your only device'
    body = (
      <>
        <p>
          This is the only device on this account. Your notes will be gone for good unless you saved your recovery
          phrase.
        </p>
        <p className={step.phraseSaved ? 'muted' : 'error-text'}>
          Recovery phrase: {step.phraseSaved ? 'saved' : 'not saved'}
        </p>
        <label htmlFor="logout-erase-word">Type “{ERASE_WORD}” to confirm</label>
        <input
          id="logout-erase-word"
          className="text-input"
          autoFocus
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && canErase(step, typed)) void run()
          }}
        />
      </>
    )
    action = 'Erase'
  }

  return (
    <Modal title={title} onClose={close}>
      <div className="modal-message">{body}</div>
      {error ? (
        <div className="error-text" role="alert">
          {error}
        </div>
      ) : null}
      <div className="modal-actions">
        <button className="button-secondary" onClick={close} disabled={busy}>
          {step.kind === 'removed' ? 'Close' : 'Cancel'}
        </button>
        <button className="button-danger" onClick={() => void run()} disabled={busy || !canErase(step, typed)}>
          {action}
        </button>
      </div>
    </Modal>
  )
}
