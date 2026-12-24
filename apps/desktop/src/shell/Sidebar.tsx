import * as Tooltip from '@radix-ui/react-tooltip'
import React from 'react'
import {
  ChevronRight,
  CircleUser,
  FolderIcon,
  Laptop,
  LogIn,
  PanelLeftClose,
  Settings,
  X,
  LockKeyhole,
  Users
} from 'lucide-react'
import { run, shortcutLabel } from '../commands'
import { buildTree, isSelfOrDescendant, type TreeNode } from '../folderTree'
import { commandIcon } from '../command-icons'
import { PrivacyIcon } from '../screens/ai/Privacy'
import { FolderContextMenu, SpaceContextMenu } from '../components/AppContextMenu'
import { Folder, Space } from '../types'
import { DragPayload, DropTarget } from './types'

export interface SidebarProps {
  view: 'full' | 'notes'
  spaces: Space[]
  selectedSpaceId: string | null
  folderLoadError: boolean
  /** Folders for the selected space have not arrived yet. */
  foldersLoading: boolean
  onRetryFolders: () => void
  folders: Folder[]
  selectedFolderId: string | null
  writable: boolean
  collapsedFolders: Set<string>
  /** Overlay mode (narrow window): header shows a Close button. */
  overlay: boolean
  onOverlayClose: () => void
  onSelectSpace: (spaceId: string) => void
  onLeaveSpace: (space: Space) => void
  onDeleteSpace: (space: Space) => void
  onShareSpace: (space: Space) => void
  accountPersonId?: string
  onSelectFolder: (folderId: string) => void
  onToggleFolderCollapsed: (folderId: string) => void
  onRenameFolder: (folder: Folder) => void
  onDeleteFolder: (folder: Folder) => void
  onNewNoteIn: (folderId: string) => void
  onNewFolderIn: (parentId: string | null) => void
  onSettings: () => void
  onDevices: () => void
  accountName?: string | null
  /** The rendered Notes section, built by the parent from <NoteList />. */
  notesSlot: React.ReactNode
  dragPayload: DragPayload
  dropTarget: DropTarget
  onFolderDragStart: (folderId: string) => void
  onDragEnd: () => void
  onFolderDragOver: (e: React.DragEvent, folderId: string) => void
  onFolderDragLeave: (e: React.DragEvent, folderId: string) => void
  onFolderDrop: (e: React.DragEvent, folderId: string) => void
  onRootDragOver: (e: React.DragEvent) => void
  onRootDrop: (e: React.DragEvent) => void
}

