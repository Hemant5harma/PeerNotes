// Memory for screens that unmount and remount: App.tsx renders only the top
// route of the nav stack, so a screen unmounts when another is pushed and
// mounts again on the way back — local useState is lost on the return. This
// module keeps the small bits worth restoring (the last search query, Today's
// selected date, editor mode and position, and applied scrollTo jumps) in module-level
// state that lives for the app run only; nothing is persisted to disk.
import type { EditorPosition } from '@peernotes/editor/position'
import type { Folder, NoteSummary, Space } from './types'

// Last query typed on the Search screen ('' = fresh search).
let lastSearchQuery = ''
let todayDates = new WeakMap<object, number>()

export function getTodayDate(route: object): Date {
  const date = todayDates.get(route)
  return date === undefined ? new Date() : new Date(date)
}

export function setTodayDate(route: object, date: Date): void {
  todayDates.set(route, date.getTime())
}

// Bounded LRU-style maps: re-setting a key moves it to the newest end, and
// once the cap is exceeded the oldest insertion is dropped.
function remember<V>(map: Map<string, V>, key: string, value: V, cap: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > cap) {
    const oldest: string | undefined = map.keys().next().value
    if (oldest === undefined) return
    map.delete(oldest)
  }
}

const EDITOR_NOTE_CAP = 200
const editorModes = new Map<string, string>()
const editorCodeWrap = new Map<string, Set<number>>()

export function getLastSearchQuery(): string {
  return lastSearchQuery
}

export function setLastSearchQuery(query: string): void {
  lastSearchQuery = query
}

// The editor's view, remembered per note. M is the caller's
// mode union; only values of that union are ever stored.
export function getEditorMode<M extends string>(spaceId: string, noteId: string): M | undefined {
  return editorModes.get(`${spaceId}:${noteId}`) as M | undefined
}

export function setEditorMode(spaceId: string, noteId: string, mode: string): void {
  remember(editorModes, `${spaceId}:${noteId}`, mode, EDITOR_NOTE_CAP)
}

export function getWrappedCodeLines(spaceId: string, noteId: string): number[] {
  return Array.from(editorCodeWrap.get(`${spaceId}:${noteId}`) ?? [])
}

export function setCodeWrap(spaceId: string, noteId: string, line: number, wrapped: boolean): void {
  const key = `${spaceId}:${noteId}`
  const lines = editorCodeWrap.get(key) ?? new Set<number>()
  if (wrapped) lines.add(line)
  else lines.delete(line)
  if (lines.size) remember(editorCodeWrap, key, lines, EDITOR_NOTE_CAP)
  else editorCodeWrap.delete(key)
}

// A scrollTo from the editor's route params must fire only the first time
// that (spaceId, noteId, scrollTo) is shown in this app run — a remount after
// the image viewer or History must not yank the user back to that line.
const scrollApplied = new Set<string>()
let resumeScrolls = new WeakMap<object, Set<string>>()
let routePositions = new WeakMap<object, EditorPosition>()
const notePositions = new Map<string, EditorPosition>()

export function getEditorPosition(spaceId: string, noteId: string, route?: object): EditorPosition | undefined {
  return route ? routePositions.get(route) : notePositions.get(`${spaceId}:${noteId}`)
}

export function setEditorPosition(route: object, spaceId: string, noteId: string, position: EditorPosition): void {
  routePositions.set(route, position)
  remember(notePositions, `${spaceId}:${noteId}`, position, EDITOR_NOTE_CAP)
}

// Returns true when the key was not applied before (and records it).
export function markScrollApplied(key: string, resumeRoute?: object): boolean {
  // The same kept place can be opened again on a new route. Only a return to
  // that route (e.g. after History) should suppress its jump.
  let applied = scrollApplied
  if (resumeRoute) {
    applied = resumeScrolls.get(resumeRoute) ?? new Set()
    resumeScrolls.set(resumeRoute, applied)
  }
  if (applied.has(key)) return false
  applied.add(key)
  return true
}

export function resetScrollApplied(spaceId: string, noteId: string, line: number): void {
  scrollApplied.delete(`${spaceId}:${noteId}:${line}`)
}

