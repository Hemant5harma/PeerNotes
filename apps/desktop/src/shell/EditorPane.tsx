// Desktop editor column: title input, mode toggle, note menu and
// the note editor, or the empty state when no note is open.

import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import React from 'react'
import { ArrowLeft, BookOpen, MoreHorizontal, PanelRight, Pencil, Check, Search, X } from 'lucide-react'
import { run } from '../commands'
import { useSetting } from '../settings-runtime'
import { commandIcon } from '../command-icons'
import { NoteEditor, type NoteEditorHandle, type NoteWritingStats } from '../components/NoteEditor'
import { EmptyState } from './EmptyState'
import { isHandwritten } from '@peernotes/shared/ink'
import { InkReader } from '../components/InkReader'
import { FormatToolbar } from './FormatToolbar'
import type { EditorContext } from '@peernotes/editor'
import { spaceAccessMessage, type SpaceAccess } from '@peernotes/shared/space-access'
import type { EditorMode } from './types'
import type { Folder, Note } from '../types'

// Registry icons so the glyphs match the palette, menus and tooltips.
const PinIcon = commandIcon('pin')
const MoveIcon = commandIcon('folder-input')
const HistoryIcon = commandIcon('archive-restore')
const ExportIcon = commandIcon('share-2')
const DeleteIcon = commandIcon('trash-2')
const CodeIcon = commandIcon('code')

export interface EditorPaneProps {
  note: Note | null
  aiWriting?: React.ReactNode
  title: string
  titleInputRef: React.RefObject<HTMLInputElement | null>
  focusTitle: boolean
  focusEditor?: boolean
  onTitleChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  onTitleBlur: () => void
  onTitleKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void
  editorRef: React.RefObject<NoteEditorHandle | null>
  mode: EditorMode
  onMode: (mode: EditorMode) => void
  onToggleMode: () => void
  writable: boolean
  access?: SpaceAccess
  pinned: boolean
  errorMsg: string | null
  /** Narrow viewport: show a Back button that returns to the list. */
  showBack: boolean
  onBack: () => void
  hasSpace: boolean
  hasFolder: boolean
  /** Where the note lives, outermost folder first; null while the sidebar shows it. */
  location: { space: string; folders: Folder[] } | null
  onOpenFolder: (folderId: string) => void
  onBodyUpdate: (updateB64: string, noteId: string, spaceId?: string) => void
  onOpenWikilink: (target: string) => void
  onOpenLink: (href: string) => void
  getNoteTitles?: () => Promise<string[]> | string[]
  spaceId?: string | null
  infoActive?: boolean
  onToggleInfo: () => void
  onContext?: (ctx: EditorContext) => void
  onWritingStats?: (stats: NoteWritingStats) => void
  onRunCommand?: (command: string, arg?: string) => void
  onImageError?: (error: unknown) => void
  showToolbar: boolean
  context?: EditorContext | null
  displayName?: string
  personId?: string
  /** This pane answers the window-wide find keys. */
  shortcuts: boolean
  /** Right-hand pane of split view: show a Close button. */
  onClose?: () => void
}

/** Space › folder › folder. Long names shrink; the note's own folder shrinks last. */
function NotePath({
  space,
  folders,
  onOpenFolder
}: {
  space: string
  folders: Folder[]
  onOpenFolder: (folderId: string) => void
}) {
  return (
    <nav className="note-path" aria-label="Note location">
      <span className="note-path-item" title={space}>
        {space}
      </span>
      {folders.map((folder) => (
        <React.Fragment key={folder.folderId}>
          <span aria-hidden="true">›</span>
          <button
            type="button"
            className="note-path-item note-path-folder"
            title={folder.name}
            onClick={() => onOpenFolder(folder.folderId)}
          >
            {folder.name}
          </button>
        </React.Fragment>
      ))}
    </nav>
  )
}

