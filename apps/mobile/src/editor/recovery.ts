import type { File } from 'expo-file-system'

interface EditorRecovery {
  title: string | null
  updates: string[]
}

type RecoveryFile = Pick<File, 'exists' | 'textSync' | 'create' | 'delete' | 'write'>
type Snapshot = EditorRecovery & { revision: number }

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
  return {
    read(): EditorRecovery {
      const [first, second] = files.map(readSnapshot)
      current = second && (!first || second.revision > first.revision) ? 1 : 0
      const snapshot = current === 1 ? second : first
      revision = snapshot?.revision ?? 0
      return { title: snapshot?.title ?? null, updates: snapshot?.updates ?? [] }
    },
    write(recovery: EditorRecovery): void {
      const next = current === 0 ? 1 : 0
      const file = files[next]
      if (recovery.title === null && recovery.updates.length === 0) {
        if (file.exists) file.delete()
        if (files[current].exists) files[current].delete()
        return
      }
      // Leave the last complete snapshot intact if the app stops during a write.
      if (!file.exists) file.create()
      file.write(JSON.stringify({ ...recovery, revision: revision + 1 }))
      current = next
      revision += 1
    }
  }
}
