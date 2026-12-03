// Pure tab-state logic for the desktop shell (no React / DOM).
//
// Tabs are per-space. This module only manipulates the serializable snapshot;
// App.tsx persists it to localStorage and wires it into the UI.
//
// A single space can have at most one "preview" tab: the temporary tab a
// single click opens (title in italics). The next single-click open replaces
// it; editing it, double-clicking it, or opening it in a new tab pins it as a
// regular tab. Preview state is runtime-only and is not persisted.

export interface SpaceTabs {
  ids: string[]
  active: string | null
  /** The note id shown in a temporary preview tab, or null. */
  preview: string | null
}

export type TabsSnapshot = Record<string, SpaceTabs>

export const TABS_STORAGE_KEY = 'peernotes.tabs.v1'

/** Deep-clone a snapshot so every operation returns a new object. */
function clone(snapshot: TabsSnapshot): TabsSnapshot {
  const out: TabsSnapshot = {}
  for (const spaceId of Object.keys(snapshot)) {
    const s = snapshot[spaceId]
    out[spaceId] = { ids: [...s.ids], active: s.active, preview: s.preview }
  }
  return out
}

function ensureSpace(snapshot: TabsSnapshot, spaceId: string): SpaceTabs {
  if (!snapshot[spaceId]) snapshot[spaceId] = { ids: [], active: null, preview: null }
  return snapshot[spaceId]
}

export function emptySpaceTabs(): SpaceTabs {
  return { ids: [], active: null, preview: null }
}

/** Read and parse the stored snapshot, dropping ids that no longer exist. */
export function loadTabs(raw: string | null, availableNoteIds?: Set<string>): TabsSnapshot {
  let parsed: unknown = null
  if (raw) {
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = null
    }
  }
  if (!parsed || typeof parsed !== 'object') return {}
  const snapshot: TabsSnapshot = {}
  for (const [spaceId, rawValue] of Object.entries(parsed as Record<string, unknown>)) {
    const value = rawValue as Record<string, unknown>
    const ids = Array.isArray(value.ids)
      ? (value.ids as unknown[]).filter((id): id is string => typeof id === 'string')
      : []
    let active = typeof value.active === 'string' ? value.active : null
    if (!active || !ids.includes(active)) {
      active = ids[ids.length - 1] ?? null
    }
    // Preview tabs do not survive a restart: every restored tab is regular.
    snapshot[spaceId] = { ids, active, preview: null }
  }
  return availableNoteIds ? pruneMissing(snapshot, availableNoteIds) : snapshot
}

/** Drop every note id across all spaces that is not in the available set. */
export function pruneMissing(snapshot: TabsSnapshot, availableNoteIds: Set<string>): TabsSnapshot {
  const out: TabsSnapshot = {}
  for (const spaceId of Object.keys(snapshot)) {
    const ids = snapshot[spaceId].ids.filter((id) => availableNoteIds.has(id))
    if (ids.length === 0) continue
    let active = snapshot[spaceId].active
    if (!active || !ids.includes(active)) {
      active = ids[ids.length - 1] ?? null
    }
    let preview = snapshot[spaceId].preview
    if (!preview || !ids.includes(preview)) preview = null
    out[spaceId] = { ids, active, preview }
  }
  return out
}

/**
 * Open a note in a temporary preview tab, replacing the current preview tab
 * (if any). The note is assumed not to already be open (callers activate an
 * already-open note instead).
 */
export function openPreview(snapshot: TabsSnapshot, spaceId: string, noteId: string): TabsSnapshot {
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  const oldPreview = space.preview
  if (!space.ids.includes(noteId)) {
    const at = oldPreview ? space.ids.indexOf(oldPreview) : -1
    if (at >= 0) space.ids[at] = noteId
    else space.ids.push(noteId)
  } else if (oldPreview && oldPreview !== noteId) {
    space.ids = space.ids.filter((id) => id !== oldPreview)
  }
  space.active = noteId
  space.preview = noteId
  return next
}

/** Open a note in a new tab and make it active. */
export function openNewTab(snapshot: TabsSnapshot, spaceId: string, noteId: string): TabsSnapshot {
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  if (!space.ids.includes(noteId)) {
    space.ids.push(noteId)
  }
  space.active = noteId
  // Explicitly opening in a new tab pins a note that was the preview.
  if (space.preview === noteId) space.preview = null
  return next
}

/**
 * Open a note in the appropriate tab:
 *  - if `newTab` is true, open in a new (regular) tab;
 *  - if the note is already open, activate that tab;
 *  - otherwise open it in the preview tab.
 */
