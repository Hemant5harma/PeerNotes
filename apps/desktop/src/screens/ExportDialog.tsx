import React, { useRef, useState } from 'react'
import { exportNoteAs, type EmbedAttachment, type NoteExportFormat } from '@peernotes/editor'
import { call } from '../api'
import { Modal } from '../components/Modal'
import { useToasts } from '../hooks/useToasts'
import { userMessage } from '../labels'
import { useSetting } from '../settings-runtime'
import type { Note } from '../types'

const formats = [
  { id: 'pdf', label: 'PDF', description: 'Looks the same everywhere' },
  { id: 'md', label: 'Markdown', description: 'Keeps all formatting editable' },
  { id: 'txt', label: 'Plain text', description: 'Opens in any app' }
] as const

type FileAction = 'copy' | 'save'
type FileResult = { canceled: true } | { fileName: string }

async function writeNoteFile(action: FileAction, format: NoteExportFormat, name: string, content: string) {
  if (format !== 'pdf') return call<FileResult>('app.noteFile', { action, format, name, content })

  const root = document.createElement('div')
  root.id = 'pn-print-root'
  root.innerHTML = content
  const images = Array.from(root.querySelectorAll('img'))
  for (const image of images) image.loading = 'eager'
  const previousTitle = document.title
  document.body.append(root)
  document.title = name
  try {
    // Hidden print content does not trigger KaTeX font loads before printing.
    const mathFonts = root.querySelector('.katex')
      ? Array.from(document.fonts).filter((font) => font.family.startsWith('KaTeX_'))
      : []
    const fontLoads = [
      ...mathFonts.map((font) => font.load()),
      document.fonts.load('11pt "Source Serif 4 Variable"', root.textContent ?? '')
    ]
    const code = root.querySelector('code')
    if (code) fontLoads.push(document.fonts.load('11pt "JetBrains Mono Variable"', code.textContent ?? ''))
    await Promise.all([
      ...images.map((image) => image.decode().catch(() => image.replaceWith(image.alt))),
      ...fontLoads
    ])
    await document.fonts.ready
    return await call<FileResult>('app.noteFile', { action, format, name })
  } finally {
    root.remove()
    document.title = previousTitle
  }
}

export function ExportDialog({
  spaceId,
  noteId,
  noteTitles,
  flush,
  onClose
}: {
  spaceId: string
  noteId: string
  noteTitles: string[]
  flush: () => Promise<boolean>
  onClose: () => void
}) {
  const [webImages] = useSetting<boolean>('privacy.webImages')
  const { add: addToast } = useToasts()
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function run(format: (typeof formats)[number], action: FileAction | 'text') {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      if (!(await flush())) {
        setError('Your latest edits could not be saved. Try again before exporting.')
        return
      }
      if (action === 'text') {
        // The note as written: embedded images would paste as megabytes of base64.
        const { body } = await call<Note>('notes.get', { spaceId, noteId })
        await navigator.clipboard.writeText(body)
        addToast({ message: 'Copied as Markdown — paste it anywhere.' })
        onClose()
        return
      }
      const [note, attachments] = await Promise.all([
        call<Note>('notes.get', { spaceId, noteId }),
        call<EmbedAttachment[]>('attachments.list', { spaceId })
      ])
      const name = note.name || 'Untitled'
      const { content, missing } = await exportNoteAs(format.id, {
        name,
        body: note.body,
        attachments,
        noteTitles,
        webImages: webImages === true,
        loadAttachment: async (hash) => {
          try {
            const image = await call<{ mime: string; data: string }>('attachment.get', { spaceId, hash })
            return image.mime.startsWith('image/') ? `data:${image.mime};base64,${image.data}` : null
          } catch {
            return null
          }
        }
      })
      const omitted =
        missing > 0
          ? ` ${missing} ${missing === 1 ? 'image' : 'images'} not on this device ${missing === 1 ? 'was' : 'were'} left out.`
          : ''
      const result = await writeNoteFile(action, format.id, name, content)
      if ('canceled' in result) return
      if (action === 'copy') {
        addToast({ message: `${format.label} copied — paste it into a chat, email or folder.${omitted}` })
      } else {
        addToast({
          message: `Saved ${result.fileName}${omitted}`,
          action: {
            label: 'Show in folder',
            onClick: () => {
              void call('app.showNoteFile').catch((e) => addToast({ message: userMessage(e) }))
            }
          }
        })
      }
      onClose()
    } catch (e) {
      setError(userMessage(e))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Share or export"
      onClose={() => {
        if (!busyRef.current) onClose()
      }}
    >
      <div className="note-export-formats" role="group" aria-label="Export formats">
        {formats.map((format) => (
          <div className="note-export-row" key={format.id}>
            <div>
              <strong>{format.label}</strong>
              <div className="muted">{format.description}</div>
            </div>
            <button
              type="button"
              className="button-primary"
              aria-label={`Copy file: ${format.label}`}
              aria-disabled={busy}
              onClick={() => void run(format, 'copy')}
            >
              Copy file
            </button>
            <button
              type="button"
              className="button-secondary"
              aria-label={`Save ${format.label}`}
              aria-disabled={busy}
              onClick={() => void run(format, 'save')}
            >
              Save…
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        className="button-ghost note-export-text"
        aria-disabled={busy}
        onClick={() => void run(formats[1], 'text')}
      >
        Copy as Markdown text
      </button>
      {busy ? <div role="status">Preparing export…</div> : null}
      {error ? (
        <div className="error" role="alert">
          {error}
        </div>
      ) : null}
    </Modal>
  )
}