export function Sidebar({
  view,
  spaces,
  selectedSpaceId,
  folders,
  folderLoadError,
  foldersLoading,
  onRetryFolders,
  selectedFolderId,
  writable,
  collapsedFolders,
  overlay,
  onOverlayClose,
  onSelectSpace,
  onLeaveSpace,
  onDeleteSpace,
  onShareSpace,
  accountPersonId,
  onSelectFolder,
  onToggleFolderCollapsed,
  onRenameFolder,
  onDeleteFolder,
  onNewNoteIn,
  onNewFolderIn,
  onSettings,
  onDevices,
  accountName,
  notesSlot,
  dragPayload,
  dropTarget,
  onFolderDragStart,
  onDragEnd,
  onFolderDragOver,
  onFolderDragLeave,
  onFolderDrop,
  onRootDragOver,
  onRootDrop
}: SidebarProps): React.JSX.Element {
  const selectedSpace = spaces.find((s) => s.spaceId === selectedSpaceId) ?? null
  const folderTree = React.useMemo(() => buildTree(folders), [folders])

  const [focusedId, setFocusedId] = React.useState<string | null>(null)
  const rows = React.useRef(new Map<string, HTMLDivElement>())
  const byId = React.useMemo(() => new Map(folders.map((f) => [f.folderId, f])), [folders])
  // Spaces and Folders can be folded away to give Notes the room; remembered across restarts.
  const [closedSections, setClosedSections] = React.useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('peernotes.sidebarClosedSections') ?? '[]') as string[])
    } catch {
      return new Set()
    }
  })
  const toggleSection = (id: 'spaces' | 'folders') =>
    setClosedSections((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      try {
        localStorage.setItem('peernotes.sidebarClosedSections', JSON.stringify([...next]))
      } catch {
        /* Storage can be unavailable. */
      }
      return next
    })
  const spacesOpen = !closedSections.has('spaces')
  const foldersOpen = !closedSections.has('folders')
  const visibleSpaces = spacesOpen ? spaces : spaces.filter((s) => s.spaceId === selectedSpaceId)

  // With long lists, keep the selected space and folder in view (e.g. after search or a tab switch).
  const spaceList = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    spaceList.current?.querySelector('.sidebar-space-row.selected')?.scrollIntoView({ block: 'nearest' })
  }, [selectedSpaceId, spaces.length, spacesOpen])
  React.useEffect(() => {
    if (selectedFolderId) rows.current.get(selectedFolderId)?.scrollIntoView({ block: 'nearest' })
  }, [selectedFolderId, collapsedFolders, folders.length, foldersOpen])

  // Folded Folders still shows the open folder, like folded Spaces shows the open space.
  const shownTree = React.useMemo(() => {
    if (foldersOpen) return folderTree
    const folder = selectedFolderId ? byId.get(selectedFolderId) : undefined
    return folder ? [{ folder, children: [] }] : []
  }, [foldersOpen, folderTree, byId, selectedFolderId])
  const visible = React.useMemo(() => {
    const result: TreeNode[] = []
    const visit = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        result.push(node)
        if (!collapsedFolders.has(node.folder.folderId)) visit(node.children)
      }
    }
    visit(shownTree)
    return result
  }, [shownTree, collapsedFolders])
  const tabStop = visible.some((n) => n.folder.folderId === focusedId)
    ? focusedId
    : (visible.find((n) => n.folder.folderId === selectedFolderId)?.folder.folderId ?? visible[0]?.folder.folderId)

  function onTreeKey(e: React.KeyboardEvent, node: TreeNode) {
    const id = node.folder.folderId
    const index = visible.findIndex((n) => n.folder.folderId === id)
    const focus = (target: string | undefined | null) => {
      if (target) {
        setFocusedId(target)
        rows.current.get(target)?.focus()
      }
    }
    switch (e.key) {
      case 'ArrowDown':
        focus(visible[Math.min(index + 1, visible.length - 1)]?.folder.folderId)
        break
      case 'ArrowUp':
        focus(visible[Math.max(0, index - 1)]?.folder.folderId)
        break
      case 'Home':
        focus(visible[0]?.folder.folderId)
        break
      case 'End':
        focus(visible[visible.length - 1]?.folder.folderId)
        break
      case 'ArrowRight':
        if (node.children.length > 0) {
          if (collapsedFolders.has(id)) onToggleFolderCollapsed(id)
          else focus(node.children[0].folder.folderId)
        }
        break
      case 'ArrowLeft':
        if (node.children.length > 0 && !collapsedFolders.has(id)) onToggleFolderCollapsed(id)
        else focus(node.folder.parentId)
        break
      case 'Enter':
      case ' ':
        onSelectFolder(id)
        break
      case 'F2':
        if (writable) onRenameFolder(node.folder)
        break
      case 'Delete':
        if (writable) onDeleteFolder(node.folder)
        break
      default:
        return
    }
    e.preventDefault()
    e.stopPropagation()
  }

  const SearchIcon = commandIcon('search')
  const PlusIcon = commandIcon('plus')
  const FolderPlusIcon = commandIcon('folder-plus')

  const actions = {
    collapsed: collapsedFolders,
    tabStop,
    rows,
    onFocus: setFocusedId,
    onKeyDown: onTreeKey,
    blocked: (id: string) =>
      !writable || (dragPayload?.kind === 'folder' && isSelfOrDescendant(dragPayload.folderId, id, byId)),
    onToggle: onToggleFolderCollapsed,
    onRename: onRenameFolder,
    onDelete: onDeleteFolder,
    onNewNote: onNewNoteIn,
    onNewFolder: onNewFolderIn,
    dragPayload,
    dropTarget,
    onDragStart: onFolderDragStart,
    onDragEnd,
    onDragOver: onFolderDragOver,
    onDragLeave: onFolderDragLeave,
    onDrop: onFolderDrop
  }

  return (
    <aside className="sidebar" aria-label="Sidebar" tabIndex={-1}>
      <div className="sidebar-header">
        <span className="sidebar-header-title">PeerNotes</span>
        <div className="sidebar-header-actions">
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                className="button-ghost sidebar-header-button"
                onClick={() => run('search.full')}
                disabled={!selectedSpace}
                aria-label="Search all notes"
              >
                <SearchIcon size={16} />
              </button>
            </Tooltip.Trigger>
            <Tooltip.Content className="tooltip-content" side="bottom">
              Search all notes <span className="tooltip-shortcut">{shortcutLabel('search.full')}</span>
            </Tooltip.Content>
          </Tooltip.Root>

          {overlay ? (
            <button
              className="button-ghost sidebar-header-button"
              onClick={onOverlayClose}
              aria-label="Close sidebar"
              title="Close sidebar"
            >
              <X size={16} />
            </button>
          ) : (
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <button
                  className="button-ghost sidebar-header-button"
                  onClick={() => run('sidebar.toggle')}
                  aria-label="Collapse sidebar"
                >
                  <PanelLeftClose size={16} />
                </button>
              </Tooltip.Trigger>
              <Tooltip.Content className="tooltip-content" side="bottom">
                Collapse sidebar
              </Tooltip.Content>
            </Tooltip.Root>
          )}
        </div>
      </div>

      {view === 'full' ? (
        <>
          <div className="sidebar-section sidebar-spaces-section">
            <div className="sidebar-section-header">
              <SectionToggle
                label="Spaces"
                count={spaces.length}
                open={spacesOpen}
                onToggle={() => toggleSection('spaces')}
              />
              <div className="sidebar-section-actions">
                <button
                  className="button-ghost sidebar-section-action"
                  onClick={() => run('space.join')}
                  title="Join a space with an invite link"
                  aria-label="Join a space"
                >
                  <LogIn size={14} />
                </button>
                <button
                  className="button-ghost sidebar-section-action"
                  onClick={() => run('space.new')}
                  title="New space"
                  aria-label="New space"
                >
                  <PlusIcon size={14} />
                </button>
              </div>
            </div>
            <div className="sidebar-space-list" ref={spaceList}>
              {spaces.length === 0 ? (
                <EmptyStateSmall
                  message="No spaces yet."
                  action={{ label: 'New space', onClick: () => run('space.new') }}
                />
              ) : (
                visibleSpaces.map((space) => (
                  <SpaceRow
                    key={space.spaceId}
                    space={space}
                    selected={space.spaceId === selectedSpaceId}
                    onClick={() => onSelectSpace(space.spaceId)}
                    onLeave={() => onLeaveSpace(space)}
                    onDelete={() => onDeleteSpace(space)}
                    onShare={() => onShareSpace(space)}
                    isOwner={!!accountPersonId && space.person === accountPersonId}
                  />
                ))
              )}
            </div>
          </div>

          <div className="sidebar-section sidebar-folders-section">
            <div className="sidebar-section-header">
              <SectionToggle
                label="Folders"
                count={selectedSpace && !foldersLoading ? folders.filter((f) => !f.deleted).length : null}
                open={foldersOpen}
                onToggle={() => toggleSection('folders')}
              />
              <span
                title={
                  !selectedSpace
                    ? 'Select a space first'
                    : !writable
                      ? 'You can view this space but not change it'
                      : 'New top-level folder'
                }
              >
                <button
                  className="button-ghost sidebar-section-action"
                  onClick={() => run('folder.new')}
                  disabled={!selectedSpace || !writable}
                  aria-label="New folder"
                >
                  <FolderPlusIcon size={14} />
                </button>
              </span>
            </div>
            {folderLoadError ? (
              <div className="sidebar-section-empty" role="status">
                Couldn't load folders.{' '}
                <button className="button-ghost" onClick={onRetryFolders}>
                  Retry
                </button>
              </div>
            ) : null}
            {!foldersOpen && shownTree.length === 0 ? null : selectedSpace === null ? (
              <div className="sidebar-section-empty">
                {spaces.length === 0 ? 'Create a space to see folders.' : 'Select a space to see its folders.'}
              </div>
            ) : foldersLoading ? (
              <div className="sidebar-section-empty" role="status">
                Loading folders…
              </div>
            ) : folderLoadError && folders.length === 0 ? null : folders.filter((f) => !f.deleted).length === 0 ? (
              <EmptyStateSmall
                message="No folders yet."
                action={writable ? { label: 'New folder', onClick: () => run('folder.new') } : undefined}
              />
            ) : (
              <div
                className={`folder-tree ${dropTarget?.kind === 'root' ? 'folder-tree-drop-root' : ''}`}
                role="tree"
                aria-label="Folders"
                onDragOver={onRootDragOver}
                onDrop={onRootDrop}
              >
                {renderFolderTree(shownTree, selectedFolderId, onSelectFolder, writable, actions)}
              </div>
            )}
          </div>
        </>
      ) : null}

      <div className="sidebar-section sidebar-notes-section">{notesSlot}</div>

      {/* One row: account on the left, Devices and Settings as icons, so Notes keeps the height. */}
      <div className="sidebar-footer">
        <button className="sidebar-footer-item sidebar-footer-profile" onClick={() => run('profile.open')}>
          <CircleUser size={16} />
          <span className="sidebar-footer-name" title={accountName || 'Profile'}>
            {accountName || 'Profile'}
          </span>
        </button>
        <button
          className="button-ghost sidebar-section-action sidebar-footer-icon"
          onClick={onDevices}
          aria-label="Devices"
          title="Devices"
        >
          <Laptop size={16} />
        </button>
        <button
          className="button-ghost sidebar-section-action sidebar-footer-icon"
          onClick={onSettings}
          aria-label="Settings"
          title="Settings"
        >
          <Settings size={16} />
        </button>
      </div>
    </aside>
  )
}