export function openNote(
  snapshot: TabsSnapshot,
  spaceId: string,
  noteId: string,
  opts: { newTab?: boolean } = {}
): TabsSnapshot {
  if (opts.newTab) return openNewTab(snapshot, spaceId, noteId)
  const state = spaceState(snapshot, spaceId)
  if (state.ids.includes(noteId)) {
    return activateTab(snapshot, spaceId, noteId)
  }
  return openPreview(snapshot, spaceId, noteId)
}

/** Pin a preview tab (make it a regular tab). No-op when it is not a preview. */
export function pinTab(snapshot: TabsSnapshot, spaceId: string, noteId: string): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  if (state.preview !== noteId) return snapshot
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  space.preview = null
  return next
}

export function spaceState(snapshot: TabsSnapshot, spaceId: string): SpaceTabs {
  return snapshot[spaceId] ?? emptySpaceTabs()
}

export function activateTab(snapshot: TabsSnapshot, spaceId: string, noteId: string): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  if (!state.ids.includes(noteId)) return snapshot
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  space.active = noteId
  return next
}

/** Close a tab. Returns the updated snapshot and the id that became active. */
export function closeTab(
  snapshot: TabsSnapshot,
  spaceId: string,
  noteId: string
): { snapshot: TabsSnapshot; activated: string | null } {
  const state = spaceState(snapshot, spaceId)
  const index = state.ids.indexOf(noteId)
  if (index < 0) return { snapshot, activated: state.active }
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  space.ids.splice(index, 1)
  if (space.preview === noteId) space.preview = null
  if (space.active === noteId) {
    if (space.ids.length === 0) {
      space.active = null
    } else {
      const nextIndex = index > 0 ? index - 1 : 0
      space.active = space.ids[nextIndex]
    }
  }
  if (space.ids.length === 0 && space.active === null) {
    delete next[spaceId]
  }
  return { snapshot: next, activated: space.active }
}

/** Close every tab in the space except `exceptId`. */
export function closeOthers(snapshot: TabsSnapshot, spaceId: string, exceptId: string): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  if (!state.ids.includes(exceptId)) return snapshot
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  space.ids = [exceptId]
  space.active = exceptId
  if (space.preview !== exceptId) space.preview = null
  return next
}

/** Close every tab to the right of `beforeId`. */
export function closeToTheRight(snapshot: TabsSnapshot, spaceId: string, beforeId: string): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  const index = state.ids.indexOf(beforeId)
  if (index < 0) return snapshot
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  space.ids = space.ids.slice(0, index + 1)
  if (space.active && !space.ids.includes(space.active)) {
    space.active = beforeId
  }
  if (space.preview && !space.ids.includes(space.preview)) {
    space.preview = null
  }
  return next
}

/** Reorder tabs by dragging an id from one index to another. */
export function reorderTabs(snapshot: TabsSnapshot, spaceId: string, fromIndex: number, toIndex: number): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  if (
    fromIndex < 0 ||
    fromIndex >= state.ids.length ||
    toIndex < 0 ||
    toIndex >= state.ids.length ||
    fromIndex === toIndex
  ) {
    return snapshot
  }
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  const [moved] = space.ids.splice(fromIndex, 1)
  space.ids.splice(toIndex, 0, moved)
  return next
}

/** Activate the next tab (wraps). Mutates only if there is more than one tab. */
export function cycleNext(snapshot: TabsSnapshot, spaceId: string): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  if (state.ids.length <= 1) return snapshot
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  const index = space.active ? space.ids.indexOf(space.active) : -1
  const nextIndex = index >= 0 ? (index + 1) % space.ids.length : 0
  space.active = space.ids[nextIndex]
  return next
}

/** Activate the previous tab (wraps). */
export function cyclePrevious(snapshot: TabsSnapshot, spaceId: string): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  if (state.ids.length <= 1) return snapshot
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  const index = space.active ? space.ids.indexOf(space.active) : -1
  const prevIndex = index >= 0 ? (index - 1 + space.ids.length) % space.ids.length : space.ids.length - 1
  space.active = space.ids[prevIndex]
  return next
}

/** Activate the tab at a 1-based index (Ctrl+1..9). */
export function jumpTab(snapshot: TabsSnapshot, spaceId: string, indexOneBased: number): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  if (state.ids.length === 0) return snapshot
  const index = Math.max(0, Math.min(indexOneBased - 1, state.ids.length - 1))
  return activateTab(snapshot, spaceId, state.ids[index])
}
