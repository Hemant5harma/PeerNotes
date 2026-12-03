import React, { useEffect, useRef, useState } from 'react'
import { Modal } from '../components/Modal'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { call, ApiError } from '../api'
import { userMessage } from '../labels'

// 8-digit display format: "1234 5678". Strips everything that isn't a digit.
function formatCodeInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8)
  return digits.length > 4 ? `${digits.slice(0, 4)} ${digits.slice(4)}` : digits
}

export function JoinModal({
  onClose,
  onJoined,
  initialCode
}: {
  onClose: () => void
  onJoined: () => void
  initialCode?: string
}) {
  const [code, setCode] = useState(() => formatCodeInput(initialCode ?? ''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [stage, setStage] = useState<string | null>(null)
  const [stageMessage, setStageMessage] = useState('')
  const joiningRef = useRef(false)

  useBackendEvent('join.progress', (data: unknown) => {
    const d = data as { stage: string; message: string }
    setStage(d.stage)
    setStageMessage(d.message)
  })

  useEffect(() => {
    return () => {
      if (joiningRef.current) {
        joiningRef.current = false
        call('join.cancel', {}).catch(() => {})
      }
    }
  }, [])

  const codeReady = code.replace(/\D/g, '').length === 8

  async function submit() {
    if (joiningRef.current || !codeReady) return
    joiningRef.current = true
    setBusy(true)
    setError('')
    try {
      await call('join.withCode', { code: code.replace(/\D/g, '') })
      if (!joiningRef.current) return
      joiningRef.current = false
      onJoined()
    } catch (e) {
      if (!joiningRef.current) return
      joiningRef.current = false
      setBusy(false)
      if (e instanceof ApiError && e.code === 'JOIN_CANCELLED') {
        onClose()
      } else {
        setError(userMessage(e))
      }
    }
  }

  async function cancel() {
    joiningRef.current = false
    try {
      await call('join.cancel', {})
    } catch {
      // ignore
    }
    onClose()
  }

  return (
    <Modal
      title="Join a space"
      onClose={() => void cancel()}
      actions={
        <>
          <button className="button-secondary" onClick={cancel}>
            Cancel
          </button>
          <button className="button-primary" onClick={submit} disabled={busy || !codeReady}>
            Join
          </button>
        </>
      }
    >
      <p className="muted">Enter the 8-digit code shown in the space's “Share & members” dialog on the other device.</p>
      <form
        className="form-row"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <input
          className="text-input join-code-input"
          value={code}
          onChange={(e) => setCode(formatCodeInput(e.target.value))}
          placeholder="1234 5678"
          inputMode="numeric"
          autoComplete="off"
          disabled={busy}
          autoFocus
        />
      </form>
      <p className="muted">The other device must have PeerNotes open and be online.</p>
      {busy && stage ? (
        <div className="progress-row">
          <div className="spinner" />
          <span>{stageMessage || stage}</span>
        </div>
      ) : null}
      {error ? <div className="error-text">{error}</div> : null}
    </Modal>
  )
}
