import * as ContextMenu from '@radix-ui/react-context-menu'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Copy,
  FileText,
  History,
  ImageIcon,
  Link2,
  List,
  MapPin,
  MoreHorizontal,
  Pin,
  Trash2,
  Users
} from 'lucide-react'
import { call, ApiError } from '../api'
import { useToasts } from '../hooks/useToasts'
import { Preview } from '../components/Preview'
import type { NoteEditorHandle } from '../components/NoteEditor'
import type { Note, Person, Space } from '../types'
import type { StatusDevice } from './StatusBar'
import {
  escapeWikilinkPart,
  extractAttachmentRefs,
  extractHeadings,
  extractWikilinks,
  wordCount
} from '@peernotes/shared/note-info'
import { headingAtLine, watchNoteInfo } from './note-outline'

interface BacklinkInfo {
  noteId: string
  name: string
  folderId: string
  excerpt: string
}

interface AttachmentInfo {
  hash: string
  name: string
  mime: string
  size: number
  thumb: string | null
  w: number | null
  h: number | null
}

interface VersionInfo {
  versionId: string
  createdAt: number
  deviceName: string
  kind: string
  label: string | null
}

interface NoteInfoPanelProps {
  spaceId: string | null
  space: Space | null
  note: Note | null
  folderPath: string
  editorRef: React.RefObject<NoteEditorHandle | null>
  writable: boolean
  pinned: boolean
  onOpenWikilink: (target: string) => void
  onOpenHistory: () => void
  onOpenSharing: () => void
  onMoveNote: () => void
  onPin: () => void
  onDuplicate: () => void
  onExport: () => void
  onDelete: () => void
  onRemoveAttachment?: (hash: string) => void
  devices?: StatusDevice[] | null
}

const SECTIONS = ['outline', 'links', 'attachments', 'history', 'members', 'details', 'actions'] as const

type SectionKey = (typeof SECTIONS)[number]

const DEVICE_TOKENS = [
  '--device-iris',
  '--device-moss',
  '--device-amber',
  '--device-rose',
  '--device-sky',
  '--device-plum'
]

function deviceColorFor(id: string): string {
  let hash = 0
  for (let i = 0; i < id.length; i++) hash = id.charCodeAt(i) + ((hash << 5) - hash)
  const index = Math.abs(hash) % DEVICE_TOKENS.length
  return `var(${DEVICE_TOKENS[index]})`
}

function deviceLabel(rawId: string | null | undefined, devices?: StatusDevice[] | null): string {
  if (!rawId) return '—'
  if (devices) {
    const known = devices.find((d) => d.deviceId === rawId)
    const label = known?.name
    if (label && label !== rawId) return label
    const me = devices.find((d) => d.thisDevice)
    if (me && rawId === me.deviceId) return 'This device'
  }
  return 'Unknown device'
}

function DeviceName({ rawId, devices }: { rawId: string | null | undefined; devices?: StatusDevice[] | null }) {
  return <>{deviceLabel(rawId, devices)}</>
}

function readCollapsed(): Set<SectionKey> {
  try {
    const raw = localStorage.getItem('peernotes.rightPanel.collapsed')
    if (!raw) return new Set()
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) return new Set(parsed.filter((k): k is SectionKey => SECTIONS.includes(k as SectionKey)))
  } catch {
    // Ignore bad stored state.
  }
  return new Set()
}

function writeCollapsed(collapsed: Set<SectionKey>) {
  try {
    localStorage.setItem('peernotes.rightPanel.collapsed', JSON.stringify([...collapsed]))
  } catch {
    // Ignore storage errors.
  }
}

function formatDateTime(ts: number): string {
  const d = new Date(ts)
  const today = new Date()
  const isToday =
    d.getDate() === today.getDate() && d.getMonth() === today.getMonth() && d.getFullYear() === today.getFullYear()
  const date = isToday
    ? 'Today'
    : d.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: isSameYear(d, today) ? undefined : 'numeric'
      })
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return `${date}, ${time}`
}

function isSameYear(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear()
}

function formatDeviceDot(id: string | undefined) {
  return { background: deviceColorFor(id || '') }
}

