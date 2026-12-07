import { Command } from 'cmdk'
import { Search, Command as CommandIcon, FileText, Folder, Hash } from 'lucide-react'
import React, { useEffect, useMemo, useState } from 'react'
import { call } from '../api'
import { commandIcon } from '../command-icons'
import { availableCommands, run, shortcutLabel, type CommandContext, type CommandId } from '../commands'
import { Folder as FolderType, NoteSummary } from '../types'
import { formatTime } from '../format'

export type PaletteMode = 'command' | 'note' | 'search'

interface PaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: PaletteMode
  spaceId: string | null
  folders: FolderType[]
  notes: NoteSummary[]
  selectedFolderId: string | null
  selectedNoteId: string | null
  /** Current `when` state; passed in so the command list re-renders when it changes. */
  commandContext: CommandContext
  canWriteFolders: boolean
  onSelectFolder: (folderId: string) => void
  onSelectNote: (noteId: string, query?: string) => void
}

/** Commands that make no sense to list inside the palette itself. */
const HIDDEN_IN_PALETTE: CommandId[] = ['palette.open', 'members.open']

export function CommandPalette(props: PaletteProps) {
  const {
    open,
    onOpenChange,
    mode,
    spaceId,
    folders,
    notes,
    selectedFolderId,
    selectedNoteId,
    commandContext,
    canWriteFolders,
    onSelectFolder,
    onSelectNote
  } = props

  const [value, setValue] = useState('')
  const [searchNotes, setSearchNotes] = useState<NoteSummary[]>([])
  const [searchIds, setSearchIds] = useState<string[] | null>(null)

  useEffect(() => {
    if (open) setValue('')
    setSearchIds(null)
  }, [open, mode])

  // Full-text search: load every note of the space once, then ask the index.
  useEffect(() => {
    if (!open || mode !== 'search' || !spaceId) return
    let cancelled = false
    call<NoteSummary[]>('notes.list', { spaceId })
      .then((list) => {
        if (!cancelled) setSearchNotes(list.filter((n) => !n.deleted))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [open, mode, spaceId])

  useEffect(() => {
    if (!open || mode !== 'search' || !spaceId) return
    const query = value.trim()
    if (query === '') {
      setSearchIds(null)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      call<{ noteIds: string[] }>('search.query', { spaceId, query })
        .then((res) => {
          if (!cancelled) setSearchIds(res.noteIds)
        })
        .catch(() => {
          if (!cancelled) setSearchIds([])
        })
    }, 180)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, mode, spaceId, value])

  const folderMap = useMemo(() => {
    const m = new Map<string, FolderType>()
    for (const f of folders) m.set(f.folderId, f)
    return m
  }, [folders])

  const visibleFolders = useMemo(() => folders.filter((f) => !f.deleted), [folders])
  const visibleNotes = useMemo(() => notes.filter((n) => !n.deleted), [notes])

  const commandItems = useMemo(
    () =>
      availableCommands(commandContext)
        .filter((c) => !HIDDEN_IN_PALETTE.includes(c.id))
        .map((c) => (c.id === 'space.share' ? { ...c, title: 'Share & members' } : c)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commandContext, open]
  )

  const firstWord = value.trim().charAt(0)
  const showCommands = mode === 'command' && firstWord !== '/' && firstWord !== '#'
  const showFolders = mode === 'note' || (mode === 'command' && (firstWord === '/' || firstWord === ''))
  const showNotes = (mode === 'note' || (mode === 'command' && firstWord === '')) && firstWord !== '#'
  const showTags = mode === 'command' && firstWord === '#'

  const searchResults = useMemo(() => {
    if (searchIds === null) return []
    const byId = new Map(searchNotes.map((n) => [n.noteId, n]))
    const liveIds = new Set(visibleNotes.map((n) => n.noteId))
    return searchIds.map((id) => byId.get(id)).filter((n): n is NoteSummary => !!n && liveIds.has(n.noteId))
  }, [searchIds, searchNotes, visibleNotes])

  const query = value.trim()

  return (
    <Command.Dialog
      open={open}
      onOpenChange={onOpenChange}
      label={mode === 'search' ? 'Search all notes' : 'Command palette'}
      className="cmdk-dialog"
      shouldFilter={mode !== 'search'}
    >
      <div className="cmdk-header">
        {mode === 'command' ? <CommandIcon size={16} /> : <Search size={16} />}
        <Command.Input
          value={value}
          onValueChange={setValue}
          placeholder={
            mode === 'note'
              ? 'Find a note…'
              : mode === 'search'
                ? 'Search the text of all notes…'
                : 'Type a command or search notes and folders…'
          }
          className="cmdk-input"
        />
      </div>
      <Command.List className="cmdk-list">
        {mode === 'search' ? (
          query === '' ? (
            <div className="cmdk-empty">Type to search the text of every note in this space.</div>
          ) : searchIds !== null && searchResults.length === 0 ? (
            <div className="cmdk-empty">No notes contain “{query}”.</div>
          ) : (
            <Command.Group heading="Notes" className="cmdk-group">
              {searchResults.map((note) => {
                const parent = folderMap.get(note.folderId)
                return (
                  <Command.Item
                    key={note.noteId}
                    value={`result:${note.noteId}`}
                    onSelect={() => {
                      onOpenChange(false)
                      onSelectNote(note.noteId, query)
                    }}
                    className="cmdk-item"
                  >
                    <FileText size={16} />
                    <span className="cmdk-item-label">{note.name || 'Untitled'}</span>
                    <span className="cmdk-item-meta">{parent ? parent.name : formatTime(note.updatedAt)}</span>
                  </Command.Item>
                )
              })}
            </Command.Group>
          )
        ) : (
          <>
            <Command.Empty className="cmdk-empty">No results found.</Command.Empty>

            {showTags ? (
              <Command.Group heading="Tags" className="cmdk-group">
                <div className="cmdk-empty">
                  <Hash size={14} /> Tag search is not available yet.
                </div>
              </Command.Group>
            ) : null}

            {showCommands ? (
              <Command.Group heading="Commands" className="cmdk-group">
                {commandItems.map((item) => {
                  const Icon = commandIcon(item.icon)
                  return (
                    <Command.Item
                      key={item.id}
                      value={`command:${item.title}`}
                      keywords={item.aliases}
                      disabled={item.id === 'folder.new' && !canWriteFolders}
                      title={
                        item.id === 'folder.new' && !canWriteFolders
                          ? 'You can view this space but not change it'
                          : undefined
                      }
                      onSelect={() => {
                        onOpenChange(false)
                        // Let the palette close (and give focus back) before the command runs.
                        setTimeout(() => run(item.id), 0)
                      }}
                      className="cmdk-item"
                    >
                      <Icon size={16} />
                      <span className="cmdk-item-label">{item.title}</span>
                      {item.shortcut ? <span className="cmdk-item-meta">{shortcutLabel(item.id)}</span> : null}
                    </Command.Item>
                  )
                })}
              </Command.Group>
            ) : null}

            {showFolders ? (
              <Command.Group heading="Folders" className="cmdk-group">
                {visibleFolders.map((folder) => (
                  <Command.Item
                    key={folder.folderId}
                    value={`folder:${folder.name} ${folder.folderId}`}
                    onSelect={() => {
                      onOpenChange(false)
                      onSelectFolder(folder.folderId)
                    }}
                    className={`cmdk-item ${folder.folderId === selectedFolderId ? 'cmdk-item-active' : ''}`}
                  >
                    <Folder size={16} />
                    <span className="cmdk-item-label">{folder.name || 'Untitled'}</span>
                  </Command.Item>
                ))}
              </Command.Group>
            ) : null}

            {showNotes ? (
              <Command.Group heading="Notes" className="cmdk-group">
                {visibleNotes.map((note) => {
                  const parent = folderMap.get(note.folderId)
                  return (
                    <Command.Item
                      key={note.noteId}
                      value={`note:${note.name} ${note.noteId}`}
                      onSelect={() => {
                        onOpenChange(false)
                        onSelectNote(note.noteId)
                      }}
                      className={`cmdk-item ${note.noteId === selectedNoteId ? 'cmdk-item-active' : ''}`}
                    >
                      <FileText size={16} />
                      <span className="cmdk-item-label">{note.name || 'Untitled'}</span>
                      <span className="cmdk-item-meta">{parent ? parent.name : formatTime(note.updatedAt)}</span>
                    </Command.Item>
                  )
                })}
              </Command.Group>
            ) : null}
          </>
        )}
      </Command.List>
      <div className="cmdk-footer">
        <div className="cmdk-hint">
          {mode === 'note'
            ? 'Quick switcher: jump to a note'
            : mode === 'search'
              ? 'Full-text search in this space'
              : 'Use / for folders, # for tags'}
        </div>
      </div>
    </Command.Dialog>
  )
}
