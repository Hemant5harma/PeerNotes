import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Share } from 'react-native'
import * as Sharing from 'expo-sharing'
import { File, Paths } from 'expo-file-system'
import * as b4a from 'b4a'

import { call, onEvent } from '../../api'
import { confirmDeleteNote } from '../../confirm'
import { userMessage } from '../../labels'
import { useNav } from '../../nav'
import {
  extractAttachmentRefs,
  extractHeadings,
  extractWikilinks,
  wordCount,
  type HeadingInfo
} from '@peernotes/shared/note-info'
import type { Folder, Note, NoteSummary, NoteVersion, Space } from '../../types'
import { isNoteInfoEvent } from './noteInfoEvents'

// C10: the panel is event-driven — a relevant backend event reloads it after
// a short trailing debounce, with a slow fallback poll for missed events.
const NOTE_INFO_DEBOUNCE_MS = 750
const NOTE_INFO_FALLBACK_MS = 10000

export type BacklinkInfo = {
  noteId: string
  name: string
  folderId: string
  excerpt: string
}

export type AttachmentInfo = {
  hash: string
  name: string
  mime: string
  size: number
  thumb: string | null
  w: number | null
  h: number | null
}

export type MemberPerson = {
  personId: string
  role: 'admin' | 'editor' | 'viewer'
  status: 'active' | 'removed'
  displayName: string
  isMe?: boolean
  /** Set by members.list on the space owner (the creator), exactly one person. */
  owner?: boolean
}

