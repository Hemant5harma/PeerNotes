// Desktop status bar: save/sync state on the left, recovery-phrase
// reminder and device count in the middle, and a quiet command hint on the right.

import { formatTime } from '../format'
import type { SaveStatus, EditorMode } from './types'
import type { Note } from '../types'

export type StatusDevice = {
  deviceId: string
  name: string
  platform: string | null
  thisDevice: boolean
  online: boolean
  lastSeen: number
}

export interface StatusBarProps {
  saveStatus: SaveStatus
  devices: StatusDevice[] | null
  note: Note | null
  /** Current editor mode (live/source/reading), shown as a label. */
  mode?: EditorMode
  onRetry: () => void
  /** false when no recovery phrase is saved yet: shows a calm reminder. */
  phraseSaved?: boolean | null
  onSavePhrase?: () => void
  /** Hint such as "Ctrl+K" used for the commands shortcut. */
  commandHint?: string
}

/** moved from App.tsx */
function saveLabel(status: SaveStatus): string {
  switch (status) {
    case 'dirty':
      return 'Editing…'
    case 'saving':
      return 'Saving…'
    case 'error':
      return 'Not saved — Retry'
    case 'clean':
    default:
      return 'Saved on this device'
  }
}

export function StatusBar({
  saveStatus,
  devices,
  note,
  mode,
  onRetry,
  phraseSaved,
  onSavePhrase,
  commandHint
}: StatusBarProps) {
  let state: 'synced' | 'saving' | 'offline' | 'error'
  let leftText: string
  if (saveStatus === 'error') {
    state = 'error'
    leftText = saveLabel('error')
  } else if (saveStatus === 'saving' || saveStatus === 'dirty') {
    state = 'saving'
    leftText = 'Saving…'
  } else {
    state = 'synced'
    leftText = 'Up to date'
  }

  return (
    <footer className="status-bar">
      <div className="status-left" aria-live="polite">
        <span className={`status-dot ${state}`} aria-hidden="true" />
        {saveStatus === 'error' ? (
          <button className="status-retry" onClick={onRetry}>
            {leftText}
          </button>
        ) : (
          <span>{leftText}</span>
        )}
        {phraseSaved === false && onSavePhrase ? (
          <button
            className="status-reminder"
            onClick={onSavePhrase}
            title="Your notes can't be recovered without a recovery phrase"
          >
            Recovery phrase not saved. Save it now
          </button>
        ) : null}
        {devices != null ? (
          <span className="status-device-count">
            {devices.length} device{devices.length === 1 ? '' : 's'}
          </span>
        ) : note ? (
          <span className="status-edited">Edited {formatTime(note.updatedAt)}</span>
        ) : null}
      </div>
      <div className="status-right">
        {mode ? (
          <span className="status-mode">{mode === 'source' ? 'Source' : mode === 'reading' ? 'Reading' : 'Live'}</span>
        ) : null}
        {commandHint ? `${commandHint} commands` : ''}
      </div>
    </footer>
  )
}
