import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as Tooltip from '@radix-ui/react-tooltip'
import React from 'react'
import { Check, ChevronsUpDown, Pin } from 'lucide-react'
import { shortcutLabel } from '../commands'
import { commandIcon } from '../command-icons'
import { NoteContextMenu } from '../components/AppContextMenu'
import { EmptyState } from './EmptyState'
import { NOTE_SORTS, NOTE_SORT_LABELS, type NoteSort } from './layout'
import { notePreview } from '../preview'
import { formatTime } from '../format'
import { Folder, Note, NoteSummary, Space } from '../types'

export interface NoteListProps {
  space: Space | null
  folder: Folder | null
  /** Sorted by the App (sort control value applied). */
  notes: NoteSummary[]
  sort: NoteSort
  selectedNoteId: string | null
  /** The open note — used for a fresh preview on the selected row. */
  openNote: Note | null
  writable: boolean
  onSelectSort: (sort: NoteSort) => void
  onSelectNote: (noteId: string) => void
  onOpenNoteInNewTab: (noteId: string) => void
  onOpenNoteToSide: (noteId: string) => void
  onPinNote: (note: NoteSummary) => void
  onRenameNote: (note: NoteSummary) => void
  onMoveNote: (note: NoteSummary) => void
  onDeleteNote: (note: NoteSummary) => void
  onNewNote: () => void
  onDragStart: (noteId: string) => void
  onDragEnd: () => void
  /** The last load of this folder's notes failed; an empty list is not "empty". */
  noteLoadError: boolean
  onRetryNotes: () => void
}

export function NoteList({
  space,
  folder,
  notes,
  sort,
  selectedNoteId,
  openNote,
  writable,
  onSelectSort,
  onSelectNote,
  onOpenNoteInNewTab,
  onOpenNoteToSide,
  onPinNote,
  onRenameNote,
  onMoveNote,
  onDeleteNote,
  onNewNote,
  onDragStart,
  onDragEnd,
  noteLoadError,
  onRetryNotes
}: NoteListProps): React.JSX.Element {
  const PlusIcon = commandIcon('plus')
  const listRef = React.useRef<HTMLDivElement>(null)

  // Keep the open note's row visible when the active tab changes.
  React.useEffect(() => {
    listRef.current?.querySelector('.note-item.selected')?.scrollIntoView({ block: 'nearest' })
  }, [selectedNoteId, notes.length])

  return (
    <div className="notes-column" role="region" aria-label="Note list" tabIndex={-1}>
      <div className="notes-column-header">
        <div className="notes-column-heading">
          <div className="notes-column-title">Notes</div>
          {space ? <span className="notes-count">{notes.length}</span> : null}
        </div>
        <div className="notes-column-actions">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                className="button-ghost notes-column-action"
                aria-label={`Sort notes: ${NOTE_SORT_LABELS[sort]}`}
                disabled={!space}
              >
                <ChevronsUpDown size={14} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu-content" align="end" sideOffset={6}>
                <DropdownMenu.RadioGroup value={sort} onValueChange={(v) => onSelectSort(v as NoteSort)}>
                  {NOTE_SORTS.map((s) => (
                    <DropdownMenu.RadioItem key={s} className="menu-item" value={s}>
                      <DropdownMenu.ItemIndicator className="menu-item-indicator">
                        <Check size={14} />
                      </DropdownMenu.ItemIndicator>
                      {NOTE_SORT_LABELS[s]}
                    </DropdownMenu.RadioItem>
                  ))}
                </DropdownMenu.RadioGroup>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                className="button-ghost notes-column-action"
                onClick={onNewNote}
                disabled={!writable}
                aria-label="New note"
              >
                <PlusIcon size={14} />
              </button>
            </Tooltip.Trigger>
            <Tooltip.Content className="tooltip-content" side="bottom">
              New note <span className="tooltip-shortcut">{shortcutLabel('note.new')}</span>
            </Tooltip.Content>
          </Tooltip.Root>
        </div>
      </div>
      <div className="notes-list" ref={listRef}>
        {!space ? (
          <EmptyState message="Select a space to see notes." />
        ) : !folder ? (
          <EmptyState message="No folder selected." />
        ) : noteLoadError && notes.length === 0 ? (
          <div role="status">
            <EmptyState message="Couldn't load notes." action={{ label: 'Retry', onClick: onRetryNotes }} />
          </div>
        ) : notes.length === 0 ? (
          <EmptyState
            message="This folder is empty."
            action={writable ? { label: 'New note', onClick: onNewNote } : undefined}
          />
        ) : (
          notes.map((note) => (
            <NoteRow
              key={note.noteId}
              note={
                note.noteId === openNote?.noteId
                  ? { ...note, excerpt: notePreview(openNote.body ?? '', openNote.name) }
                  : note
              }
              selected={note.noteId === selectedNoteId}
              canWrite={writable}
              onClick={() => onSelectNote(note.noteId)}
              onOpenInNewTab={() => onOpenNoteInNewTab(note.noteId)}
              onOpenToSide={note.noteId === selectedNoteId ? undefined : () => onOpenNoteToSide(note.noteId)}
              onPin={() => onPinNote(note)}
              onRename={() => onRenameNote(note)}
              onMove={() => onMoveNote(note)}
              onDelete={() => onDeleteNote(note)}
              onDragStart={() => onDragStart(note.noteId)}
              onDragEnd={onDragEnd}
            />
          ))
        )}
      </div>
    </div>
  )
}

