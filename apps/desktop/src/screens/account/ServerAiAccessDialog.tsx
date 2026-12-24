// "AI access on this server": which spaces AI clients may reach through the
// always-on server's MCP endpoint. Saved to the account (Personal space), so the
// server picks it up on its own. No "ask before each write": nobody is present on
// a server to approve a write.

import React, { useEffect, useState } from 'react'
import { call } from '../../api'
import { Modal } from '../../components/Modal'
import { userMessage } from '../../labels'
import { toUiState, toValue, type ServerAiLevel, type ServerAiUiState } from '../../serverAccess'
import type { Space } from '../../types'
import type { AccountDevice } from './useAccount'

const LEVELS: { id: ServerAiLevel; label: string }[] = [
  { id: 'off', label: 'Off' },
  { id: 'read', label: 'Read' },
  { id: 'write', label: 'Read & write' }
]

export function ServerAiAccessDialog({
  device,
  onClose,
  onSaved
}: {
  device: AccountDevice
  onClose: () => void
  onSaved: () => void
}) {
  const [spaces, setSpaces] = useState<Space[]>([])
  const [ui, setUi] = useState<ServerAiUiState | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const [list, value] = await Promise.all([
          call<Space[]>('spaces.list', {}),
          call<unknown>('account.device.mcp.get', { deviceId: device.deviceId })
        ])
        if (cancelled) return
        setSpaces(list)
        setUi(toUiState(value, list))
      } catch (e) {
        if (!cancelled) setError(userMessage(e))
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [device.deviceId])

  async function save() {
    if (!ui) return
    setSaving(true)
    setError('')
    try {
      await call('account.device.mcp.set', { deviceId: device.deviceId, value: toValue(ui) })
      onSaved()
    } catch (e) {
      setError(`AI access didn't change: ${userMessage(e)}`)
      setSaving(false)
    }
  }

  return (
    <Modal
      title={`AI access on ${device.name || 'this server'}`}
      wide
      onClose={onClose}
      actions={
        <>
          <button className="button-ghost" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="button-primary" onClick={() => void save()} disabled={!ui || saving}>
            Save
          </button>
        </>
      }
    >
      {error ? (
        <div className="error-text" role="alert">
          {error}
        </div>
      ) : null}
      {!ui ? (
        error ? null : (
          <p className="muted">Loading…</p>
        )
      ) : (
        <>
          <div className="settings-row-main">
            <div className="settings-row-text">
              <div id="server-ai-label" className="settings-row-label">
                Allow AI access on this server
              </div>
              <p className="settings-row-desc">
                The server uses separate space permissions and makes changes without prompting you. Updated servers hide
                private notes and folders as soon as your privacy settings sync.
              </p>
            </div>
            <div className="settings-row-control">
              <button
                role="switch"
                aria-checked={ui.enabled}
                aria-labelledby="server-ai-label"
                className={`settings-switch ${ui.enabled ? 'on' : ''}`}
                onClick={() => setUi({ ...ui, enabled: !ui.enabled })}
              >
                <span className="settings-switch-knob" />
              </button>
            </div>
          </div>

          {ui.enabled ? (
            <div className="settings-row">
              <div className="settings-row-text">
                <div className="settings-row-label">Which spaces</div>
                <p className="settings-row-desc">Spaces start with no access.</p>
              </div>
              {spaces.map((s) => {
                const level = ui.levels[s.spaceId] ?? 'off'
                const name = s.name || 'Untitled space'
                return (
                  <div key={s.spaceId} className="ai-space-row">
                    <span className="ai-space-name">{name}</span>
                    <div
                      className="settings-options settings-options-segmented"
                      role="radiogroup"
                      aria-label={`AI access to ${name}`}
                    >
                      {LEVELS.map((l) => (
                        <button
                          key={l.id}
                          role="radio"
                          aria-checked={level === l.id}
                          data-option={l.id}
                          className={`settings-segment ${level === l.id ? 'selected' : ''}`}
                          onClick={() => setUi({ ...ui, levels: { ...ui.levels, [s.spaceId]: l.id } })}
                        >
                          {l.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : null}
        </>
      )}
    </Modal>
  )
}
