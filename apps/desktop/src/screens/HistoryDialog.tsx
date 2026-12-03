import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { call } from '../api'
import { Modal } from '../components/Modal'
import { useToasts } from '../hooks/useToasts'
import { userMessage } from '../labels'
import { ConfirmDialog } from '../ui/ConfirmDialog'

type VersionKind = 'auto' | 'named' | 'restore' | 'ai'

type VersionItem = {
  versionId: string
  createdAt: number
  deviceId?: string
  deviceName?: string | null
  kind: VersionKind
  label: string | null
  size: number
}

type VersionFull = VersionItem & { noteId: string; text: string }

export type DiffLine = { type: 'same' | 'add' | 'del'; text: string }

/** Line diff from `from` to `to` (LCS). 'add' = only in `to`, 'del' = only in `from`. */
export function diffLines(from: string, to: string): DiffLine[] {
  const a = from.split('\n')
  const b = to.split('\n')
  const n = a.length
  const m = b.length
  const w = m + 1
  const t = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1])
    }
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: 'same', text: a[i] })
      i++
      j++
    } else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) {
      out.push({ type: 'del', text: a[i] })
      i++
    } else {
      out.push({ type: 'add', text: b[j] })
      j++
    }
  }
  while (i < n) out.push({ type: 'del', text: a[i++] })
  while (j < m) out.push({ type: 'add', text: b[j++] })
  return out
}

function relTime(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 45) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date(ms))
}

function kindLabel(v: VersionItem): string {
  if (v.kind === 'named') return v.label || 'Saved version'
  if (v.kind === 'restore') return 'Restore'
  if (v.kind === 'ai') return 'AI'
  return 'Auto'
}

interface HistoryDialogProps {
  spaceId: string
  noteId: string
  noteName: string
  canWrite: boolean
  onClose: () => void
  /** The note text changed (a version was restored): reload the editor. */
  onRestored: () => void | Promise<void>
  /** A copy was created: open it. */
  onOpenNote: (noteId: string, folderId: string) => void | Promise<void>
}

