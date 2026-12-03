import React, { useState } from 'react'
import { call } from '../api'
import { userMessage } from '../labels'
import { updateAction, useUpdateStatus } from '../updates'

let dismissed = false

export function UpdateBanner() {
  const { status } = useUpdateStatus()
  const [hidden, setHidden] = useState(dismissed)
  const [error, setError] = useState('')
  if (hidden || (status?.state !== 'ready' && status?.state !== 'available')) return null
  return (
    <div className="editor-banner info update-banner" aria-label="App update" aria-live="polite">
      <span>
        {status.state === 'ready'
          ? `Update ready — version ${status.version}`
          : `Version ${status.version} is available`}
      </span>
      <button
        className="button-primary"
        onClick={() => void updateAction(status).catch((e: unknown) => setError(userMessage(e)))}
      >
        {status.state === 'ready' ? 'Restart to update' : 'Download'}
      </button>
      <button
        className="button-ghost"
        onClick={() => {
          dismissed = true
          setHidden(true)
        }}
      >
        Later
      </button>
      <a
        href={status.notesUrl}
        onClick={(e) => {
          e.preventDefault()
          void call('app.openExternal', { url: status.notesUrl }).catch((err: unknown) => setError(userMessage(err)))
        }}
      >
        What's new
      </a>
      {error ? <span role="alert">{error}</span> : null}
    </div>
  )
}
