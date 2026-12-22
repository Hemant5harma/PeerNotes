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
  // Joined notes are adjacent here, in left-to-right order.
  ids: string[]
  pairs?: JoinedTab[]
  active: string | null
  /** The note id shown in a temporary preview tab, or null. */
  preview: string | null
}

export type PaneSide = 'left' | 'right'
export type PairAction = 'swap' | 'separate' | 'closeLeft' | 'closeRight'

export interface JoinedTab {
  left: string
  right: string
  focused: PaneSide
  ratio: number
}

export type TabsSnapshot = Record<string, SpaceTabs>

export const TABS_STORAGE_KEY = 'peernotes.tabs.v1'
export const LEGACY_SPLIT_KEY = 'peernotes.split.v1'

/** Copy tab order before editing it. */
function clone(snapshot: TabsSnapshot): TabsSnapshot {
  const out: TabsSnapshot = { ...snapshot }
  for (const spaceId of Object.keys(snapshot)) {
    const s = snapshot[spaceId]
    out[spaceId] = { ...s, ids: [...s.ids] }
  }
  return out
}

function ensureSpace(snapshot: TabsSnapshot, spaceId: string): SpaceTabs {
  if (!Object.hasOwn(snapshot, spaceId)) {
    Object.defineProperty(snapshot, spaceId, {
      value: emptySpaceTabs(),
      writable: true,
      enumerable: true,
      configurable: true
    })
  }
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
    if (!rawValue || typeof rawValue !== 'object' || Object.hasOwn(Object.prototype, spaceId)) continue
    const value = rawValue as Record<string, unknown>
    const ids = Array.isArray(value.ids)
      ? [...new Set(value.ids.filter((id): id is string => typeof id === 'string' && id.length > 0))]
      : []
    let active = typeof value.active === 'string' ? value.active : null
    if (!active || !ids.includes(active)) {
      active = ids[ids.length - 1] ?? null
    }
    // Preview tabs do not survive a restart: every restored tab is regular.
    const state: SpaceTabs = { ids, active, preview: null }
    if (Array.isArray(value.pairs)) {
      for (const pair of value.pairs) {
        if (!pair || typeof pair.left !== 'string' || typeof pair.right !== 'string') continue
        const index = ids.indexOf(pair.left)
        if (index < 0 || ids[index + 1] !== pair.right || pairFor(state, pair.left) || pairFor(state, pair.right))
          continue
        const focused = active === pair.left ? 'left' : active === pair.right ? 'right' : pair.focused
        setPairs(state, [
          ...(state.pairs ?? []),
          {
            left: pair.left,
            right: pair.right,
            focused: focused === 'right' ? 'right' : 'left',
            ratio: normalizeRatio(pair.ratio)
          }
        ])
      }
    }
    snapshot[spaceId] = state
  }
  return availableNoteIds ? pruneMissing(snapshot, availableNoteIds) : snapshot
}

/** Drop every note id across all spaces that is not in the available set. */
export function pruneMissing(snapshot: TabsSnapshot, availableNoteIds: Set<string>): TabsSnapshot {
  return Object.keys(snapshot).reduce((next, spaceId) => pruneSpace(next, spaceId, availableNoteIds), snapshot)
}

export function pruneSpace(snapshot: TabsSnapshot, spaceId: string, available: Set<string>): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  const ids = state.ids.filter((id) => available.has(id))
  if (ids.length === state.ids.length) return snapshot
  const next = { ...snapshot }
  if (!ids.length) {
    delete next[spaceId]
    return next
  }
  const pair = pairFor(state, state.active)
  const survivor = pair && [pair.left, pair.right].find((id) => available.has(id))
  next[spaceId] = {
    ...state,
    ids,
    active: state.active && available.has(state.active) ? state.active : survivor || ids.at(-1)!,
    preview: state.preview && available.has(state.preview) ? state.preview : null
  }
  retainPairs(next[spaceId])
  if (pairFor(state, state.preview) && !pairFor(next[spaceId], state.preview)) next[spaceId].preview = null
  const active = next[spaceId].active
  if (active) focusNote(next[spaceId], focusedId(next[spaceId], active))
  return next
}

/**
 * Open a note in a temporary preview tab, replacing the current preview tab
 * (if any). The note is assumed not to already be open (callers activate an
 * already-open note instead).
 */
export function openPreview(snapshot: TabsSnapshot, spaceId: string, noteId: string): TabsSnapshot {
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  const oldPreview = pairFor(space, space.preview) ? null : space.preview
  if (!space.ids.includes(noteId)) {
    const at = oldPreview ? space.ids.indexOf(oldPreview) : -1
    if (at >= 0) space.ids[at] = noteId
    else space.ids.push(noteId)
  } else if (oldPreview && oldPreview !== noteId) {
    space.ids = space.ids.filter((id) => id !== oldPreview)
  }
  focusNote(space, noteId)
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
  focusNote(space, noteId)
  // Explicitly opening in a new tab pins a note that was the preview.
  if (space.preview === noteId) space.preview = null
  return next
}

