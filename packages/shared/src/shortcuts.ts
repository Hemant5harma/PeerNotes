import { COMMANDS } from './commands'

// Keyboard-shortcut registry. Pure logic (no DOM). Defaults come
// from the command registry; all are rebindable via G2.

export interface Shortcut {
  action: string
  key: string
  description: string
  category: string
}

export type ShortcutsMap = Record<string, Shortcut>

// Canonicalize a key string ("ctrl+n", "Ctrl+N", "CTRL N") -> "Ctrl+N" so the
// same chord typed differently is still recognized and conflict-checked.
export function normalizeKey(key: string): string {
  const parts = String(key)
    .trim()
    .split(/[\s+]+/)
  const norm = parts.map((p) => {
    const lower = p.toLowerCase()
    if (lower === 'ctrl' || lower === 'control') return 'Ctrl'
    if (lower === 'cmd' || lower === 'meta' || lower === 'command') return 'Cmd'
    if (lower === 'shift') return 'Shift'
    if (lower === 'alt' || lower === 'option') return 'Alt'
    if (lower === 'delete' || lower === 'del') return 'Del'
    if (lower === 'esc' || lower === 'escape') return 'Esc'
    if (lower === 'arrowup') return 'ArrowUp'
    if (lower === 'arrowdown') return 'ArrowDown'
    if (lower === 'arrowleft') return 'ArrowLeft'
    if (lower === 'arrowright') return 'ArrowRight'
    if (lower.length === 1) return lower.toUpperCase()
    return p
  })
  // order modifiers first, then the main key, joined by '+'
  const mods = norm.filter((p) => p === 'Ctrl' || p === 'Cmd' || p === 'Shift' || p === 'Alt')
  const main = norm.filter((p) => !['Ctrl', 'Cmd', 'Shift', 'Alt'].includes(p))
  return [...mods, ...main].join('+')
}

// Default bindings are derived from the command registry (commands.ts): a
// shortcut exists only for a command that is available on at least one
// platform, so a shortcut can never point at an unknown or unbuilt command.
export function buildDefaultShortcuts(): ShortcutsMap {
  const map: ShortcutsMap = {}
  for (const c of COMMANDS) {
    if (!c.shortcut) continue
    if (c.platforms && c.platforms.length === 0) continue
    map[c.id] = { action: c.id, key: c.shortcut, description: c.title, category: c.category }
  }
  return map
}

export const defaultShortcuts: ShortcutsMap = buildDefaultShortcuts()

// Actions whose chord collides (same normalized key) with another action.
export function detectConflicts(shortcuts: ShortcutsMap): Array<{ key: string; actions: string[] }> {
  const byKey = new Map<string, string[]>()
  for (const s of Object.values(shortcuts)) {
    const k = normalizeKey(s.key)
    const list = byKey.get(k) || []
    list.push(s.action)
    byKey.set(k, list)
  }
  return [...byKey.entries()].filter(([, actions]) => actions.length > 1).map(([key, actions]) => ({ key, actions }))
}

// Assign a new chord to an action; returns the updated map and the conflicts
// (if any) that the new assignment introduces.
export function assignShortcut(
  shortcuts: ShortcutsMap,
  action: string,
  key: string
): { shortcuts: ShortcutsMap; conflicts: Array<{ key: string; actions: string[] }> } {
  const existing = shortcuts[action]
  if (!existing) return { shortcuts, conflicts: detectConflicts(shortcuts) }
  const updated = { ...shortcuts, [action]: { ...existing, key: normalizeKey(key) } }
  return { shortcuts: updated, conflicts: detectConflicts(updated) }
}