export function EditorPane({
  note,
  aiWriting,
  title,
  titleInputRef,
  focusTitle,
  focusEditor = !focusTitle,
  onTitleChange,
  onTitleBlur,
  onTitleKeyDown,
  editorRef,
  mode,
  onMode,
  onToggleMode,
  writable,
  access,
  pinned,
  errorMsg,
  showBack,
  onBack,
  hasSpace,
  hasFolder,
  location,
  onOpenFolder,
  onBodyUpdate,
  onOpenWikilink,
  onOpenLink,
  getNoteTitles,
  spaceId,
  infoActive,
  onToggleInfo,
  onContext,
  onWritingStats,
  onRunCommand,
  onImageError,
  showToolbar,
  context,
  displayName,
  personId,
  shortcuts,
  onClose
}: EditorPaneProps) {
  const [spellCheck] = useSetting<boolean>('editor.spellCheck')
  const ink = note && isHandwritten(note.body)
  return (
    <div className="editor-column" role="region" aria-label={onClose ? 'Side editor' : 'Editor'} tabIndex={-1}>
      {errorMsg ? <div className="editor-banner error">{errorMsg}</div> : null}
      {hasSpace && !writable ? (
        <div className="editor-banner warning" role="status">
          {spaceAccessMessage(access)}
        </div>
      ) : null}

      {note ? (
        <>
          {location ? <NotePath {...location} onOpenFolder={onOpenFolder} /> : null}
          <div className="editor-header">
            {showBack ? (
              <button
                className="button-ghost toolbar-button editor-back"
                onClick={onBack}
                aria-label="Back to note list"
              >
                <ArrowLeft size={16} />
              </button>
            ) : null}
            <input
              ref={titleInputRef}
              className="editor-title-input"
              spellCheck={spellCheck === true}
              placeholder="Title"
              value={title}
              onChange={onTitleChange}
              onBlur={onTitleBlur}
              onKeyDown={onTitleKeyDown}
              readOnly={!writable || !!ink}
            />
            {!ink && (
              <button
                className="button-ghost toolbar-button editor-mode-toggle"
                aria-label={mode === 'reading' ? 'Edit' : 'Read'}
                title={mode === 'reading' ? 'Edit' : 'Read'}
                onClick={onToggleMode}
              >
                {mode === 'reading' ? <Pencil size={16} /> : <BookOpen size={16} />}
              </button>
            )}
            {writable && !ink ? aiWriting : null}
            <button
              className={`button-ghost toolbar-button ${infoActive ? 'active' : ''}`}
              aria-label="Note info"
              aria-pressed={infoActive}
              title="About this note"
              onClick={onToggleInfo}
            >
              <PanelRight size={16} />
            </button>
            <button
              className="button-ghost toolbar-button"
              aria-label="Share or export note"
              title="Share or export note"
              onClick={() => run('note.export')}
            >
              <ExportIcon size={16} />
            </button>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button className="button-ghost toolbar-button" aria-label="Note actions">
                  <MoreHorizontal size={16} />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="menu-content" align="end" sideOffset={6}>
                  {!ink && mode !== 'reading' ? (
                    <>
                      <DropdownMenu.CheckboxItem
                        className="menu-item"
                        checked={mode === 'source'}
                        disabled={!writable}
                        onCheckedChange={() => onMode(mode === 'source' ? 'live' : 'source')}
                      >
                        <DropdownMenu.ItemIndicator className="menu-item-indicator">
                          <Check size={14} />
                        </DropdownMenu.ItemIndicator>
                        <CodeIcon size={14} /> Source mode
                      </DropdownMenu.CheckboxItem>
                      <DropdownMenu.Separator className="menu-separator" />
                    </>
                  ) : null}
                  {!ink && (
                    <DropdownMenu.Item
                      className="menu-item"
                      onSelect={() => requestAnimationFrame(() => editorRef.current?.openFind())}
                    >
                      <Search size={14} /> Find in note
                    </DropdownMenu.Item>
                  )}
                  <DropdownMenu.Item className="menu-item" onSelect={() => run('note.pin')} disabled={!writable}>
                    <PinIcon size={14} /> {pinned ? 'Unpin' : 'Pin'}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="menu-item" onSelect={() => run('note.move')} disabled={!writable}>
                    <MoveIcon size={14} /> Move to…
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="menu-item" onSelect={() => run('note.history')}>
                    <HistoryIcon size={14} /> History
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    className="menu-item"
                    onSelect={() => requestAnimationFrame(() => run('note.export'))}
                  >
                    <ExportIcon size={14} /> Share or export…
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="menu-separator" />
                  <DropdownMenu.Item
                    className="menu-item menu-item-danger"
                    onSelect={() => run('note.delete')}
                    disabled={!writable}
                  >
                    <DeleteIcon size={14} /> Delete
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            {onClose ? (
              <button
                className="button-ghost toolbar-button"
                aria-label="Close split view"
                title="Close split view"
                onClick={onClose}
              >
                <X size={16} />
              </button>
            ) : null}
          </div>
          {!ink && showToolbar && writable && mode !== 'reading' && onRunCommand && onImageError ? (
            <FormatToolbar
              context={context ?? null}
              onCommand={onRunCommand}
              onPickImage={() => {
                const target = editorRef.current
                return (file) => {
                  const editor = editorRef.current
                  if (target && editor && editor.spaceId === target.spaceId && editor.noteId === target.noteId) {
                    void editor.insertImage(file).catch(onImageError)
                  }
                }
              }}
            />
          ) : null}
          <div className="editor-body">
            {ink ? (
              <InkReader key={note.noteId} body={note.body} spaceId={spaceId ?? ''} noteId={note.noteId} />
            ) : (
              <NoteEditor
                key={`${spaceId}:${note.noteId}`}
                noteId={note.noteId}
                ref={editorRef}
                title={title}
                titleInputRef={titleInputRef}
                focusOnMount={focusEditor}
                shortcuts={shortcuts}
                initialText={note.body}
                initialState={note.ydoc}
                onChange={onBodyUpdate}
                mode={mode}
                disabled={!writable}
                onOpenWikilink={onOpenWikilink}
                onOpenLink={onOpenLink}
                getNoteTitles={getNoteTitles}
                spaceId={spaceId ?? undefined}
                onContext={onContext}
                onWritingStats={onWritingStats}
                displayName={displayName}
                personId={personId}
              />
            )}
          </div>
        </>
      ) : !hasSpace ? (
        <EmptyState message="Select a space to see notes." />
      ) : writable ? (
        <EmptyState
          message="Pick a note, or start a new one."
          action={{ label: 'New note (Ctrl+N)', onClick: () => run('note.new') }}
        />
      ) : hasFolder ? (
        <EmptyState message="Select a note to read." />
      ) : (
        <EmptyState message="Select a folder to see notes." />
      )}
    </div>
  )
}