/**
 * Navigate within the focused half of a joined tab. With a single tab active,
 * activate an open note or use a preview unless a regular tab was requested.
 */
export function openNote(
  snapshot: TabsSnapshot,
  spaceId: string,
  noteId: string,
  opts: { newTab?: boolean } = {}
): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  const pair = pairFor(state, state.active)
  if (pair) {
    if (noteId === pair.left || noteId === pair.right) {
      const focused = activateTab(snapshot, spaceId, noteId)
      return opts.newTab ? pinTab(focused, spaceId, noteId) : focused
    }
    return joinTabs(snapshot, spaceId, noteId, pair.focused)
  }
  if (opts.newTab) return openNewTab(snapshot, spaceId, noteId)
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
  return Object.hasOwn(snapshot, spaceId) ? snapshot[spaceId] : emptySpaceTabs()
}

export function activateTab(snapshot: TabsSnapshot, spaceId: string, noteId: string): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  if (!state.ids.includes(noteId)) return snapshot
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  focusNote(space, noteId)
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
  const pair = pairFor(state, noteId)
  space.ids.splice(index, 1)
  retainPairs(space)
  if (space.preview === noteId) space.preview = null
  if (pair && (space.preview === pair.left || space.preview === pair.right)) space.preview = null
  if (space.active === noteId) {
    if (space.ids.length === 0) {
      space.active = null
    } else {
      const nextIndex = index > 0 ? index - 1 : 0
      space.active = pair ? pair[noteId === pair.left ? 'right' : 'left'] : focusedId(space, space.ids[nextIndex])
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
  const pair = pairFor(space, exceptId)
  space.ids = pair ? [pair.left, pair.right] : [exceptId]
  retainPairs(space)
  focusNote(space, focusedId(state, exceptId))
  if (space.preview && !space.ids.includes(space.preview)) space.preview = null
  return next
}

/** Close every tab to the right of `beforeId`. */
export function closeToTheRight(snapshot: TabsSnapshot, spaceId: string, beforeId: string): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  const index = state.ids.indexOf(pairFor(state, beforeId)?.right ?? beforeId)
  if (index < 0) return snapshot
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  space.ids = space.ids.slice(0, index + 1)
  retainPairs(space)
  if (space.active && !space.ids.includes(space.active)) {
    focusNote(space, focusedId(space, beforeId))
  }
  if (space.preview && !space.ids.includes(space.preview)) {
    space.preview = null
  }
  return next
}

/** Reorder strip items, keeping the two notes in a joined item together. */
export function reorderTabs(snapshot: TabsSnapshot, spaceId: string, fromIndex: number, toIndex: number): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  const items = tabItems(state)
  if (!items[fromIndex] || !items[toIndex] || fromIndex === toIndex) return snapshot
  const [moved] = items.splice(fromIndex, 1)
  items.splice(toIndex, 0, moved)
  const ids = items.flatMap((id) => {
    const pair = pairFor(state, id)
    return pair ? [pair.left, pair.right] : [id]
  })
  return { ...snapshot, [spaceId]: { ...state, ids } }
}

function cycle(snapshot: TabsSnapshot, spaceId: string, delta: number): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  const items = tabItems(state)
  if (items.length <= 1) return snapshot
  const index = items.indexOf(pairFor(state, state.active)?.left ?? state.active ?? '')
  const id = items[index < 0 ? (delta > 0 ? 0 : items.length - 1) : (index + delta + items.length) % items.length]
  return activateTab(snapshot, spaceId, focusedId(state, id))
}

export function cycleNext(snapshot: TabsSnapshot, spaceId: string): TabsSnapshot {
  return cycle(snapshot, spaceId, 1)
}

export function cyclePrevious(snapshot: TabsSnapshot, spaceId: string): TabsSnapshot {
  return cycle(snapshot, spaceId, -1)
}

/** Activate the strip item at a 1-based index (Ctrl+1..9). */
export function jumpTab(snapshot: TabsSnapshot, spaceId: string, indexOneBased: number): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  const items = tabItems(state)
  if (!items.length) return snapshot
  const index = Math.max(0, Math.min(indexOneBased - 1, items.length - 1))
  return activateTab(snapshot, spaceId, focusedId(state, items[index]))
}

export function pairFor(state: SpaceTabs, noteId: string | null): JoinedTab | undefined {
  return state.pairs?.find((pair) => pair.left === noteId || pair.right === noteId)
}

export function tabItems(state: SpaceTabs): string[] {
  const rightIds = new Set(state.pairs?.map((pair) => pair.right))
  return state.ids.filter((id) => !rightIds.has(id))
}

