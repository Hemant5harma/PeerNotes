// Pure helpers for Details layout, gestures, tab state and back-handling priority.
// Kept outside components so it can be unit-tested without React Native.

export type NoteInfoTab = 'outline' | 'links' | 'history' | 'info'

export const DETAILS_INITIAL_TAB: NoteInfoTab = 'outline'
export const DETAILS_PANE_WIDTH = 320

export function detailsPaneWidth(width: number): number {
  return width >= 600 ? DETAILS_PANE_WIDTH : 0
}

export function detailsLayout(width: number, availableHeight: number) {
  const expandedHeight = Math.round(Math.max(0, availableHeight) * 0.92)
  return {
    pane: detailsPaneWidth(width) > 0,
    compactHeight: Math.min(400, expandedHeight),
    expandedHeight
  }
}

export type DetailsSnap = 'compact' | 'expanded' | 'closed'

export function detailsDragSnap(expanded: boolean, distance: number, velocity: number): DetailsSnap {
  const direction = Math.abs(distance) > 48 ? Math.sign(distance) : Math.abs(velocity) > 0.5 ? Math.sign(velocity) : 0
  if (direction < 0) return 'expanded'
  if (direction > 0) return expanded ? 'compact' : 'closed'
  return expanded ? 'expanded' : 'compact'
}

export const NOTE_INFO_TABS: NoteInfoTab[] = ['outline', 'links', 'history', 'info']

export const NOTE_INFO_TAB_LABELS: Record<NoteInfoTab, string> = {
  outline: 'Outline',
  links: 'Links',
  history: 'History',
  info: 'Info'
}

export type EditorChromeLayer = 'sheet' | 'menu' | 'none'

/**
 * Decide which overlay consumes the hardware-back press when both the
 * right sheet and the editor header menu may be open. The sheet is visually
 * above the menu, so it wins when both are open.
 */
export function editorChromeLayer(state: { sheetOpen: boolean; menuOpen: boolean }): EditorChromeLayer {
  if (state.sheetOpen) return 'sheet'
  if (state.menuOpen) return 'menu'
  return 'none'
}
