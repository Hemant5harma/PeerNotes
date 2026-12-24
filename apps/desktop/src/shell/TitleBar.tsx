// Desktop title bar: back/forward navigation, tab strip, the
// command-palette search pill, Share and the app menu (View / spaces / settings).

import * as ContextMenu from '@radix-ui/react-context-menu'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as Tooltip from '@radix-ui/react-tooltip'
import React, { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, Check, MoreHorizontal, PanelLeft, Plus, Search, X } from 'lucide-react'
import { run, shortcutLabel, type CommandId } from '../commands'
import { commandIcon } from '../command-icons'
import type { LayoutMode } from './layout'
import type { PairAction } from './tabs'

// Registry icons so the glyphs match the palette, menus and tooltips.
const BackIcon = commandIcon('arrow-left')
const ForwardIcon = commandIcon('arrow-right')
const ViewIcon = commandIcon('layout-template')
const NewSpaceIcon = commandIcon('plus')
const JoinIcon = commandIcon('user-plus')
const MembersIcon = commandIcon('users')
const AttachmentsIcon = commandIcon('paperclip')
const SettingsIcon = commandIcon('settings')
const CloseIcon = commandIcon('x')
const SplitIcon = commandIcon('columns-2')
const NoteIcon = commandIcon('file-text')

export type TabAction = 'close' | 'closeOthers' | 'closeTabsRight' | 'openToSide' | PairAction

const pairActions = [
  { action: 'swap', label: 'Swap sides', Icon: ArrowLeftRight },
  { action: 'separate', label: 'Separate tabs', Icon: SplitIcon },
  { action: 'closeLeft', label: 'Close left note', Icon: CloseIcon },
  { action: 'closeRight', label: 'Close right note', Icon: CloseIcon }
] as const

export interface TabInfo {
  noteId: string
  title: string
  right?: { noteId: string; title: string }
}

/** View-menu layout value -> the command that switches to it. */
const LAYOUT_COMMANDS: Record<string, CommandId> = {
  three: 'layout.three',
  two: 'layout.two',
  focus: 'layout.focus'
}

export interface TitleBarProps {
  layout: LayoutMode
  splitOpen: boolean
  showExpand: boolean
  hasSpace: boolean
  canShare: boolean
  navBack: boolean
  navForward: boolean
  tabs: TabInfo[]
  activeTabId: string | null
  previewId: string | null
  onTabClick: (noteId: string) => void
  onTabPin: (noteId: string) => void
  onTabClose: (noteId: string) => void
  onTabContextMenu: (action: TabAction, noteId: string) => void
  onTabReorder: (fromIndex: number, toIndex: number) => void
  onTabDragStart: (noteId: string) => void
  onNewTab: () => void
}

