import { call } from './api'
import type { Folder } from './types'

export type NewNoteKind = 'note' | 'checklist'

// The in-app button and launcher can both request a note while the space is empty.
const pendingFolders = new Map<string, Promise<string>>()

function defaultNoteFolder(spaceId: string): Promise<string> {
  const pending = pendingFolders.get(spaceId)
  if (pending) return pending
  const request = call<Folder[]>('folders.list', { spaceId })
    .then(async (folders) => {
      const folder = folders.find((item) => !item.deleted)
      if (folder) return folder.folderId
      const created = await call<{ folderId: string }>('folders.create', { spaceId, name: 'Notes' })
      return created.folderId
    })
    .finally(() => pendingFolders.delete(spaceId))
  pendingFolders.set(spaceId, request)
  return request
}

export async function createNewNote(spaceId: string, folderId: string | null, kind: NewNoteKind) {
  const targetFolder = folderId ?? (await defaultNoteFolder(spaceId))
  const checklist = kind === 'checklist'
  const { noteId } = await call<{ noteId: string }>('notes.createText', {
    spaceId,
    folderId: targetFolder,
    name: checklist ? 'Checklist' : 'Untitled',
    text: checklist ? '- [ ] ' : ''
  })
  return { spaceId, noteId, focus: 'body' as const, ...(!checklist && { draft: true as const }) }
}
