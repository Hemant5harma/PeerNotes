import { onEvent } from './api'
import { stripMarkdown } from './format'

const MAX_NOTES = 20
const MAX_PREVIEW_LENGTH = 2048

type NotePreview = { title: string; text: string }
const previews = new Map<string, NotePreview>()
let generation = 0

onEvent((name) => {
  if (name === 'account.erased' || name === 'spaces.changed') {
    // The collection event carries no space ID.
    generation++
    previews.clear()
  }
})

export function getNotePreview(spaceId: string, noteId: string): NotePreview | undefined {
  return previews.get(`${spaceId}:${noteId}`)
}

export function notePreviewWriter(spaceId: string, noteId: string) {
  const started = generation
  const key = `${spaceId}:${noteId}`
  return (name?: string, body?: string) => {
    if (started === generation) previews.delete(key)
    if (body === undefined || (body === '' && (!name || name === 'Untitled'))) return
    const title = (name || 'Untitled').slice(0, MAX_PREVIEW_LENGTH)
    const text = body
      .slice(0, MAX_PREVIEW_LENGTH)
      .split('\n', 12)
      .map((line) => stripMarkdown(line, title))
      .join('\n')
      .trim()
    const preview = { title, text }
    if (started === generation) {
      previews.set(key, preview)
      if (previews.size > MAX_NOTES) previews.delete(previews.keys().next().value!)
    }
    return preview
  }
}