export function TitleBar({
  layout,
  splitOpen,
  showExpand,
  hasSpace,
  canShare,
  navBack,
  navForward,
  tabs,
  activeTabId,
  previewId,
  onTabClick,
  onTabPin,
  onTabClose,
  onTabContextMenu,
  onTabReorder,
  onTabDragStart,
  onNewTab
}: TitleBarProps) {
  const stripRef = useRef<HTMLDivElement>(null)
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null)
  const searchRef = useRef<HTMLButtonElement>(null)
  const [searchCompact, setSearchCompact] = useState(false)

  // Below ~290px the pill can't fit its placeholder: show just icon + hint.
  useEffect(() => {
    const el = searchRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () => setSearchCompact(el.getBoundingClientRect().width < 290)
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Keep the active tab, or the focused half of a joined tab, in view, also when the window shrinks.
  useEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const show = (behavior: ScrollBehavior) =>
      strip.querySelector('.tab-half.focused')?.scrollIntoView({ behavior, block: 'nearest', inline: 'nearest' })
    show(
      document.documentElement.dataset.reduceMotion === 'on' ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth'
    )
    if (typeof ResizeObserver === 'undefined') return
    let width = strip.clientWidth
    const observer = new ResizeObserver(() => {
      if (strip.clientWidth === width) return
      width = strip.clientWidth
      show('instant')
    })
    observer.observe(strip)
    return () => observer.disconnect()
  }, [activeTabId])

  const handleWheel = (e: React.WheelEvent) => {
    if (!stripRef.current) return
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault()
      stripRef.current.scrollLeft += e.deltaY
    }
  }

  return (
    <header className="toolbar titlebar">
      <div className="toolbar-left">
        {showExpand ? (
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                className="button-ghost toolbar-button"
                onClick={() => run('sidebar.toggle')}
                aria-label="Show sidebar"
              >
                <PanelLeft size={16} />
              </button>
            </Tooltip.Trigger>
            <Tooltip.Content className="tooltip-content" side="bottom">
              Show sidebar <span className="tooltip-shortcut">{shortcutLabel('sidebar.toggle')}</span>
            </Tooltip.Content>
          </Tooltip.Root>
        ) : null}

        <div className="titlebar-nav">
          <button
            className="button-ghost toolbar-button"
            aria-label="Go back"
            onClick={() => run('nav.back')}
            disabled={!navBack}
          >
            <BackIcon size={16} />
          </button>
          <button
            className="button-ghost toolbar-button"
            aria-label="Go forward"
            onClick={() => run('nav.forward')}
            disabled={!navForward}
          >
            <ForwardIcon size={16} />
          </button>
        </div>
      </div>

      <div ref={stripRef} className="tab-strip" onWheel={handleWheel} role="group" aria-label="Open notes">
        {tabs.map((tab, index) => {
          const active = tab.noteId === activeTabId || tab.right?.noteId === activeTabId
          return (
            <TabItem
              key={tab.noteId}
              tab={tab}
              active={active}
              activeId={activeTabId}
              previewId={previewId}
              draggingOver={dragOverIndex === index}
              onActivate={onTabClick}
              onPin={onTabPin}
              onClose={onTabClose}
              onContextMenu={(action) => onTabContextMenu(action, tab.noteId)}
              onDragStart={(e) => {
                const half = (e.target as HTMLElement).closest<HTMLElement>('[data-tab-note-id]')
                e.dataTransfer.setData('application/x-peernotes-tab', String(index))
                onTabDragStart(half?.dataset.tabNoteId ?? tab.noteId)
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes('application/x-peernotes-tab')) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                setDragOverIndex(index)
              }}
              onDrop={(e) => {
                e.preventDefault()
                const from = parseInt(e.dataTransfer.getData('application/x-peernotes-tab'), 10)
                setDragOverIndex(null)
                if (!Number.isNaN(from) && from !== index) {
                  onTabReorder(from, index)
                }
              }}
              onDragEnd={() => setDragOverIndex(null)}
            />
          )
        })}
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <button className="button-ghost tab-new" onClick={onNewTab} disabled={!hasSpace} aria-label="New tab">
              <Plus size={14} />
            </button>
          </Tooltip.Trigger>
          <Tooltip.Content className="tooltip-content" side="bottom">
            New tab <span className="tooltip-shortcut">{shortcutLabel('tab.new')}</span>
          </Tooltip.Content>
        </Tooltip.Root>
      </div>

      <button
        ref={searchRef}
        className={`titlebar-search ${searchCompact ? 'compact' : ''}`}
        onClick={() => run('palette.open')}
        aria-label="Search and run a command"
      >
        <Search size={15} />
        <span className="titlebar-search-label">Search or run a command…</span>
        <kbd className="titlebar-search-kbd">{shortcutLabel('palette.open')}</kbd>
      </button>

      <div className="toolbar-right">
        <button
          className="button-ghost titlebar-share"
          aria-label="Manage space access"
          title="Manage space access"
          onClick={() => run('space.share')}
          disabled={!canShare}
        >
          <MembersIcon size={16} /> <span>Manage access</span>
        </button>

        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button className="button-ghost toolbar-button" aria-label="More">
              <MoreHorizontal size={16} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="menu-content" align="end" sideOffset={6}>
              <DropdownMenu.Sub>
                <DropdownMenu.SubTrigger className="menu-item menu-sub-trigger">
                  <ViewIcon size={14} /> View
                </DropdownMenu.SubTrigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.SubContent className="menu-content" sideOffset={4}>
                    <DropdownMenu.RadioGroup
                      value={layout}
                      onValueChange={(v) => {
                        const id = LAYOUT_COMMANDS[v]
                        if (id) run(id)
                      }}
                    >
                      <DropdownMenu.RadioItem className="menu-item" value="three">
                        <DropdownMenu.ItemIndicator className="menu-item-indicator">
                          <Check size={14} />
                        </DropdownMenu.ItemIndicator>
                        Three panes
                      </DropdownMenu.RadioItem>
                      <DropdownMenu.RadioItem className="menu-item" value="two">
                        <DropdownMenu.ItemIndicator className="menu-item-indicator">
                          <Check size={14} />
                        </DropdownMenu.ItemIndicator>
                        Two panes
                      </DropdownMenu.RadioItem>
                      <DropdownMenu.RadioItem className="menu-item" value="focus">
                        <DropdownMenu.ItemIndicator className="menu-item-indicator">
                          <Check size={14} />
                        </DropdownMenu.ItemIndicator>
                        Focus
                        <span className="menu-shortcut">{shortcutLabel('layout.focus')}</span>
                      </DropdownMenu.RadioItem>
                    </DropdownMenu.RadioGroup>
                    <DropdownMenu.Separator className="menu-separator" />
                    <DropdownMenu.CheckboxItem
                      className="menu-item"
                      checked={splitOpen}
                      disabled={!hasSpace}
                      onCheckedChange={() => run('split.toggle')}
                    >
                      <DropdownMenu.ItemIndicator className="menu-item-indicator">
                        <Check size={14} />
                      </DropdownMenu.ItemIndicator>
                      Split view
                      <span className="menu-shortcut">{shortcutLabel('split.toggle')}</span>
                    </DropdownMenu.CheckboxItem>
                  </DropdownMenu.SubContent>
                </DropdownMenu.Portal>
              </DropdownMenu.Sub>

              <DropdownMenu.Separator className="menu-separator" />

              <DropdownMenu.Item className="menu-item" onSelect={() => run('space.new')}>
                <NewSpaceIcon size={14} /> New space…
              </DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" onSelect={() => run('space.join')}>
                <JoinIcon size={14} /> Join with invite code…
              </DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" onSelect={() => run('members.open')} disabled={!canShare}>
                <MembersIcon size={14} /> Share & members
              </DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" onSelect={() => run('attachments.open')} disabled={!hasSpace}>
                <AttachmentsIcon size={14} /> Attachments
              </DropdownMenu.Item>

              <DropdownMenu.Separator className="menu-separator" />

              <DropdownMenu.Item className="menu-item" onSelect={() => run('settings.open')}>
                <SettingsIcon size={14} /> Settings
                <span className="menu-shortcut">{shortcutLabel('settings.open')}</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    </header>
  )
}