export function HistoryDialog({
  spaceId,
  noteId,
  noteName,
  canWrite,
  onClose,
  onRestored,
  onOpenNote
}: HistoryDialogProps) {
  const { add: addToast } = useToasts()
  const [versions, setVersions] = useState<VersionItem[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [version, setVersion] = useState<VersionFull | null>(null)
  const [currentText, setCurrentText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [naming, setNaming] = useState(false)
  const [label, setLabel] = useState('')
  const [confirmRestore, setConfirmRestore] = useState(false)

  const load = useCallback(
    async (select?: string) => {
      try {
        const [list, note] = await Promise.all([
          call<VersionItem[]>('notes.history', { spaceId, noteId }),
          call<{ body: string }>('notes.get', { spaceId, noteId })
        ])
        setVersions(list)
        setCurrentText(note.body ?? '')
        setSelectedId((cur) => select ?? cur ?? list[0]?.versionId ?? null)
      } catch (e) {
        setError(userMessage(e))
        setVersions((v) => v ?? [])
      }
    },
    [spaceId, noteId]
  )

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!selectedId) {
      setVersion(null)
      return
    }
    let cancelled = false
    call<VersionFull>('notes.version', { spaceId, noteId, versionId: selectedId })
      .then((v) => {
        if (!cancelled) setVersion(v)
      })
      .catch((e) => {
        if (!cancelled) setError(userMessage(e))
      })
    return () => {
      cancelled = true
    }
  }, [spaceId, noteId, selectedId])

  const diff = useMemo(() => (version ? diffLines(version.text, currentText) : []), [version, currentText])
  const identical = version !== null && version.text === currentText

  async function saveVersion(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const v = await call<VersionItem>('notes.saveVersion', { spaceId, noteId, label: label.trim() })
      setNaming(false)
      setLabel('')
      await load(v.versionId)
      addToast({ message: 'Version saved.' })
    } catch (err) {
      setError(userMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function restore() {
    setConfirmRestore(false)
    if (!selectedId) return
    setBusy(true)
    setError(null)
    try {
      await call('notes.restoreVersion', { spaceId, noteId, versionId: selectedId })
      await onRestored()
      addToast({ message: 'Version restored. The text before the restore is saved in history.' })
      onClose()
    } catch (err) {
      setError(userMessage(err))
      setBusy(false)
    }
  }

  async function copyAsNote() {
    if (!selectedId) return
    setBusy(true)
    setError(null)
    try {
      const res = await call<{ noteId: string; folderId: string }>('notes.copyVersionAsNote', {
        spaceId,
        noteId,
        versionId: selectedId
      })
      await onOpenNote(res.noteId, res.folderId)
      addToast({ message: 'Copied as a new note.' })
      onClose()
    } catch (err) {
      setError(userMessage(err))
      setBusy(false)
    }
  }

  return (
    <>
      <Modal title={`History: ${noteName || 'Untitled'}`} onClose={onClose} wide>
        {error ? (
          <div className="error-text" role="alert">
            {error}
          </div>
        ) : null}
        {canWrite ? (
          <div className="history-save">
            {naming ? (
              <form className="history-save-form" onSubmit={saveVersion}>
                <input
                  value={label}
                  maxLength={40}
                  placeholder="Name this version"
                  aria-label="Version name"
                  autoFocus
                  onChange={(e) => setLabel(e.target.value)}
                />
                <button type="submit" className="button-primary" disabled={busy}>
                  Save
                </button>
                <button
                  type="button"
                  className="button-secondary"
                  onClick={() => {
                    setNaming(false)
                    setLabel('')
                  }}
                >
                  Cancel
                </button>
              </form>
            ) : (
              <button className="button-secondary" onClick={() => setNaming(true)} disabled={busy}>
                Save version…
              </button>
            )}
          </div>
        ) : null}

        {versions === null ? (
          <div className="empty-state">Loading…</div>
        ) : versions.length === 0 ? (
          <div className="empty-state">
            No earlier versions yet. PeerNotes saves one automatically when you pause for 10 minutes.
          </div>
        ) : (
          <div className="history-dialog">
            <ul className="history-list" role="listbox" aria-label="Versions">
              {versions.map((v) => (
                <li key={v.versionId} role="presentation">
                  <button
                    type="button"
                    role="option"
                    aria-selected={v.versionId === selectedId}
                    className={`history-item ${v.versionId === selectedId ? 'current' : ''}`}
                    onClick={() => setSelectedId(v.versionId)}
                  >
                    <span className="history-item-meta">
                      <span className={`history-badge history-badge-${v.kind}`}>{kindLabel(v)}</span>
                      <span>{relTime(v.createdAt)}</span>
                    </span>
                    {v.deviceName ? <span className="history-item-meta">{v.deviceName}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
            <div className="history-preview">
              {version ? (
                <>
                  <div className="history-preview-note muted">
                    {identical ? 'Same as the current note.' : 'Changes from this version to the current note:'}
                  </div>
                  <pre className="history-diff" aria-label="Version text compared with the current note">
                    {diff.map((l, i) => (
                      <div key={i} className={`history-diff-line history-diff-${l.type}`}>
                        <span aria-hidden="true" className="history-diff-sign">
                          {l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}
                        </span>
                        {l.type === 'add' ? (
                          <span className="history-sr">added: </span>
                        ) : l.type === 'del' ? (
                          <span className="history-sr">removed: </span>
                        ) : null}
                        {l.text || ' '}
                      </div>
                    ))}
                  </pre>
                  {canWrite ? (
                    <div className="history-actions">
                      <button
                        className="button-primary"
                        onClick={() => setConfirmRestore(true)}
                        disabled={busy || identical}
                      >
                        Restore this version
                      </button>
                      <button className="button-secondary" onClick={copyAsNote} disabled={busy}>
                        Copy as new note
                      </button>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="empty-state">Loading…</div>
              )}
            </div>
          </div>
        )}
      </Modal>
      <ConfirmDialog
        open={confirmRestore}
        title="Restore this version"
        message="The note will go back to this version. The current text is saved to history first, so you can undo this."
        confirmLabel="Restore"
        tone="primary"
        onConfirm={restore}
        onCancel={() => setConfirmRestore(false)}
      />
    </>
  )
}