type ListRows = { notes: NoteSummary[]; folders: Folder[] }
type ListKey = string | null | undefined
type ListMemory = { rows?: ListRows; offset: number }
type SpaceMemory = { lists: Map<ListKey, ListMemory>; writers?: Map<string, string> }

const LIST_SPACE_CAP = 5
const FOLDER_LIST_CAP = 12
const listMemory = new Map<string, SpaceMemory>()
let listSpaces: Space[] | null = null
let catalogueRequest = 0
let catalogueApplied = 0
let listSession = 0

export function getListSpaces(): Space[] | null {
  return listSpaces
}

export async function refreshListSpaces(load: () => Promise<Space[]>): Promise<Space[]> {
  const session = listSession
  const request = ++catalogueRequest
  const spaces = (await load()).filter(
    (space: Space & { access?: string }) => space.access !== 'none' && String(space.role) !== 'none'
  )
  if (session !== listSession) return []
  if (request > catalogueApplied) {
    catalogueApplied = request
    listSpaces = spaces
    const available = new Set(spaces.map((space) => space.spaceId))
    for (const id of listMemory.keys()) {
      if (!available.has(id)) listMemory.delete(id)
    }
  }
  return listSpaces ?? []
}

function rememberSpace(spaceId: string): SpaceMemory | undefined {
  if (!listSpaces?.some((space) => space.spaceId === spaceId)) return
  const memory = listMemory.get(spaceId) ?? { lists: new Map() }
  remember(listMemory, spaceId, memory, LIST_SPACE_CAP)
  return memory
}

export function getNoteList(spaceId: string, folderId?: string | null): ListRows | undefined {
  return listMemory.get(spaceId)?.lists.get(folderId)?.rows
}

export function rememberNoteList(spaceId: string, folderId: ListKey, rows: ListRows): void {
  const space = rememberSpace(spaceId)
  if (!space) return
  const lists = space.lists
  const memory = lists.get(folderId) ?? { offset: 0 }
  memory.rows = rows
  lists.delete(folderId)
  lists.set(folderId, memory)
  if (lists.size > FOLDER_LIST_CAP + 1) {
    for (const key of lists.keys()) {
      if (key === undefined) continue
      lists.delete(key)
      break
    }
  }
}

export function forgetNoteList(spaceId: string, folderId: ListKey): void {
  listMemory.get(spaceId)?.lists.delete(folderId)
}

export function forgetDeletedNotes(spaceId: string, noteIds: ReadonlySet<string>): void {
  for (const memory of listMemory.get(spaceId)?.lists.values() ?? []) {
    if (memory.rows) {
      memory.rows = { ...memory.rows, notes: memory.rows.notes.filter((note) => !noteIds.has(note.noteId)) }
    }
  }
}

export function getWriterNames(spaceId: string): Map<string, string> | undefined {
  return listMemory.get(spaceId)?.writers
}

export function rememberWriterRoster(
  spaceId: string,
  roster: {
    persons: { personId: string; displayName: string }[]
    devices: { writer: string; person: string; label: string; thisDevice: boolean }[]
  }
): void {
  const memory = rememberSpace(spaceId)
  if (!memory) return
  const people = new Map(roster.persons.map(({ personId, displayName }) => [personId, displayName]))
  const names = new Map<string, string>()
  for (const device of roster.devices) {
    const name = device.thisDevice ? 'You' : people.get(device.person)?.trim() || device.label?.trim()
    if (name) names.set(device.writer, name)
  }
  memory.writers = names
}

export function getListScroll(spaceId: string, folderId: ListKey): number {
  return listMemory.get(spaceId)?.lists.get(folderId)?.offset ?? 0
}

export function rememberListScroll(spaceId: string, folderId: ListKey, offset: number): void {
  const memory = listMemory.get(spaceId)?.lists.get(folderId)
  if (memory) memory.offset = Math.max(0, offset)
}

export function clearScreenMemory(): void {
  listSession++
  listSpaces = null
  listMemory.clear()
  lastSearchQuery = ''
  todayDates = new WeakMap()
  editorModes.clear()
  editorCodeWrap.clear()
  scrollApplied.clear()
  resumeScrolls = new WeakMap()
  routePositions = new WeakMap()
  notePositions.clear()
}

export const __resetScreenMemory = clearScreenMemory
