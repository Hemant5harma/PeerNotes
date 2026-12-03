// Settings -> Account (first section): name, devices, add a device, recovery phrase.

import { Monitor, Server, Smartphone } from 'lucide-react'
import React, { useEffect, useState } from 'react'
import { call } from '../../api'
import { DeviceVersion, useDeviceVersions } from '../../components/DeviceVersion'
import { Modal } from '../../components/Modal'
import { useToasts } from '../../hooks/useToasts'
import { userMessage } from '../../labels'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { AddDeviceDialog } from './AddDeviceDialog'
import { LogoutDialog } from './LogoutDialog'
import { stopSyncingParams } from '@peernotes/shared/logout'
import { DROP_KEY_DETAIL, DROP_KEY_DONE, DROP_KEY_LABEL, NO_ACCOUNT_KEY_TEXT } from '@peernotes/shared/device-keys'
import { PhraseFlow } from './PhraseFlow'
import { RecoveryFileDialog } from './RecoveryFileDialog'
import { ServerAiAccessDialog } from './ServerAiAccessDialog'
import { useAccountStatus, type AccountDevice } from './useAccount'

export const RECOVERY_REMINDER = "Your notes can't be recovered without a recovery phrase. Save it now."

function lastSeenText(d: AccountDevice): string {
  if (d.thisDevice) return 'This device'
  if (d.online) return 'Online now'
  if (!d.lastSeen) return 'Not seen yet'
  return `Last seen ${new Date(d.lastSeen).toLocaleString()}`
}