function useNoteInfo(editorRef: React.RefObject<NoteEditorHandle | null>, spaceId: string | null, note: Note | null) {
  const [text, setText] = useState<string>()
  const [line, setLine] = useState(0)
  const noteId = note?.noteId
  useEffect(() => {
    const editor = editorRef.current
    if (editor && editor.noteId === noteId && editor.spaceId === (spaceId ?? undefined)) {
      return watchNoteInfo(editor, setText, setLine)
    }
    setText(undefined)
    setLine(0)
  }, [editorRef, spaceId, noteId])
  return { text: text ?? note?.body ?? '', line }
}

export function NoteInfoPanel({
  spaceId,
  space,
  note,
  folderPath,
  editorRef,
  writable,
  pinned,
  onOpenWikilink,
  onOpenHistory,
  onOpenSharing,
  onMoveNote,
  onPin,
  onDuplicate,
  onExport,
  onDelete,
  onRemoveAttachment,
  devices
}: NoteInfoPanelProps) {
  const { add: addToast } = useToasts()
  const { text, line } = useNoteInfo(editorRef, spaceId, note)
  const headings = useMemo(() => extractHeadings(text), [text])
  const wikilinks = useMemo(() => extractWikilinks(text), [text])
  const attachmentHashes = useMemo(() => extractAttachmentRefs(text), [text])
  const wordCountValue = useMemo(() => wordCount(text), [text])

  const [collapsed, setCollapsed] = useState<Set<SectionKey>>(readCollapsed)
  const outlineRef = useRef<HTMLDivElement>(null)
  const activeHeadingRef = useRef<HTMLButtonElement>(null)
  const activeHeading = headingAtLine(headings, line)
  const outlineCollapsed = collapsed.has('outline')

  useEffect(() => {
    const outline = outlineRef.current
    const active = activeHeadingRef.current
    if (!outline || !active) return
    const item = active.getBoundingClientRect()
    const pane = outline.getBoundingClientRect()
    if (item.top < pane.top) outline.scrollTop += item.top - pane.top
    else if (item.bottom > pane.bottom) outline.scrollTop += item.bottom - pane.bottom
  }, [activeHeading, headings, outlineCollapsed])
  const [error, setError] = useState<string | null>(null)
  const [backlinks, setBacklinks] = useState<BacklinkInfo[]>([])
  const [attachments, setAttachments] = useState<AttachmentInfo[]>([])
  const [history, setHistory] = useState<VersionInfo[]>([])
  const [members, setMembers] = useState<Person[]>([])
  const [selectedAttachment, setSelectedAttachment] = useState<{ info: AttachmentInfo; data?: string } | null>(null)

  const noteId = note?.noteId ?? null
  const attachmentHashesRef = useRef(attachmentHashes)
  attachmentHashesRef.current = attachmentHashes
  const attachmentKey = attachmentHashes.join(',')
  const reloadRef = useRef<(() => void) | null>(null)

  const toggleSection = useCallback((key: SectionKey) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      writeCollapsed(next)
      return next
    })
  }, [])

  useEffect(() => {
    if (!spaceId || !noteId) {
      reloadRef.current = null
      setBacklinks([])
      setAttachments([])
      setHistory([])
      setMembers([])
      setError(null)
      return
    }
    let cancelled = false
    async function loadAll() {
      try {
        setError(null)
        const [backlinksResult, attachmentsResult, historyResult, membersResult] = await Promise.allSettled([
          call<BacklinkInfo[]>('notes.backlinks', { spaceId, noteId }),
          call<AttachmentInfo[]>('attachments.list', { spaceId }),
          call<VersionInfo[]>('notes.history', { spaceId, noteId }),
          call<{ persons: Person[] }>('members.list', { spaceId })
        ])
        if (cancelled) return
        if (backlinksResult.status === 'fulfilled') {
          const items = backlinksResult.value
          setBacklinks(items.filter((b) => b.noteId !== noteId).sort((a, b) => a.name.localeCompare(b.name)))
        } else {
          throw backlinksResult.reason
        }
        if (attachmentsResult.status === 'fulfilled') {
          const map = new Map(attachmentsResult.value.map((a) => [a.hash, a]))
          setAttachments(
            attachmentHashesRef.current.map(
              (h: string) =>
                map.get(h) ?? { hash: h, name: 'Unknown', mime: '', size: 0, thumb: null, w: null, h: null }
            )
          )
        } else {
          throw attachmentsResult.reason
        }
        if (historyResult.status === 'fulfilled') {
          setHistory(historyResult.value)
        } else {
          throw historyResult.reason
        }
        if (membersResult.status === 'fulfilled') {
          setMembers(membersResult.value.persons.filter((p) => p.status !== 'removed'))
        } else {
          throw membersResult.reason
        }
      } catch (e) {
        if (!cancelled) {
          setBacklinks([])
          setAttachments([])
          setHistory([])
          setMembers([])
          setError(e instanceof ApiError ? e.message : 'Could not load note info.')
        }
      } finally {
        // no-op
      }
    }
    reloadRef.current = () => {
      void loadAll()
    }
    loadAll()
    const id = setInterval(loadAll, 5000)
    return () => {
      cancelled = true
      reloadRef.current = null
      clearInterval(id)
    }
  }, [spaceId, noteId])

  // Edits that change the note's references reload the panel, debounced so
  // typing does not fire four RPCs per keystroke.
  useEffect(() => {
    const t = setTimeout(() => {
      reloadRef.current?.()
    }, 750)
    return () => clearTimeout(t)
  }, [attachmentKey, wikilinks])

  // Update the attachment list when the hashes extracted from the text change.
  useEffect(() => {
    if (!spaceId) return
    let cancelled = false
    async function refreshAttachments() {
      try {
        const list = await call<AttachmentInfo[]>('attachments.list', { spaceId })
        if (cancelled) return
        const map = new Map(list.map((a) => [a.hash, a]))
        setAttachments(
          attachmentHashes.map(
            (h: string) => map.get(h) ?? { hash: h, name: 'Unknown', mime: '', size: 0, thumb: null, w: null, h: null }
          )
        )
      } catch {
        // Fail silently here; the main interval already shows errors.
      }
    }
    refreshAttachments()
    return () => {
      cancelled = true
    }
  }, [spaceId, attachmentHashes])

  const linkedNotes = useMemo(() => {
    const out: { noteId?: string; name: string; excerpt: string; direction: 'out' | 'in' }[] = []
    for (const name of wikilinks) {
      out.push({ name, excerpt: '', direction: 'out' })
    }
    for (const b of backlinks) {
      out.push({ noteId: b.noteId, name: b.name, excerpt: b.excerpt, direction: 'in' })
    }
    return out
  }, [wikilinks, backlinks])

  const recentHistory = useMemo(() => history.slice(0, 3), [history])

  const createdAt = useMemo(() => {
    if (history.length > 0) return history[history.length - 1].createdAt
    return note?.updatedAt ?? 0
  }, [history, note])

  const lastEdit = useMemo(() => {
    if (history.length > 0) return formatDateTime(history[0].createdAt)
    if (note?.updatedAt) return formatDateTime(note.updatedAt)
    return '—'
  }, [history, note])

  const createdText = useMemo(() => (createdAt ? formatDateTime(createdAt) : '—'), [createdAt])
  const lastDeviceId = useMemo(() => history[0]?.deviceName || note?.updatedBy || null, [history, note])

  const showMembers = space?.kind !== 'personal' && members.length > 0

  const sectionCount = (key: SectionKey) => {
    switch (key) {
      case 'outline':
        return headings.length
      case 'links':
        return linkedNotes.length
      case 'attachments':
        return attachments.length
      case 'history':
        return history.length
      case 'members':
        return members.length
      default:
        return 0
    }
  }

  function onOpenAttachment(info: AttachmentInfo) {
    if (!spaceId) return
    // For images we need the full data URL; for other files the metadata is enough.
    if (info.mime.startsWith('image/')) {
      call<{ name: string; mime: string; data: string; size: number }>('attachment.get', {
        spaceId,
        hash: info.hash
      }).then(
        (a) => setSelectedAttachment({ info, data: a.data }),
        (e) => {
          if (e instanceof ApiError && e.code === 'NOT_FOUND') addToast({ message: 'Attachment not found.' })
          else addToast({ message: 'Could not open attachment.' })
        }
      )
    } else {
      setSelectedAttachment({ info })
    }
  }

  function handleRemoveAttachment(hash: string) {
    onRemoveAttachment?.(hash)
  }

  if (!note) {
    return (
      <aside className="right-panel" aria-label="About this note" tabIndex={-1}>
        <div className="right-panel-empty">No note selected.</div>
      </aside>
    )
  }

  return (
    <>
      <aside className="right-panel" aria-label="About this note" tabIndex={-1}>
        {error ? <div className="right-panel-error">{error}</div> : null}

        {headings.length > 0 ? (
          <Section
            title="Outline"
            icon={<List size={14} />}
            count={headings.length}
            collapsed={outlineCollapsed}
            onToggle={() => toggleSection('outline')}
          >
            <div className="right-panel-outline" ref={outlineRef}>
              {headings.map((h) => (
                <button
                  key={`${h.line}-${h.text}`}
                  type="button"
                  ref={h.line === activeHeading ? activeHeadingRef : undefined}
                  className="right-panel-outline-item"
                  style={{ paddingLeft: `${8 + (h.level - 1) * 12}px` }}
                  aria-label={`Heading ${h.level}: ${h.text}`}
                  aria-current={h.line === activeHeading ? 'location' : undefined}
                  onClick={() => {
                    editorRef.current?.scrollToLine(h.line)
                    editorRef.current?.focus()
                  }}
                >
                  {h.text}
                </button>
              ))}
            </div>
          </Section>
        ) : null}

        {linkedNotes.length > 0 ? (
          <Section
            title="Linked notes"
            icon={<Link2 size={14} />}
            count={linkedNotes.length}
            collapsed={collapsed.has('links')}
            onToggle={() => toggleSection('links')}
          >
            <div className="right-panel-links">
              {linkedNotes.map((item, idx) => (
                <button
                  key={`${item.direction}-${item.name}-${idx}`}
                  className="right-panel-link"
                  onClick={() => onOpenWikilink(escapeWikilinkPart(item.name))}
                >
                  <span
                    className="right-panel-avatar"
                    style={{ background: item.direction === 'out' ? 'var(--accent)' : 'var(--device-moss)' }}
                  >
                    {item.direction === 'out' ? '→' : '←'}
                  </span>
                  <span className="right-panel-link-main">
                    <span className="right-panel-link-name">{item.name}</span>
                    {item.excerpt ? <span className="right-panel-link-excerpt">{item.excerpt}</span> : null}
                  </span>
                </button>
              ))}
            </div>
          </Section>
        ) : null}

        {attachments.length > 0 ? (
          <Section
            title="Photos and files"
            icon={<ImageIcon size={14} />}
            count={attachments.length}
            collapsed={collapsed.has('attachments')}
            onToggle={() => toggleSection('attachments')}
          >
            <div className="right-panel-attachments">
              {attachments.map((att) => (
                <ContextMenu.Root key={att.hash}>
                  <ContextMenu.Trigger asChild>
                    <button
                      className="right-panel-attachment"
                      onClick={() => onOpenAttachment(att)}
                      aria-label={`${att.name} attachment`}
                    >
                      <AttachmentThumbnail att={att} />
                      <span className="right-panel-attachment-name">{att.name}</span>
                    </button>
                  </ContextMenu.Trigger>
                  <ContextMenu.Portal>
                    <ContextMenu.Content className="context-menu-content" alignOffset={-4}>
                      <ContextMenu.Item className="context-menu-item" onSelect={() => onOpenAttachment(att)}>
                        <FileText size={14} /> Open
                      </ContextMenu.Item>
                      <ContextMenu.Item
                        className="context-menu-item context-menu-item-danger"
                        onSelect={() => handleRemoveAttachment(att.hash)}
                        disabled={!writable}
                      >
                        <Trash2 size={14} /> Remove from note
                      </ContextMenu.Item>
                    </ContextMenu.Content>
                  </ContextMenu.Portal>
                </ContextMenu.Root>
              ))}
            </div>
          </Section>
        ) : null}

        {history.length > 0 ? (
          <Section
            title="History"
            icon={<History size={14} />}
            collapsed={collapsed.has('history')}
            onToggle={() => toggleSection('history')}
          >
            <div className="right-panel-history">
              {recentHistory.map((v) => (
                <div key={v.versionId} className="right-panel-history-row">
                  <span className="right-panel-device-dot" style={formatDeviceDot(v.deviceName)} />
                  <span className="right-panel-history-meta">
                    {formatDateTime(v.createdAt)} · <DeviceName rawId={v.deviceName} devices={devices} />
                  </span>
                </div>
              ))}
              <button className="right-panel-see-all" onClick={onOpenHistory}>
                See all
              </button>
            </div>
          </Section>
        ) : null}

        {showMembers ? (
          <Section
            title="Shared with"
            icon={<Users size={14} />}
            count={members.length}
            collapsed={collapsed.has('members')}
            onToggle={() => toggleSection('members')}
          >
            <div className="right-panel-members">
              {members.map((p) => (
                <div key={p.personId} className="right-panel-member">
                  <span className="right-panel-device-dot" style={formatDeviceDot(p.personId)} />
                  <span className="right-panel-member-name">
                    {p.displayName || 'Unnamed'} {p.isMe ? '(you)' : ''}
                  </span>
                </div>
              ))}
              <button className="right-panel-see-all" onClick={onOpenSharing}>
                Invite
              </button>
            </div>
          </Section>
        ) : null}

        <Section
          title="Details"
          icon={<MapPin size={14} />}
          collapsed={collapsed.has('details')}
          onToggle={() => toggleSection('details')}
        >
          <div className="right-panel-details">
            <span className="right-panel-detail-label">Folder</span>
            <button className="right-panel-detail-value" onClick={onMoveNote} disabled={!writable}>
              {folderPath}
            </button>
            <span className="right-panel-detail-label">Created</span>
            <span className="right-panel-detail-value">{createdText}</span>
            <span className="right-panel-detail-label">Edited</span>
            <span className="right-panel-detail-value">{lastEdit}</span>
            <span className="right-panel-detail-label">Device</span>
            <span className="right-panel-detail-value">
              <DeviceName rawId={lastDeviceId} devices={devices} />
            </span>
            <span className="right-panel-detail-label">Words</span>
            <span className="right-panel-detail-value">{wordCountValue}</span>
          </div>
        </Section>

        <Section
          title="Actions"
          icon={<MoreHorizontal size={14} />}
          collapsed={collapsed.has('actions')}
          onToggle={() => toggleSection('actions')}
        >
          <div className="right-panel-actions">
            <button className="right-panel-action" onClick={onPin} disabled={!writable}>
              <Pin size={14} /> {pinned ? 'Unpin' : 'Pin'}
            </button>
            <button className="right-panel-action" onClick={onDuplicate} disabled={!writable}>
              <Copy size={14} /> Duplicate
            </button>
            <button className="right-panel-action" onClick={onExport}>
              <FileText size={14} /> Export
            </button>
            <button className="right-panel-action right-panel-action-danger" onClick={onDelete} disabled={!writable}>
              <Trash2 size={14} /> Trash
            </button>
          </div>
        </Section>
      </aside>

      {selectedAttachment ? (
        <div
          className="preview-lightbox"
          onClick={() => setSelectedAttachment(null)}
          role="dialog"
          aria-label="Attachment preview"
        >
          <button
            className="preview-lightbox-close"
            onClick={() => setSelectedAttachment(null)}
            aria-label="Close attachment preview"
          >
            ✕
          </button>
          <div onClick={(e) => e.stopPropagation()}>
            <Preview
              attachment={{
                name: selectedAttachment.info.name,
                mime: selectedAttachment.info.mime,
                data: selectedAttachment.data,
                size: selectedAttachment.info.size
              }}
              defaultOpen
              onClose={() => setSelectedAttachment(null)}
            />
          </div>
        </div>
      ) : null}
    </>
  )
}

