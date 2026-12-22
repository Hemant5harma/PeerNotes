import { createEditorRecovery, editorRecoveryKey } from '../editor/recovery'
import { parseDrawing, type Drawing } from './model'

import { readTarget, type DrawingTarget } from './attachment'

export function drawingRecoveryKey(spaceId: string, noteId: string) {
  return 'drawing-recovery-' + editorRecoveryKey(spaceId, noteId)
}

export function createDrawingRecovery(...files: Parameters<typeof createEditorRecovery>[0]) {
  const journal = createEditorRecovery(files)
  return {
    read() {
      const { title, updates } = journal.read()
      if (updates.length !== 1) return null
      const drawing = parseDrawing(updates[0]!)
      if (!drawing) return null
      let target: DrawingTarget | undefined
      try {
        target = title === null ? undefined : readTarget(JSON.parse(title))
      } catch {
        // Keep the drawing if its original link can no longer be identified.
      }
      return { drawing, target }
    },
    write(drawing: Drawing, target?: DrawingTarget) {
      journal.write({ title: target ? JSON.stringify(target) : null, updates: [JSON.stringify(drawing)] })
    },
    discard: journal.clear,
    clearAfterSave() {
      journal.clearIfCurrent()
    }
  }
}
