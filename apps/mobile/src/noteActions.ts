import { Platform, Share } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { File, Paths } from 'expo-file-system'
import * as FileSystem from 'expo-file-system/legacy'
import * as Sharing from 'expo-sharing'
import { extractHeadings } from '@peernotes/shared/note-info'

import { call } from './api'
import type { Folder, Note, NoteSummary } from './types'

export type ImageAttachment = { mime: string; data: string; name?: string }
export type ImageAction = 'Copy' | 'Share' | 'Save'

export function setNotePinned(spaceId: string, note: Pick<NoteSummary, 'noteId' | 'pinned'>) {
  return call('notes.pin', { spaceId, noteId: note.noteId, pinned: !note.pinned })
}

export async function shareNoteCopy(spaceId: string, noteId: string, exportMarkdown: boolean) {
  const { name, body } = await call<Note>('notes.get', { spaceId, noteId })
  const content = [name, body].join('\n\n')
  if (!exportMarkdown) {
    await Share.share({ message: content, title: name })
    return
  }
  const file = new File(Paths.cache, 'export-' + noteId.slice(0, 8) + '.md')
  if (!file.exists) file.create()
  file.write(content)
  await Sharing.shareAsync(file.uri, { mimeType: 'text/markdown', dialogTitle: name })
}

export function splitNoteLink(target: string) {
  const link = target.split('|', 1)[0]
  const hash = link.indexOf('#')
  return hash < 0
    ? { name: link.trim(), heading: '' }
    : { name: link.slice(0, hash).trim(), heading: link.slice(hash + 1).trim() }
}

const headingSlug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '')
    .replace(/\s+/g, '-')

export async function resolveNoteLink(
  spaceId: string,
  source: Pick<NoteSummary, 'noteId' | 'folderId'>,
  target: string,
  linkedNoteId?: string,
  confirmCreate?: (name: string) => Promise<boolean>
) {
  const { name, heading } = splitNoteLink(target)
  if (!name && !heading && !linkedNoteId) return null
  let noteId = linkedNoteId
  if (!noteId && !name) noteId = source.noteId
  if (!noteId) {
    const findNoteId = (notes: NoteSummary[]) =>
      notes.find((note) => !note.deleted && note.name?.toLowerCase() === name.toLowerCase())?.noteId
    noteId = findNoteId(await call<NoteSummary[]>('notes.list', { spaceId }))
    if (!noteId && confirmCreate) {
      if (!(await confirmCreate(name))) return null
      // The destination may have arrived from another device while the alert was open.
      noteId = findNoteId(await call<NoteSummary[]>('notes.list', { spaceId }))
    }
  }
  if (noteId) {
    if (heading) {
      const { body } = await call<Note>('notes.get', { spaceId, noteId })
      const headings = extractHeadings(body)
      const match =
        headings.find((item) => item.text.toLowerCase() === heading.toLowerCase()) ??
        headings.find((item) => headingSlug(item.text) === headingSlug(heading))
      if (match) return { spaceId, noteId, scrollTo: match.line, fromWikilink: true }
    }
    return { spaceId, noteId }
  }

  let folderId = source.folderId
  if (!folderId) {
    const folders = await call<Folder[]>('folders.list', { spaceId })
    folderId = folders.find((folder) => !folder.deleted)?.folderId ?? ''
  }
  if (!folderId) folderId = (await call<{ folderId: string }>('folders.create', { spaceId, name: 'Notes' })).folderId
  const created = await call<{ noteId: string }>('notes.createText', { spaceId, folderId, name, text: '' })
  return { spaceId, noteId: created.noteId }
}

export async function performImageAction(action: ImageAction, image: ImageAttachment, hash: string) {
  if (action === 'Copy') {
    await Clipboard.setImageAsync(image.data)
    return
  }

  const encoding = FileSystem.EncodingType.Base64
  if (action === 'Save' && Platform.OS === 'android') {
    const storage = FileSystem.StorageAccessFramework
    const directory = await storage.requestDirectoryPermissionsAsync()
    if (!directory.granted) return
    const filename = image.name?.split(/[\\/]/).at(-1) || 'image-' + hash.slice(0, 8)
    const uri = await storage.createFileAsync(directory.directoryUri, filename, image.mime)
    await FileSystem.writeAsStringAsync(uri, image.data, { encoding })
    return true
  }

  if (!(await Sharing.isAvailableAsync()) || !FileSystem.cacheDirectory) {
    throw new Error('File sharing is unavailable on this device.')
  }
  const subtype = image.mime.split('/')[1]?.split('+', 1)[0]
  const extension = image.mime === 'image/jpeg' ? 'jpg' : subtype?.replace(/[^a-z0-9]/gi, '') || 'img'
  const uri = FileSystem.cacheDirectory + 'image-' + hash.replace(/[^a-z0-9]/gi, '').slice(0, 32) + '.' + extension
  await FileSystem.writeAsStringAsync(uri, image.data, { encoding })
  await Sharing.shareAsync(uri, { mimeType: image.mime, dialogTitle: action === 'Save' ? 'Save image' : 'Share image' })
}
