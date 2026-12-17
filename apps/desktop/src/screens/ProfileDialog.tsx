import { Monitor, Save, Smartphone } from 'lucide-react'
import { SYNC_RECEIPT_REFRESH_MS } from '@peernotes/shared/note-save-receipt'
import React, { useCallback, useEffect, useState } from 'react'
import { call } from '../api'
import { Modal } from '../components/Modal'
import { run, type CommandId } from '../commands'
import { useToasts } from '../hooks/useToasts'
import { syncLabels, userMessage } from '../labels'
import { Space } from '../types'
import { type AccountDevice, type AccountStatus } from './account/useAccount'

type SyncStatus = {
  spaceId: string
  name: string
  state: string
  activeOthers: number
}

type StorageStats = {
  spaceId: string
  name: string | null
  notes: number
  estimatedBytes: number
}

function statusLabel(state: string): string {
  switch (state) {
    case 'solo':
    case 'searching':
    case 'no-peers':
    case 'up-to-date':
      return syncLabels[state].short
    case 'syncing':
      return 'Syncing…'
    case 'offline':
      return 'Offline'
    case 'paused':
      return 'Paused'
    case 'error':
      return 'Error'
    case 'update-required':
      return 'Update required'
    default:
      return state
  }
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(units.length - 1, Math.floor(Math.log10(bytes) / 3))
  const value = bytes / Math.pow(1000, i)
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

function lastSeenText(d: AccountDevice): string {
  if (d.thisDevice) return 'This device'
  if (d.online) return 'Online now'
  if (!d.lastSeen) return 'Not seen yet'
  return `Last seen ${new Date(d.lastSeen).toLocaleString()}`
}

export function ProfileDialog({ onClose }: { onClose: () => void }) {
  const { add: addToast } = useToasts()
  const [account, setAccount] = useState<AccountStatus | null>(null)
  const [sync, setSync] = useState<SyncStatus[]>([])
  const [spaces, setSpaces] = useState<Space[]>([])
  const [storage, setStorage] = useState<Record<string, StorageStats>>({})
  const [name, setName] = useState('')
  const [savingName, setSavingName] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [accountRes, spacesRes] = await Promise.all([
        call<AccountStatus>('account.status', {}),
        call<Space[]>('spaces.list', {})
      ])
      setAccount(accountRes)
      setSpaces(spacesRes)
      setName(accountRes.displayName)

      const personal = spacesRes.find((s) => s.kind === 'personal')
      if (personal) {
        try {
          const stats = await call<StorageStats>('storage.stats', { spaceId: personal.spaceId })
          setStorage((prev) => ({ ...prev, [personal.spaceId]: stats }))
        } catch {
          // Storage stats are best-effort on this screen.
        }
      }
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    let active = true
    let busy = false
    const refresh = async () => {
      if (busy) return
      busy = true
      try {
        const spaces = await call<SyncStatus[]>('sync.status', {})
        if (active) setSync(spaces)
      } catch {
        // Keep the last status until the next refresh.
      } finally {
        busy = false
      }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), SYNC_RECEIPT_REFRESH_MS)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [])

  async function saveName() {
    if (!account || name.trim() === account.displayName) return
    setSavingName(true)
    try {
      await call('account.profile.set', { displayName: name.trim() })
      addToast({ message: 'Name saved.' })
      await load()
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setSavingName(false)
    }
  }

  const personalSpace = spaces.find((s) => s.kind === 'personal')
  const personalStorage = personalSpace ? storage[personalSpace.spaceId] : null

  return (
    <Modal title="Profile" onClose={onClose} wide>
      {error ? (
        <div className="error-text" role="alert">
          {error}
        </div>
      ) : null}
      {loading && !account ? <p className="muted">Loading…</p> : null}

      {account ? (
        <>
          <div className="form-row account-name-row">
            <label htmlFor="profile-name">Your name</label>
            <input
              id="profile-name"
              className="text-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              placeholder="Add your name"
            />
            <button
              className="button-primary"
              onClick={() => void saveName()}
              disabled={savingName || name.trim() === account.displayName}
            >
              <Save size={16} /> Save
            </button>
          </div>

          <section className="profile-section" aria-label="Devices">
            <h3 className="profile-section-title">Your devices</h3>
            <ul className="account-devices">
              {account.devices.map((d) => (
                <DeviceRow key={d.deviceId} device={d} />
              ))}
            </ul>
          </section>

          <section className="profile-section" aria-label="Sync status">
            <h3 className="profile-section-title">Sync</h3>
            {sync.length === 0 ? (
              <p className="muted">No spaces yet.</p>
            ) : (
              <ul className="profile-sync-list">
                {sync.map((s) => (
                  <li key={s.spaceId} className="profile-sync-item">
                    <span className="profile-sync-name">{s.name || 'Unnamed space'}</span>
                    <span className={`tag profile-sync-state ${s.state}`}>{statusLabel(s.state)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="profile-section" aria-label="Storage">
            <h3 className="profile-section-title">Storage</h3>
            {personalStorage ? (
              <p className="profile-storage">
                <strong>{personalStorage.name || 'Personal'}</strong> · {personalStorage.notes} note
                {personalStorage.notes === 1 ? '' : 's'} · {formatBytes(personalStorage.estimatedBytes)}
              </p>
            ) : (
              <p className="muted">Storage estimate unavailable.</p>
            )}
          </section>

          <section className="profile-section" aria-label="Recovery phrase">
            <h3 className="profile-section-title">Recovery phrase</h3>
            <p className="profile-recovery">
              {account.phraseSaved ? 'Saved' : 'Not saved'}
              <span className="muted"> — 24 words to recover your notes on a new device.</span>
            </p>
            {!account.phraseSaved ? (
              <button
                className="button-secondary"
                onClick={() => {
                  onClose()
                  run('settings.open' as CommandId)
                }}
              >
                Save recovery phrase
              </button>
            ) : null}
          </section>
        </>
      ) : null}
    </Modal>
  )
}

function DeviceRow({ device }: { device: AccountDevice }) {
  const Icon = device.platform === 'android' || device.platform === 'ios' ? Smartphone : Monitor
  return (
    <li className="account-device">
      <Icon size={18} className="muted" aria-hidden="true" />
      <div className="account-device-main">
        <div className="account-device-name">
          {device.name || 'Unnamed device'}
          {device.thisDevice ? <span className="tag">This device</span> : null}
        </div>
        <div className="muted account-device-seen">{lastSeenText(device)}</div>
      </div>
    </li>
  )
}
