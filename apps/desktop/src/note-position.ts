import { parseEditorPosition, type EditorPosition } from '@peernotes/editor/position.ts'

const positions = new Map<string, EditorPosition>()

export function loadNotePosition(spaceId: string, noteId: string): EditorPosition | undefined {
  const key = `peernotes.notePosition.${spaceId}:${noteId}`
  const position = positions.get(key)
  if (position) return position
  try {
    return parseEditorPosition(localStorage.getItem(key) ?? '')
  } catch {
    // Storage can be unavailable in the renderer.
  }
}

export function saveNotePosition(spaceId: string, noteId: string, position: EditorPosition): void {
  const key = `peernotes.notePosition.${spaceId}:${noteId}`
  positions.set(key, position)
  try {
    localStorage.setItem(key, JSON.stringify(position))
  } catch {
    // Keep the position in memory for this session.
  }
}
