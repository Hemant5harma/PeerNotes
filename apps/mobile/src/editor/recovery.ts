import type { File } from 'expo-file-system'

interface EditorRecovery {
  title: string | null
  updates: string[]
}

type RecoveryFile = Pick<File, 'exists' | 'textSync' | 'create' | 'delete' | 'write'>
type Snapshot = EditorRecovery & { revision: number }

function sameRecovery(a: EditorRecovery, b: EditorRecovery): boolean {
  return (
    a.title === b.title &&
    a.updates.length === b.updates.length &&
    a.updates.every((update, i) => update === b.updates[i])
  )
}

export function createRecoveryCheckpoint(write: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let changed = false
  function flush() {
    clearTimeout(timer)
    timer = undefined
    if (changed && write()) changed = false
  }
  return {
    schedule() {
      changed = true
      // The WebView can already hold a keystroke for 50 ms.
      timer ??= setTimeout(flush, 200)
    },
    flush
  }
}

function readSnapshot(file: RecoveryFile): Snapshot | null {
  try {
    if (!file.exists) return null
    const data = JSON.parse(file.textSync()) as Snapshot
    return Number.isSafeInteger(data.revision) &&
      (data.title === null || typeof data.title === 'string') &&
      Array.isArray(data.updates) &&
      data.updates.every((update) => typeof update === 'string')
      ? data
      : null
  } catch {
    return null
  }
}

export function editorRecoveryKey(spaceId: string, noteId: string): string {
  return encodeURIComponent(JSON.stringify([spaceId, noteId]))
}

export function createEditorRecovery(files: [RecoveryFile, RecoveryFile]) {
  let current: 0 | 1 = 0
  let revision = 0
  let saved: EditorRecovery = { title: null, updates: [] }
  function clear() {
    const older = files[current === 0 ? 1 : 0]
    if (older.exists) older.delete()
    if (files[current].exists) files[current].delete()
    saved = { title: null, updates: [] }
  }
  return {
    read(): EditorRecovery {
      const [first, second] = files.map(readSnapshot)
      current = second && (!first || second.revision > first.revision) ? 1 : 0
      const snapshot = current === 1 ? second : first
      revision = snapshot?.revision ?? 0
      saved = { title: snapshot?.title ?? null, updates: snapshot?.updates ?? [] }
      return saved
    },
    write(recovery: EditorRecovery): void {
      if (sameRecovery(recovery, saved)) return
      const next = current === 0 ? 1 : 0
      const file = files[next]
      if (recovery.title === null && recovery.updates.length === 0) {
        clear()
        return
      }
      // Leave the last complete snapshot intact if the app stops during a write.
      if (!file.exists) file.create()
      file.write(JSON.stringify({ ...recovery, revision: revision + 1 }))
      current = next
      revision += 1
      saved = recovery
    },
    clear,
    clearIfCurrent(): void {
      if (saved.title === null && saved.updates.length === 0) return
      const latest = readSnapshot(files[current])
      const otherFile = files[current === 0 ? 1 : 0]
      const other = readSnapshot(otherFile)
      if (
        latest?.revision === revision &&
        sameRecovery(latest, saved) &&
        (other ? other.revision < revision : !otherFile.exists)
      ) {
        clear()
      }
    }
  }
}
