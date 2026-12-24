import { Alert, I18nManager, Platform, Share, ToastAndroid } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { Directory, File, Paths } from 'expo-file-system'
import * as FileSystem from 'expo-file-system/legacy'
import * as Print from 'expo-print'
import * as Sharing from 'expo-sharing'
import { extractHeadings, splitWikilinkTarget } from '@peernotes/shared/note-info'
import { InkBook, isHandwritten, inkPrintHtml } from '@peernotes/shared/ink'

import { call } from './api'
import { requestNoteExport, type NoteExportFormat } from './components/NoteExporter'
import { sanitizeFileName } from './components/noteinfo/attachmentFileName'
import type { AttachmentInfo } from './components/noteinfo/useNoteInfo'
import { getSetting } from './settings'
import type { Folder, Note, NoteSummary } from './types'

export type ImageAttachment = { mime: string; data: string; name?: string }
export type ImageAction = 'Copy' | 'Share' | 'Save'

export function setNotePinned(spaceId: string, note: Pick<NoteSummary, 'noteId' | 'pinned'>) {
  return call('notes.pin', { spaceId, noteId: note.noteId, pinned: !note.pinned })
}

export async function shareNoteMessage(spaceId: string, noteId: string) {
  const { name, body } = await call<Note>('notes.get', { spaceId, noteId })
  if (isHandwritten(body)) return exportNoteFile(spaceId, noteId, 'pdf', 'share')
  await Share.share({ message: [name, body].join('\n\n'), title: name })
}

export async function listNoteTitles(spaceId: string) {
  const notes = await call<NoteSummary[]>('notes.list', { spaceId })
  const seen = new Set<string>()
  const titles: string[] = []
  for (const note of notes) {
    const name = (note.name || '').trim()
    if (note.deleted || name === '' || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    titles.push(name)
  }
  return titles.sort((a, b) => a.localeCompare(b))
}

export async function listNoteAttachments(spaceId: string) {
  const list = await call<(AttachmentInfo & { deleted?: boolean })[]>('attachments.list', { spaceId })
  return list.filter((file) => !file.deleted).map(({ hash, name, mime, size }) => ({ hash, name, mime, size }))
}

export async function loadNoteImage(spaceId: string, hash: string): Promise<string | null> {
  try {
    const { mime, data } = await call<ImageAttachment>('attachment.get', { spaceId, hash }, { timeoutMs: 60000 })
    return mime.startsWith('image/') ? 'data:' + mime + ';base64,' + data : null
  } catch {
    return null
  }
}

const exportMimeTypes = { pdf: 'application/pdf', md: 'text/markdown', txt: 'text/plain' }
let exporting = false

function confirmMissingImages(count: number) {
  const message =
    count === 1
      ? '1 image is not on this device yet and was left out.'
      : count + ' images are not on this device yet and were left out.'
  return new Promise<boolean>((resolve) => {
    Alert.alert(
      'Images left out',
      message,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Continue', onPress: () => resolve(true) }
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    )
  })
}

export async function exportNoteFile(
  spaceId: string,
  noteId: string,
  format: NoteExportFormat,
  action: 'share' | 'save'
) {
  if (exporting) throw new Error('Another note export is already in progress.')
  exporting = true
  try {
    if (Platform.OS === 'android') ToastAndroid.show('Preparing…', ToastAndroid.SHORT)

    const cache = new Directory(Paths.cache, 'note-exports')
    if (cache.exists) cache.delete()

    const [note, attachments, noteTitles] = await Promise.all([
      call<Note>('notes.get', { spaceId, noteId }),
      listNoteAttachments(spaceId),
      listNoteTitles(spaceId)
    ])
    const { name, body } = note
    const { content, missing } = isHandwritten(body)
      ? {
          content: format === 'pdf' ? inkPrintHtml(new InkBook(body).visible) : body,
          missing: 0
        }
      : await requestNoteExport({
          format,
          name,
          body,
          attachments,
          noteTitles,
          webImages: getSetting<boolean>('privacy.webImages', false) === true,
          loadAttachment: (hash) =>
            /^[a-f0-9]{64}$/i.test(hash) ? loadNoteImage(spaceId, hash) : Promise.resolve(null)
        })
    if (missing > 0 && !(await confirmMissingImages(missing))) return

    const stem =
      sanitizeFileName(
        sanitizeFileName(name)
          .replace(/\.(pdf|md|txt)$/i, '')
          .slice(0, 80)
      ) || 'Untitled'
    const filename = stem + '.' + format
    const mimeType = exportMimeTypes[format]
    const directory = new Directory(cache, String(Date.now()))
    directory.create({ intermediates: true })
    const file = new File(directory, filename)
    if (format === 'pdf') {
      const locale = I18nManager.getConstants().localeIdentifier ?? ''
      const letter = /[-_](US|CA|MX)(?=$|[-_])/.test(locale)
      // Expo Print on Android uses 72 points per inch and leaves margins to CSS @page.
      const { uri } = await Print.printToFileAsync({
        html: content,
        width: letter ? 612 : 595,
        height: letter ? 792 : 842
      })
      const printed = new File(uri)
      try {
        await printed.move(file)
      } finally {
        if (printed.uri === uri && printed.exists) printed.delete()
      }
    } else {
      file.create()
      await file.write(content)
    }

    if (action === 'save' && Platform.OS === 'android') {
      const storage = FileSystem.StorageAccessFramework
      const selected = await storage.requestDirectoryPermissionsAsync()
      if (!selected.granted) return
      // Android preserves the suffix with the default binary MIME, even without a Markdown MIME mapping.
      const saved = await storage.createFileAsync(
        selected.directoryUri,
        format === 'md' ? filename : stem,
        format === 'md' ? 'application/octet-stream' : mimeType
      )
      try {
        await FileSystem.writeAsStringAsync(saved, await file.base64(), { encoding: FileSystem.EncodingType.Base64 })
      } catch (error) {
        await storage.deleteAsync(saved, { idempotent: true }).catch(() => {})
        throw error
      }
      Alert.alert('Note saved')
    } else {
      if (!(await Sharing.isAvailableAsync())) throw new Error('File sharing is unavailable on this device.')
      await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: name || 'Untitled' })
    }
  } finally {
    exporting = false
  }
}

export function splitNoteLink(target: string) {
  const { page, heading } = splitWikilinkTarget(target)
  return { name: page.trim(), heading: heading.trim() }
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
