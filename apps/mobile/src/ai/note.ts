import { AiError, splitAiFrontMatter, type AiAction } from '@peernotes/shared/ai'
import type { EditorSnapshot } from './editorBridge'

export type NoteSnapshot = EditorSnapshot & { name: string; folderId: string; savedName: string }
export const staleNote = 'This note changed. Run it again.'

const noteActions: AiAction[] = ['tidy', 'summary', 'tasks', 'title', 'folder', 'grammar', 'translate']
const selectionActions: AiAction[] = ['grammar', 'shorten', 'expand', 'translate']

export function availableActions(snapshot: EditorSnapshot) {
  return snapshot.selection.to > snapshot.selection.from ? selectionActions : noteActions
}

export function assertCurrent(before: NoteSnapshot, now: NoteSnapshot | null) {
  if (
    !now ||
    before.text !== now.text ||
    before.name !== now.name ||
    before.savedName !== now.savedName ||
    before.folderId !== now.folderId
  ) {
    throw new AiError('CANCELLED', staleNote)
  }
}

export function textForAction(snapshot: EditorSnapshot, action: AiAction) {
  const { text, selection } = snapshot
  if (!selection.text) return text
  const { frontMatter } = splitAiFrontMatter(text)
  if (selection.from < frontMatter.length) throw new AiError('EMPTY', 'Select text below the note properties.')
  if (availableActions(snapshot).includes(action)) return selection.text
  throw new AiError('EMPTY', 'Choose an action for the selected text.')
}

export function noteEdit(snapshot: EditorSnapshot, action: AiAction, result: string, frontMatter: string) {
  const expected = snapshot.text
  const { selection } = snapshot
  const newline = expected.includes('\r\n') ? '\r\n' : '\n'
  const section = (heading: string) =>
    '## ' + heading + newline + newline + result.slice(frontMatter.length).replace(/\r?\n/g, newline)
  let insert = result
  if (action === 'summary') {
    const body = expected.slice(frontMatter.length)
    const prefix = frontMatter && !frontMatter.endsWith('\n') ? frontMatter + newline : frontMatter
    insert =
      prefix + section('Summary') + (body ? (body.startsWith(newline) ? newline : newline + newline) + body : newline)
  } else if (action === 'tasks') {
    const separator = expected.endsWith(newline + newline)
      ? ''
      : expected.endsWith(newline)
        ? newline
        : newline + newline
    insert = expected + separator + section('Tasks') + newline
  } else if (selection.text) {
    insert = expected.slice(0, selection.from) + result + expected.slice(selection.to)
  }
  return { from: 0, to: expected.length, expected, insert, expectedLength: expected.length }
}