export function AccountSection({ onOverlayChange }: { onOverlayChange: (open: boolean) => void }) {
  const { status, refresh } = useAccountStatus()
  const versions = useDeviceVersions()
  const { add: addToast } = useToasts()
  const [name, setName] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [stopTarget, setStopTarget] = useState<AccountDevice | null>(null)
  const [eraseRemoved, setEraseRemoved] = useState(true)
  const [logoutOpen, setLogoutOpen] = useState(false)
  const [aiTarget, setAiTarget] = useState<AccountDevice | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [phraseOpen, setPhraseOpen] = useState(false)
  const [fileOpen, setFileOpen] = useState(false)
  const [dropOpen, setDropOpen] = useState(false)
  const [error, setError] = useState('')

  const overlay =
    addOpen || phraseOpen || fileOpen || dropOpen || logoutOpen || stopTarget !== null || aiTarget !== null
  useEffect(() => {
    onOverlayChange(overlay)
    return () => onOverlayChange(false)
  }, [overlay, onOverlayChange])

  async function saveName() {
    if (name === null || !status || name.trim() === status.displayName) {
      setName(null)
      return
    }
    try {
      await call('account.profile.set', { displayName: name.trim() })
      await refresh()
      setError('')
      setName(null)
    } catch (e) {
      setError(userMessage(e))
    }
  }

  async function saveRename(d: AccountDevice) {
    const next = renameValue.trim()
    setRenaming(null)
    if (!next || next === d.name) return
    try {
      await call('account.device.rename', { deviceId: d.deviceId, name: next })
      await refresh()
    } catch (e) {
      setError(userMessage(e))
    }
  }

  async function stopSyncing(d: AccountDevice) {
    setStopTarget(null)
    try {
      await call('account.stopSyncing', stopSyncingParams(d.deviceId, eraseRemoved))
      addToast({ message: `Stopped syncing with ${d.name || 'that device'}` })
      await refresh()
    } catch (e) {
      setError(userMessage(e))
    }
  }

  if (!status) {
    return (
      <section className="settings-category" aria-label="Your account & devices">
        <h3 className="settings-category-title">Your account & devices</h3>
        <p>Add and manage your own devices. Never use this to give someone else access — share a space instead.</p>
        <p className="muted">Loading…</p>
      </section>
    )
  }

  return (
    <section className="settings-category" aria-label="Your account & devices">
      <div className="settings-category-head">
        <h3 className="settings-category-title">Your account & devices</h3>
      </div>
      <p>Add and manage your own devices. Never use this to give someone else access — share a space instead.</p>
      {error ? (
        <div className="error-text" role="alert">
          {error}
        </div>
      ) : null}

      {!status.phraseSaved ? (
        <div className="account-reminder" role="note">
          <span>{RECOVERY_REMINDER}</span>
          <button className="button-primary" onClick={() => setPhraseOpen(true)}>
            Save recovery phrase
          </button>
        </div>
      ) : null}

      <div className="settings-row">
        <div className="form-row account-name-row">
          <label htmlFor="account-name">Your name</label>
          <input
            id="account-name"
            className="text-input"
            value={name ?? status.displayName}
            maxLength={60}
            placeholder="Add your name"
            onChange={(e) => setName(e.target.value)}
            onBlur={() => void saveName()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
            }}
          />
          <p className="settings-row-desc">Shown to people you share spaces with. Applies to all your devices.</p>
        </div>
      </div>

      <div className="settings-row">
        <div className="settings-row-label">Your devices</div>
        <ul className="account-devices">
          {status.devices.map((d) => {
            const isServer = d.kind === 'server'
            const Icon = isServer ? Server : d.platform === 'android' || d.platform === 'ios' ? Smartphone : Monitor
            return (
              <li key={d.deviceId} className="account-device">
                <Icon size={18} className="muted" aria-hidden="true" />
                <div className="account-device-main">
                  {renaming === d.deviceId ? (
                    <input
                      className="text-input"
                      autoFocus
                      aria-label="Device name"
                      value={renameValue}
                      maxLength={60}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onBlur={() => void saveRename(d)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                        if (e.key === 'Escape') {
                          e.stopPropagation()
                          setRenaming(null)
                        }
                      }}
                    />
                  ) : (
                    <div className="account-device-name">
                      {d.name || 'Unnamed device'}
                      {isServer ? <span className="tag">Always-on server</span> : null}
                      {d.thisDevice ? <span className="tag">This device</span> : null}
                    </div>
                  )}
                  <div className="muted account-device-seen">
                    {d.thisDevice ? (d.online ? 'Online now' : '') : lastSeenText(d)}
                  </div>
                  <DeviceVersion version={versions.find((v) => v.deviceId === d.deviceId)} />
                </div>
                <div className="account-device-actions">
                  {isServer && !d.thisDevice ? (
                    <button className="button-ghost" onClick={() => setAiTarget(d)}>
                      AI access on this server
                    </button>
                  ) : null}
                  <button
                    className="button-ghost"
                    onClick={() => {
                      setRenaming(d.deviceId)
                      setRenameValue(d.name)
                    }}
                  >
                    Rename
                  </button>
                  {!d.thisDevice ? (
                    <button
                      className="button-ghost"
                      onClick={() => {
                        setEraseRemoved(true)
                        setStopTarget(d)
                      }}
                    >
                      Remove device
                    </button>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
        <button className="button-secondary" onClick={() => setAddOpen(true)}>
          Add a device
        </button>
      </div>

      <div className="settings-row">
        <div className="settings-row-main">
          <div className="settings-row-text">
            <div className="settings-row-label">Recovery phrase</div>
            <p className="settings-row-desc">
              {status.hasAccountKey === false
                ? NO_ACCOUNT_KEY_TEXT
                : status.phraseSaved
                  ? 'Saved. 24 words that get your notes back on a new device.'
                  : '24 words that get your notes back on a new device. Not saved yet.'}
            </p>
          </div>
          {status.hasAccountKey === false ? null : (
            <button className="button-secondary" onClick={() => setPhraseOpen(true)}>
              View recovery phrase
            </button>
          )}
        </div>
      </div>

      {status.hasAccountKey === false ? null : (
        <>
          <div className="settings-row">
            <div className="settings-row-main">
              <div className="settings-row-text">
                <div className="settings-row-label">Recovery file</div>
                <p className="settings-row-desc">
                  A file and a password that get your notes back on a new device, instead of the 24 words.
                </p>
              </div>
              <button className="button-secondary" onClick={() => setFileOpen(true)}>
                Create recovery file…
              </button>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-main">
              <div className="settings-row-text">
                <div className="settings-row-label">{DROP_KEY_LABEL}</div>
                <p className="settings-row-desc">{DROP_KEY_DETAIL}</p>
              </div>
              <button className="button-secondary" onClick={() => setDropOpen(true)}>
                Remove account key…
              </button>
            </div>
          </div>
        </>
      )}

      <div className="settings-row">
        <div className="settings-row-main">
          <div className="settings-row-text">
            <div className="settings-row-label">Log out of this device</div>
            <p className="settings-row-desc">
              Removes this device from your account and erases its notes, spaces and keys.
            </p>
          </div>
          <button className="button-secondary" onClick={() => setLogoutOpen(true)}>
            Log out of this device…
          </button>
        </div>
      </div>

      {logoutOpen ? <LogoutDialog onClose={() => setLogoutOpen(false)} /> : null}

      {fileOpen ? (
        <RecoveryFileDialog
          onClose={() => setFileOpen(false)}
          onSaved={(fileName) => {
            setFileOpen(false)
            addToast({ message: fileName ? `Recovery file saved: ${fileName}` : 'Recovery file saved' })
            void refresh()
          }}
        />
      ) : null}

      {addOpen ? (
        <AddDeviceDialog
          onClose={() => {
            setAddOpen(false)
            void refresh()
          }}
        />
      ) : null}

      {aiTarget ? (
        <ServerAiAccessDialog
          device={aiTarget}
          onClose={() => setAiTarget(null)}
          onSaved={() => {
            setAiTarget(null)
            addToast({ message: 'AI access saved' })
          }}
        />
      ) : null}

      {phraseOpen ? (
        <Modal title="Recovery phrase" wide onClose={() => setPhraseOpen(false)}>
          <PhraseFlow
            mode="view"
            ownerName={status.displayName}
            onFinish={(saved) => {
              setPhraseOpen(false)
              if (saved) addToast({ message: 'Recovery phrase saved' })
              void refresh()
            }}
          />
        </Modal>
      ) : null}

      <ConfirmDialog
        open={dropOpen}
        title={DROP_KEY_LABEL}
        message={
          <p>
            {DROP_KEY_DETAIL} Keep your recovery phrase or a recovery file safe: you need one of them, or another device
            that still holds the key, to see the phrase again.
          </p>
        }
        confirmLabel="Remove account key"
        onConfirm={() => {
          setDropOpen(false)
          void call('account.dropAccountKey', {})
            .then(() => {
              addToast({ message: DROP_KEY_DONE })
              void refresh()
            })
            .catch((e) => setError(userMessage(e)))
        }}
        onCancel={() => setDropOpen(false)}
      />

      <ConfirmDialog
        open={stopTarget !== null}
        title="Remove device"
        message={
          <>
            <p>{stopTarget?.name || 'This device'} will stop receiving new changes and can't send you edits.</p>
            <label className="checkbox-row">
              <input type="checkbox" checked={eraseRemoved} onChange={(e) => setEraseRemoved(e.target.checked)} />
              <span>Also erase this device's notes the next time it connects</span>
            </label>
            <p className="muted">
              Erasing works only if that device comes online with PeerNotes running. Until then it keeps the notes it
              already downloaded; if it was lost or stolen, treat your notes as exposed.
            </p>
          </>
        }
        confirmLabel="Remove device"
        onConfirm={() => stopTarget && void stopSyncing(stopTarget)}
        onCancel={() => setStopTarget(null)}
      />
    </section>
  )
}
