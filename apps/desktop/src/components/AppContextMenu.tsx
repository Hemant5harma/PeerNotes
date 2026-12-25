import * as ContextMenu from '@radix-ui/react-context-menu'
import {
  Pencil,
  Trash2,
  Pin,
  FilePlus,
  FolderPlus,
  FolderInput,
  ExternalLink,
  Columns2,
  LogOut,
  Users
} from 'lucide-react'
import React from 'react'
import { PrivacyItem } from '../screens/ai/Privacy'

const ContextMenuContent = ({ children }: { children: React.ReactNode }) => (
  <ContextMenu.Portal>
    <ContextMenu.Content className="context-menu-content" alignOffset={2}>
      {children}
    </ContextMenu.Content>
  </ContextMenu.Portal>
)

const ContextMenuItem = ({
  children,
  onSelect,
  disabled,
  destructive,
  title
}: {
  children: React.ReactNode
  onSelect?: () => void
  disabled?: boolean
  destructive?: boolean
  title?: string
}) => (
  <ContextMenu.Item
    className={`context-menu-item ${destructive ? 'context-menu-item-danger' : ''}`}
    onSelect={onSelect}
    disabled={disabled}
    title={title}
  >
    {children}
  </ContextMenu.Item>
)

export function FolderContextMenu({
  folder,
  children,
  onRename,
  onDelete,
  onNewNote,
  onNewFolder,
  canWrite
}: {
  children: React.ReactNode
  onRename: () => void
  onDelete: () => void
  folder: { folderId: string; parentId: string | null }
  onNewNote: () => void
  onNewFolder: () => void
  canWrite: boolean
}) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenuContent>
        <ContextMenuItem
          onSelect={onRename}
          disabled={!canWrite}
          title={!canWrite ? 'You can view this space but not change it' : undefined}
        >
          <Pencil size={14} /> Rename
        </ContextMenuItem>
        <ContextMenu.Separator className="context-menu-separator" />
        <ContextMenuItem
          onSelect={onNewNote}
          disabled={!canWrite}
          title={!canWrite ? 'You can view this space but not change it' : undefined}
        >
          <FilePlus size={14} /> New note here
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={onNewFolder}
          disabled={!canWrite}
          title={!canWrite ? 'You can view this space but not change it' : undefined}
        >
          <FolderPlus size={14} /> New folder inside
        </ContextMenuItem>
        <PrivacyItem kind="folder" id={folder.folderId} parent={folder.parentId} />
        <ContextMenu.Separator className="context-menu-separator" />
        <ContextMenuItem
          onSelect={onDelete}
          destructive
          disabled={!canWrite}
          title={!canWrite ? 'You can view this space but not change it' : undefined}
        >
          <Trash2 size={14} /> Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu.Root>
  )
}

export function SpaceContextMenu({
  children,
  isOwner,
  onShare,
  onLeave,
  onDelete
}: {
  children: React.ReactNode
  isOwner: boolean
  onShare: () => void
  onLeave: () => void
  onDelete: () => void
}) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onShare}>
          <Users size={14} /> Share & members
        </ContextMenuItem>
        {isOwner ? (
          <ContextMenuItem onSelect={onDelete} destructive>
            <Trash2 size={14} /> Delete space
          </ContextMenuItem>
        ) : (
          <ContextMenuItem onSelect={onLeave}>
            <LogOut size={14} /> Leave space
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu.Root>
  )
}

export function NoteContextMenu({
  note,
  children,
  pinned,
  onRename,
  onDelete,
  onPin,
  onMove,
  onOpenInNewTab,
  onOpenToSide,
  canWrite
}: {
  children: React.ReactNode
  note: { noteId: string; folderId: string }
  pinned: boolean
  onRename: () => void
  onDelete: () => void
  onPin: () => void
  onMove?: () => void
  onOpenInNewTab: () => void
  /** Omitted for the note already open on the left. */
  onOpenToSide?: () => void
  canWrite: boolean
}) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onOpenInNewTab}>
          <ExternalLink size={14} /> Open in new tab
        </ContextMenuItem>
        <ContextMenuItem onSelect={onOpenToSide} disabled={!onOpenToSide}>
          <Columns2 size={14} /> Open to the side
        </ContextMenuItem>
        <ContextMenu.Separator className="context-menu-separator" />
        <ContextMenuItem
          onSelect={onRename}
          disabled={!canWrite}
          title={!canWrite ? 'You can view this space but not change it' : undefined}
        >
          <Pencil size={14} /> Rename
        </ContextMenuItem>
        <PrivacyItem kind="note" id={note.noteId} parent={note.folderId} />
        <ContextMenuItem onSelect={onPin}>
          <Pin size={14} /> {pinned ? 'Unpin' : 'Pin'}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={onMove}
          disabled={!canWrite}
          title={!canWrite ? 'You can view this space but not change it' : undefined}
        >
          <FolderInput size={14} /> Move to…
        </ContextMenuItem>
        <ContextMenu.Separator className="context-menu-separator" />
        <ContextMenuItem
          onSelect={onDelete}
          destructive
          disabled={!canWrite}
          title={!canWrite ? 'You can view this space but not change it' : undefined}
        >
          <Trash2 size={14} /> Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu.Root>
  )
}
