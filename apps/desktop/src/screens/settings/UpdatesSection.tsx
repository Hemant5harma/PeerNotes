import React, { useState } from 'react'
import { call } from '../../api'
import { userMessage } from '../../labels'
import { updateAction, updateResult, useUpdateStatus, type UpdateStatus } from '../../updates'

export function UpdatesSection() {
  const { status, setStatus } = useUpdateStatus()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function setPref(key: 'updates.channel' | 'updates.autoCheck', value: string | boolean) {
    try {
      await call('app.setPref', { key, value })
      setStatus(await call<UpdateStatus>('app.update.status'))
      setError('')
    } catch (e) {
      setError(userMessage(e))
    }
  }
  async function check() {
    setBusy(true)
    setError('')
    try {
      setStatus(await call<UpdateStatus>('app.update.check'))
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="settings-category" aria-label="Updates">
      <h3 className="settings-category-title">Updates</h3>
      <div className="settings-row">Installed version: {status?.installedVersion || '…'}</div>
      <div className="settings-row">
        <label className="settings-row-label" htmlFor="updates-channel">
          Channel
        </label>
        <select
          id="updates-channel"
          className="settings-select"
          value={status?.channel ?? 'stable'}
          disabled={!status}
          onChange={(e) => void setPref('updates.channel', e.target.value)}
        >
          <option value="stable">Stable</option>
          <option value="beta">Beta</option>
        </select>
        <p className="settings-row-desc">Beta gets new versions earlier, with less testing.</p>
      </div>
      <div className="settings-row">
        <label>
          <input
            type="checkbox"
            checked={status?.autoCheck ?? true}
            disabled={!status}
            onChange={(e) => void setPref('updates.autoCheck', e.target.checked)}
          />{' '}
          Check for updates automatically
        </label>
      </div>
      <div className="settings-row">
        <button
          className="button-secondary"
          disabled={busy || status?.state === 'checking' || status?.state === 'downloading'}
          onClick={() => void check()}
        >
          Check for updates
        </button>
        <p role="status" aria-live="polite">
          {error || (busy && status?.state !== 'downloading' ? 'Checking…' : updateResult(status))}
        </p>
        {status?.state === 'ready' || status?.state === 'available' ? (
          <button
            className="button-primary"
            onClick={() => void updateAction(status).catch((e: unknown) => setError(userMessage(e)))}
          >
            {status.state === 'ready' ? 'Restart to update' : 'Download'}
          </button>
        ) : null}
        <p className="settings-row-desc">
          Last checked: {status?.lastCheck ? new Date(status.lastCheck).toLocaleString() : 'Never'}
        </p>
      </div>
    </section>
  )
}