export function visiblePanes(state: SpaceTabs, narrow: boolean): { left: string | null; right: string | null } {
  const pair = pairFor(state, state.active)
  if (!pair) return { left: state.active, right: null }
  return {
    left: narrow && pair.focused === 'right' ? null : pair.left,
    right: narrow && pair.focused === 'left' ? null : pair.right
  }
}

function focusedId(state: SpaceTabs, id: string): string {
  const pair = pairFor(state, id)
  return pair ? pair[pair.focused] : id
}

function focusNote(state: SpaceTabs, id: string) {
  state.active = id
  const pair = pairFor(state, id)
  if (pair) replacePair(state, pair, { ...pair, focused: pair.left === id ? 'left' : 'right' })
}

function setPairs(state: SpaceTabs, pairs: JoinedTab[]) {
  if (pairs.length) state.pairs = pairs
  else delete state.pairs
}

function replacePair(state: SpaceTabs, old: JoinedTab, replacement?: JoinedTab) {
  setPairs(
    state,
    state.pairs!.flatMap((pair) => (pair === old ? (replacement ? [replacement] : []) : [pair]))
  )
}

function retainPairs(state: SpaceTabs) {
  setPairs(
    state,
    (state.pairs ?? []).filter((pair) => state.ids.includes(pair.left) && state.ids.includes(pair.right))
  )
}

function normalizeRatio(ratio: unknown): number {
  return typeof ratio === 'number' && Number.isFinite(ratio) ? Math.min(70, Math.max(30, ratio)) : 50
}

/** Join a note with the active item, or replace the requested half. */
export function joinTabs(snapshot: TabsSnapshot, spaceId: string, noteId: string, side: PaneSide): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  if (!state.active) return openNewTab(snapshot, spaceId, noteId)
  const pair = pairFor(state, state.active)
  if (noteId === state.active || noteId === pair?.left || noteId === pair?.right)
    return activateTab(snapshot, spaceId, noteId)
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  const otherSide = side === 'left' ? 'right' : 'left'
  const current = pair?.[otherSide] ?? state.active
  const displaced = pair?.[side]
  // Detach the incoming note. Its former partner keeps its place in the strip.
  space.ids = space.ids.filter((id) => id !== noteId)
  retainPairs(space)
  if (pair) replacePair(space, pair)
  const left = side === 'left' ? noteId : current
  const right = side === 'right' ? noteId : current
  const at = space.ids.indexOf(pair?.left ?? current)
  space.ids.splice(at, pair ? 2 : 1, left, right)
  if (displaced && displaced !== space.preview) space.ids.splice(at + 2, 0, displaced)
  else if (displaced) space.preview = null
  setPairs(space, [...(space.pairs ?? []), { left, right, focused: side, ratio: pair?.ratio ?? 50 }])
  space.active = noteId
  return next
}

export function changePair(snapshot: TabsSnapshot, spaceId: string, noteId: string, action: PairAction): TabsSnapshot {
  const pair = pairFor(spaceState(snapshot, spaceId), noteId)
  if (!pair) return snapshot
  if (action === 'closeLeft' || action === 'closeRight') {
    return closeTab(snapshot, spaceId, action === 'closeLeft' ? pair.left : pair.right).snapshot
  }
  const next = clone(snapshot)
  const space = ensureSpace(next, spaceId)
  if (action === 'separate') {
    replacePair(space, pair)
    if (space.preview === pair.left || space.preview === pair.right) space.preview = null
  } else {
    space.ids.splice(space.ids.indexOf(pair.left), 2, pair.right, pair.left)
    replacePair(space, pair, {
      left: pair.right,
      right: pair.left,
      focused: pair.focused === 'left' ? 'right' : 'left',
      ratio: 100 - pair.ratio
    })
  }
  return next
}

export function resizePair(snapshot: TabsSnapshot, spaceId: string, id: string, leftSize: number): TabsSnapshot {
  const state = spaceState(snapshot, spaceId)
  const pair = pairFor(state, id)
  const ratio = normalizeRatio(leftSize)
  if (!pair || pair.ratio === ratio) return snapshot
  const space = { ...state }
  replacePair(space, pair, { ...pair, ratio })
  return { ...snapshot, [spaceId]: space }
}

/** Convert the old single split using the saved active tab as its left note. */
export function migrateSplit(snapshot: TabsSnapshot, raw: string | null): TabsSnapshot {
  try {
    const legacy = JSON.parse(raw ?? 'null')
    if (typeof legacy?.spaceId !== 'string' || typeof legacy.noteId !== 'string' || !legacy.noteId) return snapshot
    const state = spaceState(snapshot, legacy.spaceId)
    if (!state.active || state.active === legacy.noteId || state.pairs?.length) return snapshot
    return activateTab(joinTabs(snapshot, legacy.spaceId, legacy.noteId, 'right'), legacy.spaceId, state.active)
  } catch {
    return snapshot
  }
}
