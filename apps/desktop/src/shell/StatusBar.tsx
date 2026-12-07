// Desktop status bar: save/sync state on the left, recovery-phrase
// reminder and device count in the middle, and a quiet command hint on the right.

import { useEffect, useState } from 'react'
import type { WritingStatistics } from '@peernotes/editor'
import {
  noteSaveReceipt,
  SAVE_RECEIPT_DELAY_MS,
  spaceSyncReceipt,
  SYNC_RECEIPT_REFRESH_MS,
  type NoteSyncStatus,
  type SpaceSyncStatus
} from '@peernotes/shared/note-save-receipt'
import { call } from '../api'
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
  spaceId: string | null
  /** Current editor mode (live/source/reading), shown as a label. */
  mode?: EditorMode
  writingStats?: WritingStatistics | null
  onRetry: () => void
  /** false when no recovery phrase is saved yet: shows a calm reminder. */
  phraseSaved?: boolean | null
  onSavePhrase?: () => void
  /** Hint such as "Ctrl+K" used for the commands shortcut. */
  commandHint?: string
}

function NoteSaveIndicator({
  spaceId,
  saveStatus,
  onRetry
}: {
  spaceId: string
  saveStatus: SaveStatus
  onRetry: () => void
}) {
  const [sync, setSync] = useState<NoteSyncStatus | null>(null)
  const [showSaving, setShowSaving] = useState(false)
  const pending = saveStatus === 'dirty' || saveStatus === 'saving'

  useEffect(() => {
    if (!pending) return
    const timer = setTimeout(() => setShowSaving(true), SAVE_RECEIPT_DELAY_MS)
    return () => {
      clearTimeout(timer)
      setShowSaving(false)
    }
  }, [pending])

  useEffect(() => {
    let active = true
    let busy = false
    const refresh = async () => {
      if (busy) return
      busy = true
      try {
        const spaces = await call<SpaceSyncStatus[]>('sync.status')
        if (active) setSync(spaceSyncReceipt(spaces.find((space) => space.spaceId === spaceId)))
      } catch {
        if (active) setSync(null)
      } finally {
        busy = false
      }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), SYNC_RECEIPT_REFRESH_MS)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [spaceId])

  const receipt = noteSaveReceipt(saveStatus, showSaving, sync)
  const label = receipt.syncLabel ? `${receipt.saveLabel} · ${receipt.syncLabel}` : receipt.saveLabel

  return (
    <div className="status-note-receipt" aria-live="polite" aria-atomic="true" title={label}>
      <span className={`status-dot ${receipt.state}`} aria-hidden="true" />
      {receipt.state === 'error' ? (
        <button className="status-retry" type="button" onClick={onRetry}>
          {label}
        </button>
      ) : (
        <span>{label}</span>
      )}
    </div>
  )
}

const countFormat = new Intl.NumberFormat()
const statViews = ['Words', 'Characters', 'Reading time'] as const
const READING_WORDS_PER_MINUTE = 230

function readingMinutes(wordCount: number): string {
  if (wordCount > 0 && wordCount < READING_WORDS_PER_MINUTE) return '<1'
  return countFormat.format(Math.ceil(wordCount / READING_WORDS_PER_MINUTE))
}

function WritingCount({ stats, reading }: { stats: WritingStatistics; reading: boolean }) {
  const [view, setView] = useState(0)
  const next = (view + 1) % statViews.length
  const { total } = stats
  const selection = reading ? null : stats.selection
  let label: string
  if (statViews[view] === 'Reading time') {
    const estimate = `${readingMinutes(total.words)} min read`
    label = selection ? `${readingMinutes(selection.words)} min selected · ${estimate}` : estimate
  } else {
    const unit = statViews[view] === 'Words' ? 'words' : 'characters'
    const count = total[unit]
    const formatted = countFormat.format(count)
    const labelUnit = count === 1 ? unit.slice(0, -1) : unit
    label = selection
      ? `${countFormat.format(selection[unit])} of ${formatted} ${labelUnit}`
      : `${formatted} ${labelUnit}`
  }
  const action = `Show ${statViews[next].toLowerCase()}`
  return (
    <button
      type="button"
      className="status-writing-stats"
      title={action}
      aria-label={`${label}. ${action}`}
      onClick={() => setView(next)}
    >
      {label}
    </button>
  )
}

export function StatusBar({
  saveStatus,
  devices,
  note,
  spaceId,
  mode,
  writingStats,
  onRetry,
  phraseSaved,
  onSavePhrase,
  commandHint
}: StatusBarProps) {
  return (
    <footer className="status-bar">
      <div className="status-left">
        {spaceId !== null && note !== null && (
          <NoteSaveIndicator
            key={`${spaceId}:${note.noteId}`}
            spaceId={spaceId}
            saveStatus={saveStatus}
            onRetry={onRetry}
          />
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
        {writingStats ? <WritingCount stats={writingStats} reading={mode === 'reading'} /> : null}
        {mode ? (
          <span className="status-mode">{mode === 'source' ? 'Source' : mode === 'reading' ? 'Reading' : 'Live'}</span>
        ) : null}
        {commandHint ? <span className="status-command-hint">{commandHint} commands</span> : null}
      </div>
    </footer>
  )
}
