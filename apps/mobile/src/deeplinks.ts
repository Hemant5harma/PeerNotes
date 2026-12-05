// Incoming peernotes:// links: launcher shortcuts (peernotes://new, peernotes://today),
// code links (peernotes://link?c=...), and Android
// "Share -> PeerNotes" text (peernotes://share?text=..., produced by
// plugins/with-share-and-shortcuts.js). Links that arrive before the backend is
// ready are held and handled once the app has left the 'starting' / 'onboarding' routes.
// Parsing and share planning are pure and live in deeplinkParse.ts; a share link
// only creates a note after the user confirms (confirmShareText), as do new and
// today links (confirmLinkNote).
import { useEffect, useRef } from 'react'
import { Alert } from 'react-native'
import * as Linking from 'expo-linking'

import { call } from './api'
import { confirmLinkNote, confirmShareText } from './confirm'
import { resolveCurrentSpace } from './currentSpace'
import { linkNeedsConfirm, parseDeepLink, planShare } from './deeplinkParse'
import type { DeepLink } from './deeplinkParse'
import { userMessage } from './labels'
import { useNav, type Route } from './nav'
import { createNewNote } from './newNote'
import { loadSelectedSpace } from './selectedSpace'
import type { Folder, Space } from './types'

export { parseDeepLink, planShare, shareNoteName, sharePreview } from './deeplinkParse'
export type { DeepLink } from './deeplinkParse'

async function captureSpace(): Promise<Space> {
  const list = await call<Space[]>('spaces.list', {})
  const space = list.find((s) => s.kind === 'personal' && s.writable) ?? list.find((s) => s.writable) ?? null
  if (space === null) throw new Error('No space available')
  return space
}

async function inboxFolder(spaceId: string): Promise<string> {
  const folders = (await call<Folder[]>('folders.list', { spaceId })).filter((f) => !f.deleted)
  const top = folders.filter((f) => f.parentId === null)
  const inbox = top.find((f) => f.name.trim().toLowerCase() === 'inbox') ?? top[0] ?? folders[0]
  if (inbox !== undefined) return inbox.folderId
  const created = await call<{ folderId: string }>('folders.create', { spaceId, name: 'Inbox' })
  return created.folderId
}

function failureTitle(link: DeepLink): string {
  if (link.kind === 'today') return 'Couldn’t open today’s note'
  if (link.kind === 'share') return 'Couldn’t save shared text'
  if (link.kind === 'link') return 'Couldn’t open the space link'
  return 'Couldn’t create note'
}

async function handle(
  link: DeepLink,
  route: Route,
  push: ReturnType<typeof useNav>['push'],
  confirmed = false
): Promise<void> {
  if (link.kind === 'link') {
    await push('joinSpace', { code: link.code })
    return
  }
  if (!confirmed && linkNeedsConfirm(link)) {
    confirmLinkNote(link.kind, () => {
      void handle(link, route, push, true).catch((error) => Alert.alert(failureTitle(link), userMessage(error)))
    })
    return
  }
  if (link.kind === 'new') {
    const [spaces, selected] = await Promise.all([call<Space[]>('spaces.list', {}), loadSelectedSpace()])
    const inFolder = route.name === 'folderNotes'
    const space = inFolder
      ? spaces.find((item) => item.spaceId === route.params?.spaceId)
      : resolveCurrentSpace(spaces, selected)
    if (!space?.writable) {
      Alert.alert('Couldn’t create note', space ? 'This space is read-only.' : 'No space is available.')
      return
    }
    const folderId = inFolder ? (route.params?.folderId ?? null) : null
    const target = await createNewNote(space.spaceId, folderId, 'note')
    await push('editor', target)
    return
  }
  const space = await captureSpace()
  if (link.kind === 'today') {
    const r = await call<{ noteId: string }>('daily.open', { spaceId: space.spaceId })
    await push('editor', { spaceId: space.spaceId, noteId: r.noteId })
    return
  }
  if (link.kind === 'share') {
    // Ask first: the note is created (and only then syncs) if the user taps Save.
    const plan = planShare(link.text, link.truncated === true)
    const save = async () => {
      const folderId = await inboxFolder(space.spaceId)
      const created = await call<{ noteId: string }>('notes.createText', {
        spaceId: space.spaceId,
        folderId,
        name: plan.name,
        text: plan.text
      })
      await push('editor', { spaceId: space.spaceId, noteId: created.noteId })
    }
    confirmShareText(plan.preview, () => {
      void save().catch((error) => Alert.alert('Couldn’t save shared text', userMessage(error)))
    })
    return
  }
}

export function useDeepLinks(): void {
  const nav = useNav()
  const pending = useRef<DeepLink[]>([])
  const lastUrl = useRef<string | null>(null)
  const busy = useRef(false)
  const route = nav.current.name
  const ready = route !== 'starting' && route !== 'onboarding'
  const push = useRef(nav.push)
  push.current = nav.push

  const drain = useRef<() => void>(() => {})
  drain.current = () => {
    if (!ready || busy.current) return
    const link = pending.current.shift()
    if (link === undefined) return
    busy.current = true
    handle(link, nav.current, push.current)
      .catch((error) => {
        Alert.alert(failureTitle(link), userMessage(error))
      })
      .finally(() => {
        busy.current = false
        drain.current()
      })
  }

  useEffect(() => {
    const enqueue = (url: string | null) => {
      const link = parseDeepLink(url)
      if (link === null || url === lastUrl.current) return
      lastUrl.current = url
      pending.current.push(link)
      drain.current()
    }
    void Linking.getInitialURL()
      .then(enqueue)
      .catch(() => {})
    const sub = Linking.addEventListener('url', (e) => {
      // a repeated identical link (e.g. the same shortcut twice) is intentional while running
      lastUrl.current = null
      enqueue(e.url)
    })
    return () => {
      sub.remove()
    }
  }, [])

  useEffect(() => {
    drain.current()
  }, [ready])
}
