import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert } from 'react-native'
import * as Sharing from 'expo-sharing'
import { Directory, File, Paths } from 'expo-file-system'
import * as b4a from 'b4a'

import { call, onEvent } from '../../api'
import { canWrite } from '../../canWrite'
import { formatRelativeTime } from '../../format'
import { userMessage } from '../../labels'
import { useNav } from '../../nav'
import { resolveNoteLink, splitNoteLink } from '../../noteActions'
import { extractAttachmentRefs, extractHeadings, wordCount } from '@peernotes/shared/note-info'
import type { Folder, Note, NoteVersion, Space } from '../../types'
import { attachmentFileName } from './attachmentFileName'
import { isNoteInfoEvent } from './noteInfoEvents'

// A relevant backend event reloads the panel after a short trailing debounce.
const NOTE_INFO_DEBOUNCE_MS = 750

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
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const date =
    d.toDateString() === today.toDateString()
      ? 'Today'
      : d.toDateString() === yesterday.toDateString()
        ? 'Yesterday'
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
  return parts.length > 0 ? parts.join(' › ') : 'Top level'
}

type LinkedNote = { noteId?: string; name: string; target: string; excerpt: string; direction: 'out' | 'in' }

function outgoingLinks(text: string): LinkedNote[] {
  const links = new Map<string, LinkedNote>()
  let fence = ''
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s{0,3}(\x60{3,}|~{3,})/.exec(line)?.[1][0]
    if (marker) {
      if (!fence) fence = marker
      else if (fence === marker) fence = ''
      continue
    }
    if (fence || !line.includes('[[')) continue
    const excerpt = line
      .replace(/!?\[\[([^\[\]]+)\]\]/g, (_, link: string) => {
        const [target, alias] = link.split('|', 2)
        return (alias || target).trim()
      })
      .trim()
    for (const match of line.matchAll(/!?\[\[([^\[\]]+)\]\]/g)) {
      const target = match[1].split('|', 1)[0].trim()
      const { name, heading } = splitNoteLink(target)
      if ((!name && !heading) || links.has(target)) continue
      links.set(target, { name: target, target, excerpt: excerpt === target ? '' : excerpt, direction: 'out' })
    }
  }
  return [...links.values()]
}

export interface UseNoteInfoOptions {
  spaceId: string
  noteId: string
}

export function useNoteInfo({ spaceId, noteId }: UseNoteInfoOptions) {
  const nav = useNav()

  const [note, setNote] = useState<Note | null>(null)
  const [space, setSpace] = useState<Space | null>(null)
  const [writable, setWritable] = useState(false)
  const [folders, setFolders] = useState<Folder[]>([])
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [backlinks, setBacklinks] = useState<BacklinkInfo[]>([])
  const [loadedAttachments, setAttachments] = useState<AttachmentInfo[]>([])
  const [history, setHistory] = useState<NoteVersion[]>([])
  const [members, setMembers] = useState<MemberPerson[]>([])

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
      setWritable(canWrite(current))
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

  // Initial load when the note or space changes.
  useEffect(() => {
    void reloadAll()
  }, [reloadAll])

  // Event-driven refresh (bug audit C10): reload when the backend reports a
  // change that can affect the panel — a remote update of this note, any
  // change in this space (history, attachments, members), or a space-list
  // change (role change, rename). Clean up the pending refresh on unmount.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const schedule = () => {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        void reloadAll()
      }, NOTE_INFO_DEBOUNCE_MS)
    }
    const off = onEvent((name, data) => {
      if (isNoteInfoEvent(name, data, spaceId, noteId)) schedule()
    })
    return () => {
      off()
      if (timer !== null) clearTimeout(timer)
    }
  }, [spaceId, noteId, reloadAll])

  const headings = useMemo(() => extractHeadings(text), [text])
  const outgoing = useMemo(() => outgoingLinks(text), [text])
  const wordCountValue = useMemo(() => wordCount(text), [text])

  const attachments = useMemo(() => {
    const hashes = new Set(extractAttachmentRefs(text))
    return loadedAttachments.filter((item) => hashes.has(item.hash))
  }, [loadedAttachments, text])

  const linkedNotes = useMemo(() => {
    const incoming = backlinks.map(({ noteId, name, excerpt }) => ({
      noteId,
      name,
      target: name,
      excerpt,
      direction: 'in' as const
    }))
    return [...outgoing, ...incoming]
  }, [outgoing, backlinks])

  const createdAt = useMemo(() => {
    if (history.length > 0) return history[history.length - 1].createdAt
    return note?.updatedAt ?? 0
  }, [history, note])
  const lastEdit = useMemo(() => {
    if (history.length > 0) return formatRelativeTime(history[0].createdAt)
    if (note?.updatedAt) return formatRelativeTime(note.updatedAt)
    return '—'
  }, [history, note])
  const createdText = useMemo(() => (createdAt ? formatDateTime(createdAt) : '—'), [createdAt])
  const lastDevice = useMemo(() => history[0]?.deviceName || note?.updatedBy || '—', [history, note])
  const showMembers = space?.kind !== 'personal' && members.length > 0

  const openWikilink = useCallback(
    async ({ target, noteId: linkedNoteId }: LinkedNote) => {
      if (!spaceId || !note) return false
      try {
        const destination = await resolveNoteLink(spaceId, note, target, linkedNoteId)
        if (!destination) return false
        await nav.push('editor', destination)
        return true
      } catch (e) {
        Alert.alert('Couldn’t open link', userMessage(e))
        return false
      }
    },
    [nav, note, spaceId]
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
            const cache = new Directory(Paths.cache, `attach-${info.hash}`)
            cache.create({ idempotent: true })
            const file = new File(cache, attachmentFileName(a.name, a.mime, info.hash))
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
      if (!writable || !/^[a-f0-9]{64}$/.test(hash)) return
      try {
        const latest = await call<Note>('notes.get', { spaceId, noteId })
        const destination = '(?:attachment:' + hash + '|<attachment:' + hash + '>)'
        const reference = new RegExp(
          String.raw`!?\[(?:\\.|[^\]\\\r\n])*\]\(\s*` +
            destination +
            String.raw`(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)`,
          'g'
        )
        const body = latest.body.replace(reference, '')
        if (body === latest.body) {
          Alert.alert('Nothing to remove', 'This attachment is no longer linked in the note.')
          return
        }
        await call('notes.updateText', { spaceId, noteId, text: body, expectedText: latest.body })
        await loadNote()
      } catch (e) {
        if ((e as { code?: string } | null)?.code === 'CONFLICT') await loadNote()
        Alert.alert('Couldn\u2019t remove attachment', userMessage(e))
      }
    },
    [writable, spaceId, noteId, loadNote]
  )

  return {
    space,
    writable,
    error,
    headings,
    linkedNotes,
    attachments,
    history,
    members,
    showMembers,
    wordCountValue,
    createdText,
    lastEdit,
    lastDevice,
    folderPath: useMemo(() => folderPath(folders, note?.folderId ?? null), [folders, note?.folderId]),
    openWikilink,
    openAttachment,
    removeAttachment
  }
}
