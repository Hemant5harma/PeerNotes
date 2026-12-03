// Editor mode toggle logic (pure, no React / DOM).
//
// The editor has three modes — live, source, reading — but the header shows a
// single Editing ⇄ Reading toggle. Reading is entered only by the toggle; Live
// and Source are editing views, and the last editing view is restored when
// leaving Reading.

import type { EditorMode } from './types'

/** The next mode after the header toggle, given the current mode and the last editing view. */
export function toggleMode(current: EditorMode, lastEditing: 'live' | 'source'): EditorMode {
  return current === 'reading' ? lastEditing : 'reading'
}

/** Track the most recent editing view (live/source), ignoring reading. */
export function rememberEditing(current: EditorMode, last: 'live' | 'source'): 'live' | 'source' {
  return current === 'reading' ? last : current
}