function NoteRow({
  note,
  selected,
  canWrite,
  onClick,
  onOpenInNewTab,
  onOpenToSide,
  onPin,
  onRename,
  onMove,
  onDelete,
  onDragStart,
  onDragEnd
}: {
  note: NoteSummary
  selected: boolean
  canWrite: boolean
  onClick: () => void
  onOpenInNewTab: () => void
  onOpenToSide?: () => void
  onPin: () => void
  onRename: () => void
  onMove: () => void
  onDelete: () => void
  onDragStart: () => void
  onDragEnd: () => void
}) {
  return (
    <NoteContextMenu
      pinned={note.pinned}
      canWrite={canWrite}
      onPin={onPin}
      onRename={onRename}
      onMove={onMove}
      onDelete={onDelete}
      onOpenInNewTab={onOpenInNewTab}
      onOpenToSide={onOpenToSide}
    >
      <button
        className={`note-item ${selected ? 'selected' : ''}`}
        aria-current={selected ? 'true' : undefined}
        title={note.name || 'Untitled'}
        // Delete and F2 act on this row, not on whichever note is open.
        onKeyDown={(e) => {
          if (!canWrite || (e.key !== 'Delete' && e.key !== 'F2')) return
          e.preventDefault()
          e.stopPropagation()
          if (e.key === 'Delete') onDelete()
          else onRename()
        }}
        onClick={(e) => {
          if (e.ctrlKey || (e.button !== undefined && e.button === 1)) {
            onOpenInNewTab()
            return
          }
          onClick()
        }}
        onAuxClick={(e) => {
          if (e.button === 1) {
            e.preventDefault()
            onOpenInNewTab()
          }
        }}
        draggable={canWrite}
        onDragStart={(e) => {
          if (!canWrite) return
          e.dataTransfer.setData('text/plain', note.noteId)
          e.dataTransfer.effectAllowed = 'move'
          onDragStart()
        }}
        onDragEnd={onDragEnd}
      >
        <div className="note-item-title">
          {note.pinned ? <Pin size={14} className="note-item-pin" /> : null}
          {note.name || 'Untitled'}
        </div>
        <div className="note-item-meta">{formatTime(note.updatedAt)}</div>
      </button>
    </NoteContextMenu>
  )
}