function SpaceRow({
  space,
  selected,
  onClick,
  onLeave,
  onDelete,
  onShare,
  isOwner
}: {
  space: Space
  selected: boolean
  onClick: () => void
  onLeave: () => void
  onDelete: () => void
  onShare: () => void
  isOwner: boolean
}) {
  const description =
    space.kind === 'personal'
      ? 'Private \u00b7 only your devices'
      : space.memberCount == null
        ? 'Shared'
        : `Shared \u00b7 ${space.memberCount} ${space.memberCount === 1 ? 'person' : 'people'}`
  const role =
    space.kind !== 'personal' && space.role
      ? isOwner
        ? 'Owner'
        : { admin: 'Admin', editor: 'Editor', viewer: 'Viewer' }[space.role]
      : null
  // One line per space so long lists stay short; the details are in the tooltip.
  const row = (
    <button
      className={`sidebar-space-row ${selected ? 'selected' : ''}`}
      onClick={onClick}
      aria-pressed={selected}
      aria-description={role ? `${description}, ${role}` : description}
      title={`${space.name}\n${description}${role ? ` \u00b7 ${role}` : ''}`}
    >
      {space.kind === 'personal' ? (
        <LockKeyhole size={14} aria-hidden="true" className="sidebar-space-icon" />
      ) : (
        <Users size={14} aria-hidden="true" className="sidebar-space-icon" />
      )}
      <span className="sidebar-space-name">{space.name}</span>
      {/* Editor is the usual role: only the others get a label, leaving room for the name. */}
      {role && role !== 'Editor' ? <span className="sidebar-role-pill">{role}</span> : null}
    </button>
  )
  // Personal space cannot be left or deleted; no context menu for it.
  if (space.kind === 'personal') return row
  return (
    <SpaceContextMenu isOwner={isOwner} onShare={onShare} onLeave={onLeave} onDelete={onDelete}>
      <div className="sidebar-space-entry">
        {row}
        {selected ? (
          <div className="sidebar-space-actions">
            <button
              className="button-ghost sidebar-section-action"
              title="Share & members"
              aria-label="Share & members"
              onClick={onShare}
            >
              <UserPlusIcon size={14} />
            </button>
          </div>
        ) : null}
      </div>
    </SpaceContextMenu>
  )
}

