import { call } from './api'
import type { Folder } from './types'

export type NewNoteKind = 'note' | 'checklist'

export async function createNewNote(spaceId: string, folderId: string | null, kind: NewNoteKind) {
  let targetFolder = folderId
  if (targetFolder === null) {
    const folders = await call<Folder[]>('folders.list', { spaceId })
    targetFolder = folders.find((folder) => !folder.deleted)?.folderId ?? null
    if (targetFolder === null) {
      const created = await call<{ folderId: string }>('folders.create', { spaceId, name: 'Notes' })
      targetFolder = created.folderId
    }
  }

  const checklist = kind === 'checklist'
  const { noteId } = await call<{ noteId: string }>('notes.createText', {
    spaceId,
    folderId: targetFolder,
    name: checklist ? 'Checklist' : 'Untitled',
    text: checklist ? '- [ ] ' : ''
  })
  return checklist ? { spaceId, noteId } : { spaceId, noteId, focus: 'body' as const }
}