export function formatDateTime(ts: number): string {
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

function isSameYear(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear()
}

function folderPath(folders: Folder[], folderId: string | null): string {
  const byId = new Map(folders.map((f) => [f.folderId, f]))
  const parts: string[] = []
  let current = folderId ? byId.get(folderId) : undefined
  const seen = new Set<string>()
  while (current) {
    if (seen.has(current.folderId)) break
    seen.add(current.folderId)
    parts.unshift(current.name)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return parts.length > 0 ? parts.join(' / ') : 'Top level'
}

function extFor(mime: string): string {
  if (mime === 'image/png') return 'png'
  if (mime === 'image/webp') return 'webp'
  if (mime === 'image/gif') return 'gif'
  if (mime === 'text/markdown') return 'md'
  return 'jpg'
}

export interface UseNoteInfoOptions {
  spaceId: string
  noteId: string
  /**
   * How a linked note is opened: 'push' keeps the current screen underneath (the
   * sheet over the editor), 'replace' swaps the full-screen route. Default 'replace'.
   */
  openMode?: 'push' | 'replace'
}

export function useNoteInfo(options: UseNoteInfoOptions) {
  const { spaceId, noteId, openMode = 'replace' } = options
  const nav = useNav()

  const [note, setNote] = useState<Note | null>(null)
  const [space, setSpace] = useState<Space | null>(null)
  const [writable, setWritable] = useState(false)
  const [folders, setFolders] = useState<Folder[]>([])
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [backlinks, setBacklinks] = useState<BacklinkInfo[]>([])
  const [attachments, setAttachments] = useState<AttachmentInfo[]>([])
  const [history, setHistory] = useState<NoteVersion[]>([])
  const [members, setMembers] = useState<MemberPerson[]>([])
  const [moveFoldersOpen, setMoveFoldersOpen] = useState(false)

  // The last known note body (updated by loadNote). The reload paths below
  // read it through this ref so they stay identity-stable instead of
  // re-subscribing on every body change.
  const textRef = useRef('')

  const loadNote = useCallback(async () => {
    if (spaceId === '' || noteId === '') return
    try {
      const n = await call<Note>('notes.get', { spaceId, noteId })
      setNote(n)
      setText(n.body)
      textRef.current = n.body
      setError(null)
    } catch (e) {
      setError(userMessage(e))
    }
  }, [spaceId, noteId])

  const loadMetadata = useCallback(async () => {
    if (spaceId === '') return
    try {
      const [spaces, allFolders] = await Promise.all([
        call<Space[]>('spaces.list', {}),
        call<Folder[]>('folders.list', { spaceId })
      ])
      const current = spaces.find((s) => s.spaceId === spaceId) ?? null
      setSpace(current)
      setWritable(current?.writable ?? false)
      setFolders(allFolders.filter((f) => !f.deleted))
    } catch (e) {
      setError(userMessage(e))
    }
  }, [spaceId])

  const loadSideData = useCallback(async () => {
    if (spaceId === '' || noteId === '') return
    try {
      const [backlinksResult, attachmentsResult, historyResult, membersResult] = await Promise.allSettled([
        call<BacklinkInfo[]>('notes.backlinks', { spaceId, noteId }),
        call<AttachmentInfo[]>('attachments.list', { spaceId }),
        call<NoteVersion[]>('notes.history', { spaceId, noteId }),
        call<{ persons: MemberPerson[] }>('members.list', { spaceId })
      ])
      if (backlinksResult.status === 'fulfilled') {
        setBacklinks(
          backlinksResult.value.filter((b) => b.noteId !== noteId).sort((a, b) => a.name.localeCompare(b.name))
        )
      }
      if (attachmentsResult.status === 'fulfilled') {
        const map = new Map(attachmentsResult.value.map((a) => [a.hash, a]))
        const hashes = extractAttachmentRefs(textRef.current)
        setAttachments(
          hashes.map(
            (h) =>
              map.get(h) ?? {
                hash: h,
                name: 'Unknown',
                mime: '',
                size: 0,
                thumb: null,
                w: null,
                h: null
              }
          )
        )
      }
      if (historyResult.status === 'fulfilled') {
        setHistory([...historyResult.value].sort((a, b) => b.createdAt - a.createdAt))
      }
      if (membersResult.status === 'fulfilled') {
        setMembers(membersResult.value.persons.filter((p) => p.status !== 'removed'))
      }
    } catch {
      // The reload path surfaces errors; do not clear data here.
    }
  }, [spaceId, noteId])

  // C10: one reload refetches everything the panel shows.
  const reloadAll = useCallback(async () => {
    await Promise.all([loadNote(), loadMetadata()])
    await loadSideData()
  }, [loadNote, loadMetadata, loadSideData])

  // Latest reload for the event subscription and fallback poll below (they
  // must not re-subscribe on every body change).
  const reloadRef = useRef(reloadAll)
  reloadRef.current = reloadAll

  // Initial load when the note or space changes.
  useEffect(() => {
    void reloadAll()
  }, [reloadAll])

  // Event-driven refresh (bug audit C10): reload when the backend reports a
  // change that can affect the panel — a remote update of this note, any
  // change in this space (history, attachments, members), or a space-list
  // change (role change, rename) — debounced, plus a slow fallback poll in
  // case an event is missed. Replaces the old 500 ms note poll and 5 s
  // side-data poll. Subscriptions and timers are cleaned up on unmount.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const schedule = () => {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        void reloadRef.current()
      }, NOTE_INFO_DEBOUNCE_MS)
    }
    const off = onEvent((name, data) => {
      if (isNoteInfoEvent(name, data, spaceId, noteId)) schedule()
    })
    const fallback = setInterval(() => {
      void reloadRef.current()
    }, NOTE_INFO_FALLBACK_MS)
    return () => {
      off()
      if (timer !== null) clearTimeout(timer)
      clearInterval(fallback)
    }
  }, [spaceId, noteId])

  const headings = useMemo(() => extractHeadings(text), [text])
  const wikilinks = useMemo(() => extractWikilinks(text), [text])
  const wordCountValue = useMemo(() => wordCount(text), [text])

  const linkedNotes = useMemo(() => {
    const out: { noteId?: string; name: string; excerpt: string; direction: 'out' | 'in' }[] = []
    for (const name of wikilinks) out.push({ name, excerpt: '', direction: 'out' })
    for (const b of backlinks) out.push({ noteId: b.noteId, name: b.name, excerpt: b.excerpt, direction: 'in' })
    return out
  }, [wikilinks, backlinks])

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
  const lastDevice = useMemo(() => history[0]?.deviceName || note?.updatedBy || '—', [history, note])
  const showMembers = space?.kind !== 'personal' && members.length > 0

  const openWikilink = useCallback(
    async (target: string) => {
      const name = (target.split('#')[0] ?? '').trim()
      if (!name || spaceId === '') return
      try {
        const all = await call<NoteSummary[]>('notes.list', { spaceId })
        const match = all.find((n) => !n.deleted && (n.name || '').toLowerCase() === name.toLowerCase())
        if (match) {
          nav[openMode]('editor', { spaceId, noteId: match.noteId })
          return
        }
        let folderId = note?.folderId
        if (!folderId) {
          folderId = folders.find((f) => !f.deleted)?.folderId
        }
        if (!folderId) {
          const made = await call<{ folderId: string }>('folders.create', { spaceId, name: 'Notes' })
          folderId = made.folderId
        }
        const created = await call<{ noteId: string }>('notes.createText', { spaceId, folderId, name, text: '' })
        nav[openMode]('editor', { spaceId, noteId: created.noteId })
      } catch (e) {
        Alert.alert('Couldn\u2019t open link', userMessage(e))
      }
    },
    [nav, note, folders, spaceId, openMode]
  )

  const openAttachment = useCallback(
    (info: AttachmentInfo) => {
      if (info.mime.startsWith('image/')) {
        nav.push('imageViewer', { spaceId, hash: info.hash })
      } else {
        const fetchAndShare = async () => {
          try {
            const a = await call<{ name: string; mime: string; data: string }>(
              'attachment.get',
              { spaceId, hash: info.hash },
              { timeoutMs: 60000 }
            )
            const extension = extFor(a.mime)
            const file = new File(Paths.cache, `attach-${info.hash.slice(0, 8)}.${extension}`)
            await file.write(b4a.from(a.data, 'base64'))
            await Sharing.shareAsync(file.uri, { mimeType: a.mime, dialogTitle: a.name })
          } catch (e) {
            Alert.alert('Couldn\u2019t open file', userMessage(e))
          }
        }
        void fetchAndShare()
      }
    },
    [nav, spaceId]
  )

  const removeAttachment = useCallback(
    async (hash: string) => {
      if (!writable) return
      try {
        const latest = await call<Note>('notes.get', { spaceId, noteId })
        const re = new RegExp(String.raw`!\[[^\]]*\]\(attachment:${hash}\)`, 'g')
        if (!re.test(latest.body)) {
          Alert.alert('Nothing to remove', 'This attachment is no longer embedded in the note.')
          return
        }
        await call('notes.updateText', { spaceId, noteId, text: latest.body.replace(re, '') })
        await loadNote()
      } catch (e) {
        Alert.alert('Couldn\u2019t remove attachment', userMessage(e))
      }
    },
    [writable, spaceId, noteId, loadNote]
  )

  const startFolderPicker = useCallback(async () => {
    if (!writable || spaceId === '') return
    try {
      const list = await call<Folder[]>('folders.list', { spaceId })
      setFolders(list.filter((f) => !f.deleted))
      setMoveFoldersOpen(true)
    } catch (e) {
      Alert.alert('Couldn\u2019t load folders', userMessage(e))
    }
  }, [writable, spaceId])

  const moveNote = useCallback(
    async (folderId: string) => {
      if (!note) return
      try {
        await call('notes.move', { spaceId, noteId, folderId })
        const list = await call<Folder[]>('folders.list', { spaceId })
        setFolders(list.filter((f) => !f.deleted))
      } catch (e) {
        Alert.alert('Couldn\u2019t move note', userMessage(e))
      }
    },
    [note, spaceId, noteId]
  )

  const togglePin = useCallback(async () => {
    if (!note) return
    try {
      await call('notes.pin', { spaceId, noteId, pinned: !note.pinned })
      setNote({ ...note, pinned: !note.pinned })
    } catch (e) {
      Alert.alert('Couldn\u2019t update pin', userMessage(e))
    }
  }, [note, spaceId, noteId])

  const duplicateNote = useCallback(async () => {
    if (!note) return
    try {
      await call<{ noteId: string }>('notes.createText', {
        spaceId,
        folderId: note.folderId,
        name: `${note.name} copy`,
        text
      })
      Alert.alert('Duplicated', 'A copy was created in the same folder.')
    } catch (e) {
      Alert.alert('Couldn\u2019t duplicate note', userMessage(e))
    }
  }, [note, spaceId, text])

  const exportNote = useCallback(async () => {
    if (!note) return
    try {
      const file = new File(Paths.cache, `export-${note.noteId.slice(0, 8)}.md`)
      await file.write(`${note.name}\n\n${text}`)
      await Sharing.shareAsync(file.uri, { mimeType: 'text/markdown', dialogTitle: note.name })
    } catch (e) {
      Alert.alert('Couldn\u2019t export note', userMessage(e))
    }
  }, [note, text])

  const shareNote = useCallback(async () => {
    if (!note) return
    try {
      await Share.share({ title: note.name, message: `${note.name}\n\n${text}` })
    } catch (e) {
      Alert.alert('Couldn\u2019t share note', userMessage(e))
    }
  }, [note, text])

  const deleteNote = useCallback(
    (afterDelete?: () => void) => {
      if (!note) return
      // No Undo bar here, so always confirm whatever the setting says.
      confirmDeleteNote(
        note.name || 'Untitled',
        () => {
          void (async () => {
            try {
              await call('notes.delete', { spaceId, noteId })
            } catch (e) {
              Alert.alert('Couldn’t delete note', userMessage(e))
              return
            }
            afterDelete?.()
          })()
        },
        true
      )
    },
    [note, spaceId, noteId]
  )

  return {
    note,
    space,
    writable,
    folders,
    text,
    error,
    headings,
    linkedNotes,
    attachments,
    history,
    members,
    showMembers,
    moveFoldersOpen,
    setMoveFoldersOpen,
    wordCountValue,
    createdText,
    lastEdit,
    lastDevice,
    folderPath: useMemo(() => folderPath(folders, note?.folderId ?? null), [folders, note?.folderId]),
    openWikilink,
    openAttachment,
    removeAttachment,
    startFolderPicker,
    moveNote,
    togglePin,
    duplicateNote,
    exportNote,
    shareNote,
    deleteNote
  }
}
