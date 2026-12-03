import { Copy, Link2, UserPlus } from 'lucide-react'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { toDataURL as qrToDataURL } from 'qrcode'
import { QR_DARK, QR_ECL, QR_LIGHT, QR_LOGO_DATA_URL } from '@peernotes/shared/qr-style'
import { call } from '../api'
import { DeviceVersion, useDeviceVersions, type DeviceVersionInfo } from '../components/DeviceVersion'
import { Modal } from '../components/Modal'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { useToasts } from '../hooks/useToasts'
import { userMessage } from '../labels'
import { Person, SpaceRole } from '../types'
import { ConfirmDialog } from '../ui/ConfirmDialog'

type LinkInfo = {
  linkId: string
  code: string
  expires: number
  role: SpaceRole
}

// members.list reports membership, not remote presence, so no online state is shown.
type MemberDevice = { writer: string; person: string; status: 'active' | 'removed'; thisDevice: boolean }

type InviteInfo = {
  inviteId: string
  role: SpaceRole
  createdAt: number
  expires: number
  status: 'active' | 'used' | 'expired' | 'revoked'
}

interface ShareDialogProps {
  spaceId: string | null
  spaceName?: string
  onClose: () => void
  onLeave?: () => void
  onDelete?: () => void
}

export function ShareDialog({ spaceId, spaceName, onClose, onLeave, onDelete }: ShareDialogProps) {
  const versions = useDeviceVersions()
  const { add: addToast } = useToasts()
  const [role, setRole] = useState<SpaceRole>('editor')
  const [link, setLink] = useState<LinkInfo | null>(null)
  const [linkEnded, setLinkEnded] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [invites, setInvites] = useState<InviteInfo[]>([])
  // The live link (cancelled on close and unmount) and a counter
  // that lets a stale create response cancel itself.
  const liveRef = useRef<LinkInfo | null>(null)
  const createSeqRef = useRef(0)
  const [qrUrl, setQrUrl] = useState<string | null>(null)
  const [persons, setPersons] = useState<Person[]>([])
  const [devices, setDevices] = useState<MemberDevice[]>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [changing, setChanging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<Person | null>(null)

  const loadMembers = useCallback(async () => {
    if (!spaceId) return
    try {
      const res = await call<{ persons: Person[]; devices: MemberDevice[] }>('members.list', { spaceId })
      setPersons(res.persons)
      setDevices(res.devices)
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setLoading(false)
    }
  }, [spaceId])

  useEffect(() => {
    loadMembers()
  }, [loadMembers])

  useEffect(() => {
    if (!link) {
      setQrUrl(null)
      return
    }
    let cancelled = false
    qrToDataURL('peernotes://link?c=' + link.code.replace(/\D/g, ''), {
      errorCorrectionLevel: QR_ECL,
      margin: 1,
      width: 560,
      color: { dark: QR_DARK, light: QR_LIGHT }
    })
      .then((u) => {
        if (!cancelled) setQrUrl(u)
      })
      .catch(() => {
        if (!cancelled) setQrUrl(null)
      })
    return () => {
      cancelled = true
    }
  }, [link])

  const loadInvites = useCallback(async () => {
    if (!spaceId) return
    try {
      const list = await call<InviteInfo[]>('invites.list', { spaceId })
      setInvites(list.filter((i) => i.status === 'active'))
    } catch (e) {
      setError(userMessage(e))
    }
  }, [spaceId])

  const me = persons.find((p) => p.isMe && p.status === 'active')
  const canManage = me?.role === 'admin'

  useEffect(() => {
    if (canManage) void loadInvites()
  }, [canManage, loadInvites])

  const cancelLive = useCallback(() => {
    const live = liveRef.current
    liveRef.current = null
    if (live) call('link.cancel', { linkId: live.linkId }).catch(() => {})
  }, [])

  const stopLink = useCallback(() => {
    createSeqRef.current++
    cancelLive()
  }, [cancelLive])

  /** Cancel the current link (if any) and create a fresh one for `forRole`. */
  const createLink = useCallback(
    async (forRole: SpaceRole) => {
      if (!spaceId || !canManage) return
      cancelLive()
      const seq = ++createSeqRef.current
      setLink(null)
      setLinkEnded(false)
      setError(null)
      setCreating(true)
      try {
        const created = await call<LinkInfo>('link.create', { spaceId, role: forRole })
        if (seq !== createSeqRef.current) {
          // Superseded, or the dialog closed while this was in flight.
          call('link.cancel', { linkId: created.linkId }).catch(() => {})
          return
        }
        liveRef.current = created
        setLink(created)
        setNow(Date.now())
        void loadInvites()
      } catch (e) {
        if (seq === createSeqRef.current) setError(userMessage(e))
      } finally {
        if (seq === createSeqRef.current) setCreating(false)
      }
    },
    [spaceId, canManage, cancelLive, loadInvites]
  )

  // Opening the member list never creates an invite. Clean up a live code on
  // close, space switch, or loss of admin rights, including in-flight creates.
  useEffect(() => {
    setLink(null)
    setCreating(false)
    return stopLink
  }, [spaceId, canManage, stopLink])

  useBackendEvent('space.changed', (data) => {
    if ((data as { spaceId?: string } | null)?.spaceId === spaceId) void loadMembers()
  })

  useEffect(() => {
    if (!link || linkEnded) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [link, linkEnded])

  useBackendEvent('link.ended', (data) => {
    const d = data as { linkId?: string; reason?: string }
    if (!link || d.linkId !== link.linkId) return
    liveRef.current = null
    setLinkEnded(true)
    void loadMembers()
    void loadInvites()
  })

  function changeRole(next: SpaceRole) {
    setRole(next)
  }

  async function cancelCode() {
    const live = liveRef.current
    if (!live) return
    try {
      await call('link.cancel', { linkId: live.linkId })
      liveRef.current = null
      setLinkEnded(true)
      void loadInvites()
    } catch (e) {
      setError(userMessage(e))
    }
  }

  async function revokeInvite(invite: InviteInfo) {
    if (!spaceId) return
    setChanging(true)
    setError(null)
    try {
      await call('invites.revoke', { spaceId, inviteId: invite.inviteId })
      await loadInvites()
      addToast({ message: 'Invite revoked.' })
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setChanging(false)
    }
  }

  async function updateRole(person: Person, newRole: SpaceRole) {
    if (!spaceId) return
    setChanging(true)
    setError(null)
    try {
      await call('member.update', {
        spaceId,
        person: person.personId,
        role: newRole,
        displayName: person.displayName
      })
      await loadMembers()
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setChanging(false)
    }
  }

  async function remove(person: Person) {
    setConfirmRemove(person)
  }

  async function confirmRemoveMember() {
    const target = confirmRemove
    setConfirmRemove(null)
    if (!spaceId || !target) return
    setChanging(true)
    setError(null)
    try {
      await call('member.remove', { spaceId, person: target.personId })
      await loadMembers()
      addToast({ message: 'Member removed.' })
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setChanging(false)
    }
  }

  async function copyText(text: string, success: string) {
    try {
      await navigator.clipboard.writeText(text)
      addToast({ message: success })
    } catch {
      addToast({ message: 'Couldn\u2019t copy. Select the text and copy it by hand.' })
    }
  }

  const remaining = link ? Math.max(0, Math.floor((link.expires - now) / 1000)) : 0
  const expired = linkEnded || (link !== null && remaining <= 0)

  const title = 'Share & members'

  return (
    <>
      <Modal
        title={title}
        onClose={onClose}
        wide
        actions={
          me
            ? me.owner
              ? onDelete && (
                  <button className="button-danger" onClick={onDelete}>
                    Delete space
                  </button>
                )
              : onLeave && (
                  <button className="button-secondary" onClick={onLeave}>
                    Leave space
                  </button>
                )
            : undefined
        }
      >
        {spaceName ? <p className="section-label">{spaceName}</p> : null}
        {error ? (
          <div className="error-text" role="alert">
            {error}
          </div>
        ) : null}
        {loading && spaceId ? <p className="muted">Loading members…</p> : null}
        {!spaceId ? (
          <div className="empty-state" style={{ padding: 24 }}>
            <p>No space selected.</p>
          </div>
        ) : (
          <div className="share-dialog">
            {canManage ? (
              <section aria-label="Invite people">
                <div className="form-row">
                  <span className="section-label" id="share-role-label">
                    Role for new invites
                  </span>
                  <RolePicker value={role} onChange={changeRole} disabled={creating || (!!link && !expired)} />
                </div>

                {!link ? (
                  creating ? (
                    <div className="progress-row">
                      <div className="spinner" />
                      <span>Creating a code…</span>
                    </div>
                  ) : (
                    <button className="button-primary" onClick={() => void createLink(role)}>
                      <Link2 size={16} /> Create code
                    </button>
                  )
                ) : expired ? (
                  <div className="link-status-box">
                    <p>This code is no longer active.</p>
                    <button className="button-primary" onClick={() => void createLink(role)}>
                      New code
                    </button>
                  </div>
                ) : (
                  <div className="link-box">
                    <div className="link-qr-box">
                      {qrUrl ? (
                        <div className="link-qr-frame">
                          <img className="link-qr" src={qrUrl} alt="Invite QR code" width={240} height={240} />
                          <img
                            className="link-qr-logo"
                            src={QR_LOGO_DATA_URL}
                            alt=""
                            aria-hidden="true"
                            style={{ background: QR_LIGHT }}
                          />
                        </div>
                      ) : (
                        <div className="link-qr link-qr-placeholder">Generating QR…</div>
                      )}
                    </div>
                    <div className="form-row">
                      <label htmlFor="share-code">8-digit code</label>
                      <div className="invite-field">
                        <input id="share-code" className="text-input" readOnly value={link.code} />
                        <button
                          className="button-secondary"
                          aria-label="Copy code"
                          onClick={() => void copyText(link.code, 'Copied code.')}
                        >
                          <Copy size={16} />
                        </button>
                      </div>
                    </div>
                    <button className="button-secondary" onClick={() => void copyText(link.code, 'Copied code.')}>
                      <Copy size={16} /> Copy code
                    </button>
                    <p className="muted link-countdown">
                      Expires in {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}. It works once.
                    </p>
                    <button className="button-secondary" onClick={() => void cancelCode()}>
                      Cancel code
                    </button>
                    <p className="muted">Cancel this code before choosing another role.</p>
                  </div>
                )}

                <details className="invites-section" style={{ marginTop: 16 }}>
                  <summary className="section-label">Active invites ({invites.length})</summary>
                  {invites.length === 0 ? (
                    <p className="muted">No active invites.</p>
                  ) : (
                    invites.map((invite) => (
                      <div className="member-item" key={invite.inviteId}>
                        <div className="member-main">
                          <div className="member-name">{roleLabel(invite.role)}</div>
                          <div className="member-meta muted">Expires {formatTime(invite.expires)}</div>
                        </div>
                        <div className="member-controls">
                          <button
                            className="button-danger"
                            disabled={changing}
                            onClick={() => void revokeInvite(invite)}
                          >
                            Revoke
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </details>
              </section>
            ) : null}

            <table className="share-role-table">
              <caption>What each role can do</caption>
              <tbody>
                <tr>
                  <th scope="row">Owner</th>
                  <td>Everything, can't be removed</td>
                </tr>
                <tr>
                  <th scope="row">Admin</th>
                  <td>Invite people, change roles, remove people</td>
                </tr>
                <tr>
                  <th scope="row">Editor</th>
                  <td>Edit notes and folders</td>
                </tr>
                <tr>
                  <th scope="row">Viewer</th>
                  <td>Read only</td>
                </tr>
              </tbody>
            </table>
            <p className="muted">Only the owner can manage another admin or delete the space.</p>

            <div className="member-list" style={{ marginTop: 24 }}>
              <h3 className="section-label">
                <UserPlus size={14} /> People in this space
              </h3>
              {persons.length === 0 ? (
                <p className="muted">No other people yet.</p>
              ) : (
                persons
                  .filter((person) => person.status === 'active')
                  .map((person) => (
                    <PersonRow
                      key={person.personId}
                      person={person}
                      devices={devices.filter((d) => d.person === person.personId && d.status === 'active')}
                      versions={versions}
                      canChange={
                        canManage && !person.owner && (person.role !== 'admin' || !!me?.owner || !!person.isMe)
                      }
                      disabled={changing}
                      onRoleChange={(newRole) => updateRole(person, newRole)}
                      onRemove={() => remove(person)}
                    />
                  ))
              )}
            </div>
          </div>
        )}
      </Modal>
      <ConfirmDialog
        open={confirmRemove !== null}
        title="Remove member"
        message={
          confirmRemove ? <>Remove {personName(confirmRemove)}? They keep the notes already on their device.</> : null
        }
        confirmLabel="Remove"
        onConfirm={confirmRemoveMember}
        onCancel={() => setConfirmRemove(null)}
      />
    </>
  )
}

function PersonRow({
  person,
  devices,
  versions,
  canChange,
  disabled,
  onRoleChange,
  onRemove
}: {
  person: Person
  devices: MemberDevice[]
  versions: DeviceVersionInfo[]
  canChange: boolean
  disabled: boolean
  onRoleChange: (role: SpaceRole) => void
  onRemove: () => void
}) {
  return (
    <div className={`member-item ${person.status === 'removed' ? 'removed' : ''}`}>
      <div className="member-main">
        <div className={`member-name ${person.displayName ? '' : 'muted'}`}>{personName(person)}</div>
        <div className="member-meta">
          <span className="tag">{STATUS_LABELS[person.status] ?? person.status}</span>
          {person.isMe ? <span className="tag">You</span> : null}
          <span className="muted" style={{ marginLeft: 8 }}>
            {devices.length} device{devices.length === 1 ? '' : 's'}
          </span>
        </div>
        {/* The cache returns one writer per physical device. Its writer in a
            different space can differ, so group known versions by person. */}
        {versions
          .filter((v) => v.app && (v.personId === person.personId || devices.some((d) => d.writer === v.writer)))
          .map((version) => (
            <div className="member-device-version" key={version.deviceId}>
              {version.label || 'Device'}: <DeviceVersion version={version} />
            </div>
          ))}
      </div>
      <div className="member-controls">
        {canChange ? (
          <RoleSelect
            value={person.role}
            onChange={onRoleChange}
            disabled={disabled}
            label={`Role for ${personName(person)}`}
          />
        ) : (
          <span>{person.owner ? 'Owner' : roleLabel(person.role)}</span>
        )}
        {canChange && !person.isMe ? (
          <button
            className="button-danger"
            disabled={disabled}
            onClick={onRemove}
            aria-label={`Remove ${personName(person)}`}
          >
            Remove
          </button>
        ) : null}
      </div>
    </div>
  )
}

function RoleSelect({
  value,
  onChange,
  disabled,
  label
}: {
  value: SpaceRole
  onChange: (role: SpaceRole) => void
  disabled: boolean
  label: string
}) {
  return (
    <select
      className="settings-select"
      value={value}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => onChange(e.target.value as SpaceRole)}
    >
      <option value="admin">Admin</option>
      <option value="editor">Editor</option>
      <option value="viewer">Viewer</option>
    </select>
  )
}

function RolePicker({
  value,
  onChange,
  disabled
}: {
  value: SpaceRole
  onChange: (role: SpaceRole) => void
  disabled: boolean
}) {
  const roles: { value: SpaceRole; label: string; desc: string }[] = [
    { value: 'admin', label: 'Admin', desc: 'Invite people, change roles, remove people.' },
    { value: 'editor', label: 'Editor', desc: 'Edit notes and folders.' },
    { value: 'viewer', label: 'Viewer', desc: 'Read only.' }
  ]
  return (
    <div className="role-picker" role="radiogroup" aria-labelledby="share-role-label">
      {roles.map((role) => (
        <label key={role.value} className={`radio-row ${value === role.value ? 'selected' : ''}`}>
          <input
            type="radio"
            name="share-role"
            value={role.value}
            checked={value === role.value}
            disabled={disabled}
            onChange={() => onChange(role.value)}
          />
          <span className="radio-main">
            <span className="radio-label">{role.label}</span>
            <span className="radio-desc">{role.desc}</span>
          </span>
        </label>
      ))}
    </div>
  )
}

const STATUS_LABELS: Record<Person['status'], string> = {
  active: 'Member',
  removed: 'Removed'
}

function roleLabel(role: SpaceRole): string {
  return role === 'admin' ? 'Admin' : role === 'editor' ? 'Editor' : 'Viewer'
}

function personName(person: Person): string {
  if (person.displayName) return person.displayName
  return `Unnamed person · ${person.personId.slice(0, 4)}`
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString()
}