const UserPlusIcon = commandIcon('user-plus')

function SectionToggle({
  label,
  count,
  open,
  onToggle
}: {
  label: string
  count: number | null
  open: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      className="sidebar-section-toggle"
      aria-expanded={open}
      onClick={onToggle}
      title={open ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
    >
      <ChevronRight size={12} className={`sidebar-chevron ${open ? 'open' : ''}`} aria-hidden="true" />
      <span>{label}</span>
      {count != null && count > 0 ? <span className="notes-count">{count}</span> : null}
    </button>
  )
}

function EmptyStateSmall({ message, action }: { message: string; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="sidebar-empty">
      <span>{message}</span>
      {action ? (
        <button className="button-ghost sidebar-empty-action" onClick={action.onClick}>
          {action.label}
        </button>
      ) : null}
    </div>
  )
}

function renderFolderTree(
  nodes: TreeNode[],
  selectedFolderId: string | null,
  onSelect: (folderId: string) => void,
  canWrite: boolean,
  actions: {
    collapsed: Set<string>
    tabStop: string | null | undefined
    rows: React.RefObject<Map<string, HTMLDivElement>>
    onFocus: (id: string) => void
    onKeyDown: (e: React.KeyboardEvent, node: TreeNode) => void
    blocked: (id: string) => boolean
    onToggle: (folderId: string) => void
    onRename: (folder: Folder) => void
    onDelete: (folder: Folder) => void
    onNewNote: (folderId: string) => void
    onNewFolder: (parentId: string | null) => void
    dragPayload: DragPayload
    dropTarget: DropTarget
    onDragStart: (folderId: string) => void
    onDragEnd: () => void
    onDragOver: (e: React.DragEvent, folderId: string) => void
    onDragLeave: (e: React.DragEvent, folderId: string) => void
    onDrop: (e: React.DragEvent, folderId: string) => void
  },
  depth = 0
) {
  return nodes.map((node, index) => {
    const folderId = node.folder.folderId
    const hasChildren = node.children.length > 0
    const open = hasChildren && !actions.collapsed.has(folderId)
    const isDropTarget = actions.dropTarget?.kind === 'folder' && actions.dropTarget.folderId === folderId
    const isDraggingSelf = actions.dragPayload?.kind === 'folder' && actions.dragPayload.folderId === folderId
    return (
      <React.Fragment key={folderId}>
        <FolderContextMenu
          folder={node.folder}
          canWrite={canWrite}
          onRename={() => actions.onRename(node.folder)}
          onDelete={() => actions.onDelete(node.folder)}
          onNewNote={() => actions.onNewNote(folderId)}
          onNewFolder={() => actions.onNewFolder(folderId)}
        >
          <div
            className={`folder-item ${folderId === selectedFolderId ? 'selected' : ''} ${isDropTarget ? 'drop-target' : ''} ${isDraggingSelf ? 'dragging' : ''}`}
            ref={(element) => {
              if (element) actions.rows.current.set(folderId, element)
              else actions.rows.current.delete(folderId)
            }}
            style={{
              paddingLeft: `${10 + depth * 16}px`,
              cursor: actions.dragPayload && actions.blocked(folderId) ? 'not-allowed' : undefined
            }}
            title={canWrite ? node.folder.name : `${node.folder.name}\nYou can view this space but not change it`}
            role="treeitem"
            aria-label={node.folder.name}
            aria-level={depth + 1}
            aria-posinset={index + 1}
            aria-setsize={nodes.length}
            aria-selected={folderId === selectedFolderId}
            aria-expanded={hasChildren ? open : undefined}
            tabIndex={folderId === actions.tabStop ? 0 : -1}
            onFocus={() => actions.onFocus(folderId)}
            draggable={canWrite}
            onDragStart={(e) => {
              if (!canWrite) return
              e.dataTransfer.setData('text/plain', folderId)
              e.dataTransfer.effectAllowed = 'move'
              e.stopPropagation()
              actions.onDragStart(folderId)
            }}
            onDragEnd={actions.onDragEnd}
            onDragOver={(e) => actions.onDragOver(e, folderId)}
            onDragLeave={(e) => actions.onDragLeave(e, folderId)}
            onDrop={(e) => actions.onDrop(e, folderId)}
            onClick={() => {
              onSelect(folderId)
            }}
            onKeyDown={(e) => actions.onKeyDown(e, node)}
          >
            {hasChildren ? (
              <button
                type="button"
                className="folder-toggle"
                aria-label={open ? 'Collapse folder' : 'Expand folder'}
                tabIndex={-1}
                onClick={(e) => {
                  // Only expand/collapse; don't also open the folder.
                  e.stopPropagation()
                  actions.onToggle(folderId)
                }}
              >
                <ChevronRight size={14} className={`sidebar-chevron ${open ? 'open' : ''}`} />
              </button>
            ) : (
              <span className="folder-toggle-spacer" aria-hidden="true" />
            )}
            <FolderIcon size={14} className="folder-icon folder-icon-solid" />
            <span className="folder-name">{node.folder.name}</span>
            <PrivacyIcon kind="folder" id={folderId} parent={node.folder.parentId} />
          </div>
        </FolderContextMenu>
        {open ? renderFolderTree(node.children, selectedFolderId, onSelect, canWrite, actions, depth + 1) : null}
      </React.Fragment>
    )
  })
}