function TabItem({
  tab,
  active,
  activeId,
  previewId,
  draggingOver,
  onActivate,
  onPin,
  onClose,
  onContextMenu,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd
}: {
  tab: TabInfo
  active: boolean
  activeId: string | null
  previewId: string | null
  draggingOver: boolean
  onActivate: (noteId: string) => void
  onPin: (noteId: string) => void
  onClose: (noteId: string) => void
  onContextMenu: (action: TabAction) => void
  onDragStart: (e: React.DragEvent) => void
  onDragOver: (e: React.DragEvent) => void
  onDrop: (e: React.DragEvent) => void
  onDragEnd: () => void
}) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          role={tab.right ? 'group' : undefined}
          aria-label={tab.right ? 'Split tab' : undefined}
          data-tab-active={active}
          className={`tab-strip-item ${active ? 'active' : ''} ${tab.right ? 'joined' : ''} ${draggingOver ? 'drag-over' : ''}`}
          onDragStart={onDragStart}
          onDragOver={onDragOver}
          onDrop={onDrop}
          onDragEnd={onDragEnd}
        >
          {(tab.right ? [tab, tab.right] : [tab]).map(({ noteId, title }, index) => (
            <div
              key={noteId}
              className={`tab-half ${noteId === activeId ? 'focused' : ''} ${noteId === previewId ? 'preview' : ''}`}
              data-tab-note-id={noteId}
              draggable
            >
              <button
                type="button"
                className="tab-select"
                aria-pressed={noteId === activeId}
                aria-label={tab.right ? `${index === 0 ? 'Left' : 'Right'}: ${title}` : undefined}
                title={title}
                onClick={() => onActivate(noteId)}
                onDoubleClick={noteId === previewId ? () => onPin(noteId) : undefined}
              >
                {tab.right && index > 0 ? null : <NoteIcon size={13} className="tab-icon" />}
                <span className="tab-title">{title}</span>
              </button>
              <button type="button" className="tab-close" aria-label={`Close ${title}`} onClick={() => onClose(noteId)}>
                <CloseIcon size={12} />
              </button>
            </div>
          ))}
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="context-menu-content" alignOffset={-4}>
          {tab.right ? (
            pairActions.map(({ action, label, Icon }) => (
              <ContextMenu.Item key={action} className="context-menu-item" onSelect={() => onContextMenu(action)}>
                <Icon size={14} /> {label}
              </ContextMenu.Item>
            ))
          ) : (
            <>
              <ContextMenu.Item
                className="context-menu-item"
                disabled={active}
                onSelect={() => onContextMenu('openToSide')}
              >
                <SplitIcon size={14} /> Open to the side
              </ContextMenu.Item>
              <ContextMenu.Item className="context-menu-item" onSelect={() => onContextMenu('close')}>
                <CloseIcon size={14} /> Close
              </ContextMenu.Item>
            </>
          )}
          <ContextMenu.Separator className="context-menu-separator" />
          <ContextMenu.Item className="context-menu-item" onSelect={() => onContextMenu('closeOthers')}>
            <X size={14} /> Close others
          </ContextMenu.Item>
          <ContextMenu.Item className="context-menu-item" onSelect={() => onContextMenu('closeTabsRight')}>
            <X size={14} /> Close tabs to the right
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

export function SplitMenu({ ratio, onAction }: { ratio: number; onAction: (action: PairAction) => void }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="split-menu button-ghost"
          aria-label="Split options"
          style={{ left: `${ratio}%` }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <MoreHorizontal size={14} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu-content" sideOffset={4}>
          {pairActions.map(({ action, label, Icon }) => (
            <DropdownMenu.Item key={action} className="menu-item" onSelect={() => onAction(action)}>
              <Icon size={14} /> {label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
