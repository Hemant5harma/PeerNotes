// Desktop view of the shortcut registry. The defaults come from the command
// registry (packages/shared/src/commands.ts) through the shared shortcuts
// module, so there is no second list to drift out of date.

export {
  defaultShortcuts,
  detectConflicts,
  assignShortcut,
  normalizeKey,
  type Shortcut,
  type ShortcutsMap
} from '@peernotes/shared/shortcuts'

const MODS = ['Ctrl', 'Cmd', 'Shift', 'Alt']

// Convert a KeyboardEvent into a normalized chord string, or null if the
// pressed key alone isn't a usable shortcut (used by the shortcut editor).
export function chordFromEvent(e: {
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  key?: string
}): string | null {
  const key = (e.key || '').trim()
  if (key === '') return null
  if (MODS.includes(key)) return null // only a modifier was pressed
  const parts: string[] = []
  if (e.ctrlKey) parts.push('Ctrl')
  if (e.metaKey) parts.push('Cmd')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey && key.length > 1) parts.push('Shift')
  parts.push(key.length === 1 ? key.toUpperCase() : key)
  return parts.join('+')
}
