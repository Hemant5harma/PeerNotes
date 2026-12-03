import { FilePlus, Trash2 } from 'lucide-react'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { call } from '../api'
import { Modal } from '../components/Modal'
import { Preview } from '../components/Preview'
import { useToasts } from '../hooks/useToasts'
import { userMessage } from '../labels'
import { ConfirmDialog } from '../ui/ConfirmDialog'

type AttachmentItem = {
  hash: string
  name: string
  mime: string
  size: number
  stored?: string
  deleted?: boolean
  w?: number
  h?: number
  duration?: number
}

type AttachmentFull = AttachmentItem & {
  data: string
  thumb?: string
}

interface AttachmentsDialogProps {
  spaceId: string
  onClose: () => void
}

export function AttachmentsDialog({ spaceId, onClose }: AttachmentsDialogProps) {
  const { add: addToast } = useToasts()
  const [attachments, setAttachments] = useState<AttachmentItem[]>([])
  const [selected, setSelected] = useState<AttachmentFull | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<AttachmentFull | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try {
      const list = await call<AttachmentItem[]>('attachments.list', { spaceId })
      setAttachments(list.filter((a) => !a.deleted))
    } catch (e) {
      setError(userMessage(e))
    }
  }, [spaceId])

  useEffect(() => {
    load()
  }, [load])

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = async () => {
      const result = reader.result as string
      const comma = result.indexOf(',')
      const data = comma === -1 ? result : result.slice(comma + 1)
      const mime = file.type || 'application/octet-stream'
      await put(file.name, mime, data)
    }
    reader.readAsDataURL(file)
    e.target.value = ''
  }

  async function put(name: string, mime: string, data: string) {
    setLoading(true)
    setError(null)
    try {
      await call('attachment.put', { spaceId, name, mime, data })
      addToast({ message: `“${name}” uploaded.` })
      await load()
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setLoading(false)
    }
  }

  async function openAttachment(att: AttachmentItem) {
    setLoading(true)
    setError(null)
    try {
      const full = await call<AttachmentFull>('attachment.get', { spaceId, hash: att.hash })
      setSelected(full)
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setLoading(false)
    }
  }

  async function deleteSelected() {
    if (!selected) return
    setConfirmDelete(selected)
  }

  async function confirmDeleteAttachment() {
    const target = confirmDelete
    setConfirmDelete(null)
    if (!target) return
    setLoading(true)
    try {
      await call('attachment.delete', { spaceId, hash: target.hash })
      setSelected(null)
      await load()
      addToast({ message: 'Attachment deleted.' })
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <Modal title="Attachments" onClose={onClose} wide>
        <input type="file" ref={fileRef} className="file-input-hidden" onChange={handleFile} />
        <div className="attachments-header">
          <button className="button-primary" onClick={() => fileRef.current?.click()} disabled={loading}>
            <FilePlus size={16} /> Add
          </button>
        </div>
        {error ? <div className="error-text">{error}</div> : null}

        {attachments.length === 0 ? (
          <div className="empty-state">No attachments yet.</div>
        ) : (
          <div className="attachments-list">
            {attachments.map((att) => (
              <button key={att.hash} className="attachment-row" onClick={() => openAttachment(att)} disabled={loading}>
                <span className="attachment-name">{att.name}</span>
                <span className="attachment-meta">{att.mime}</span>
                <span className="attachment-meta">{formatBytes(att.size)}</span>
              </button>
            ))}
          </div>
        )}

        {selected ? (
          <div className="attachment-preview-box">
            <Preview
              attachment={{ name: selected.name, mime: selected.mime, data: selected.data, size: selected.size }}
            />
            <div className="attachment-preview-actions">
              <button className="button-danger" onClick={deleteSelected} disabled={loading}>
                <Trash2 size={16} /> Delete
              </button>
              <button className="button-secondary" onClick={() => setSelected(null)}>
                Close preview
              </button>
            </div>
          </div>
        ) : null}
      </Modal>
      <ConfirmDialog
        open={confirmDelete !== null}
        title="Delete attachment"
        message={confirmDelete ? <>Delete “{confirmDelete.name}”? This removes it from every note.</> : null}
        confirmLabel="Delete"
        onConfirm={confirmDeleteAttachment}
        onCancel={() => setConfirmDelete(null)}
      />
    </>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
