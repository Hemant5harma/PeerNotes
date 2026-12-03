// Pure helpers for the editor right-sheet (note info) tab state and back-handling priority.
// Kept outside components so it can be unit-tested without React Native.

export type NoteInfoTab = 'outline' | 'links' | 'history' | 'info'

export const NOTE_INFO_TABS: NoteInfoTab[] = ['outline', 'links', 'history', 'info']

export const NOTE_INFO_TAB_LABELS: Record<NoteInfoTab, string> = {
  outline: 'Outline',
  links: 'Links',
  history: 'History',
  info: 'Info'
}

export type NoteInfoCounts = Partial<Record<NoteInfoTab, number>>

/**
 * Pick the default tab for the right sheet. Prefer the first tab that has
 * content; always fall back to Info so every note has a visible tab.
 */
export function noteInfoDefaultTab(counts: NoteInfoCounts): NoteInfoTab {
  const order: NoteInfoTab[] = ['outline', 'links', 'history', 'info']
  for (const tab of order) {
    if (tab === 'info') return 'info'
    const count = counts[tab] ?? 0
    if (count > 0) return tab
  }
  return 'info'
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
