import * as LegacyFileSystem from 'expo-file-system/legacy'

import { call } from './api'
import type { Folder } from './types'

export type NewNoteKind = 'note' | 'ink' | 'checklist'

const DESTINATION_LIMIT = 50
const destinations = new Map<string, string>()
let loadDestinations: Promise<void> | undefined
let writeDestinations = Promise.resolve()

function destinationFile(): string | null {
  const base = LegacyFileSystem.documentDirectory
  return base ? base + 'note-destinations.json' : null
}

function readDestinations(): Promise<void> {
  return (loadDestinations ??= (async () => {
    const uri = destinationFile()
    if (!uri) return
    try {
      const saved: unknown = JSON.parse(await LegacyFileSystem.readAsStringAsync(uri))
      if (!Array.isArray(saved)) return
      for (const entry of saved.slice(-DESTINATION_LIMIT)) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') {
          destinations.set(entry[0], entry[1])
        }
      }
    } catch {
      // A missing or unreadable preference falls back to the live folders.
    }
  })())
}

export async function rememberNoteDestination(spaceId: string, folderId: string): Promise<void> {
  await readDestinations()
  destinations.delete(spaceId)
  destinations.set(spaceId, folderId)
  if (destinations.size > DESTINATION_LIMIT) destinations.delete(destinations.keys().next().value!)
  const uri = destinationFile()
  if (!uri) return
  const snapshot = JSON.stringify([...destinations])
  writeDestinations = writeDestinations.then(() => LegacyFileSystem.writeAsStringAsync(uri, snapshot)).catch(() => {})
}

// The in-app button and launcher can both request a note while the space is empty.
const pendingFolders = new Map<string, Promise<string>>()

function defaultNoteFolder(spaceId: string): Promise<string> {
  const pending = pendingFolders.get(spaceId)
  if (pending) return pending
  const request = call<Folder[]>('folders.list', { spaceId })
    .then(async (folders) => {
      await readDestinations()
      const live = folders.filter((item) => !item.deleted)
      const folder =
        live.find((item) => item.folderId === destinations.get(spaceId)) ??
        live.find((item) => item.name === 'Notes') ??
        live[0]
      if (folder) return folder.folderId
      const created = await call<{ folderId: string }>('folders.create', { spaceId, name: 'Notes' })
      return created.folderId
    })
    .finally(() => pendingFolders.delete(spaceId))
  pendingFolders.set(spaceId, request)
  return request
}

export async function createNewNote(
  spaceId: string,
  folderId: string | null,
  kind: NewNoteKind,
  { rememberDestination = true } = {}
) {
  const targetFolder = folderId ?? (await defaultNoteFolder(spaceId))
  if (kind === 'ink') {
    const { noteId } = await call<{ noteId: string }>('notes.inkCreate', {
      spaceId,
      folderId: targetFolder,
      name: 'Untitled'
    })
    if (rememberDestination) await rememberNoteDestination(spaceId, targetFolder)
    return { spaceId, noteId, ink: true as const, draft: undefined, focus: undefined }
  }
  const checklist = kind === 'checklist'
  const { noteId } = await call<{ noteId: string }>('notes.createText', {
    spaceId,
    folderId: targetFolder,
    name: checklist ? 'Checklist' : 'Untitled',
    text: checklist ? '- [ ] ' : ''
  })
  if (rememberDestination) await rememberNoteDestination(spaceId, targetFolder)
  return { spaceId, noteId, focus: 'body' as const, ...(!checklist && { draft: true as const }) }
}