function Section({
  title,
  icon,
  count,
  collapsed,
  onToggle,
  children
}: {
  title: string
  icon: React.ReactNode
  count?: number
  collapsed: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  const id = `section-${title.toLowerCase().replace(/\s+/g, '-')}`
  return (
    <div className="right-panel-section" data-section={title.toLowerCase().replace(/\s+/g, '-')}>
      <button
        className="right-panel-section-title"
        onClick={onToggle}
        aria-expanded={!collapsed}
        aria-controls={id}
        id={`${id}-label`}
      >
        <span className="right-panel-section-label">
          {icon}
          {title}
        </span>
        <span className="right-panel-section-right">
          {count !== undefined ? <span className="right-panel-count">({count})</span> : null}
          <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
        </span>
      </button>
      {!collapsed ? (
        <div className="right-panel-section-body" id={id} role="region" aria-labelledby={`${id}-label`}>
          {children}
        </div>
      ) : null}
    </div>
  )
}

function AttachmentThumbnail({ att }: { att: AttachmentInfo }) {
  if (att.thumb && att.mime.startsWith('image/')) {
    return <img className="right-panel-thumb" src={`data:${att.mime};base64,${att.thumb}`} alt={att.name} />
  }
  if (att.mime.startsWith('image/')) {
    return <ImageIcon size={18} className="right-panel-thumb-placeholder" />
  }
  return <FileText size={18} className="right-panel-thumb-placeholder" />
}
