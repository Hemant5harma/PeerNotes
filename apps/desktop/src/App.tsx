import { folderAncestry, isSelfOrDescendant, fallbackSelection, sortSiblings, validateFolderName } from './folderTree'
import * as Tooltip from '@radix-ui/react-tooltip'
import React, { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Group, Panel, Separator, useGroupRef } from 'react-resizable-panels'
import * as Y from 'yjs'
import * as b4a from 'b4a'
import type { EditorContext } from '@peernotes/editor'
import { call, onEvent } from './api'
import { CommandPalette, PaletteMode } from './components/CommandPalette'
import { SettingsDialog } from './components/SettingsDialog'
import { BackupNotifier } from './screens/backup/BackupNotifier'
import { UpdateBanner } from './components/UpdateBanner'
import { UpdateRequired } from './components/UpdateRequired'
import type { NoteEditorHandle, NoteWritingStats } from './components/NoteEditor'
import { TextInputDialog } from './ui/TextInputDialog'
import { ConfirmDialog } from './ui/ConfirmDialog'
import { TypeConfirmDialog } from './ui/TypeConfirmDialog'
import { FolderPickerDialog } from './ui/FolderPickerDialog'
import {
  registerCommand,
  run,
  getCommand,
  setCommandContext,
  buildKeymap,
  chordForEvent,
  missingHandlers,
  desktopCommands,
  shortcutLabel,
  type CommandContext,
  type CommandId
} from './commands'
import { JoinModal } from './screens/JoinModal'
import { FirstRun } from './screens/account/FirstRun'
import { useAccountStatus } from './screens/account/useAccount'
import { ProfileDialog } from './screens/ProfileDialog'
import { AttachmentsDialog } from './screens/AttachmentsDialog'
import { HistoryDialog } from './screens/HistoryDialog'
import { ExportDialog } from './screens/ExportDialog'
import { ShareDialog } from './screens/ShareDialog'
import { LinkApprovalPrompt } from './screens/LinkApprovalPrompt'
import { PrivacyProvider } from './screens/ai/Privacy'
import { AiWriteApprovalPrompt } from './screens/ai/AiWriteApprovalPrompt'
import { AiWritingDialog } from './screens/ai/AiWritingDialog'
import { AiWritingMenu } from './screens/ai/AiWritingMenu'
import { useAiWriting, type WritingPane } from './screens/ai/useAiWriting'
import { AI_WRITING_SECTION } from './screens/ai/ai-writing'
import { useToasts } from './hooks/useToasts'
import { errorMessages, userMessage } from './labels'
import { spaceAccessMessage } from '@peernotes/shared/space-access'
import { appliedKeys, allSettingValues, useSetting } from './settings-runtime'
import { getSetting, setSetting } from './settings-store'
import { settingsFor, settingsSchema } from '@peernotes/shared/settings'
import { isHandwritten } from '@peernotes/shared/ink'
import { headingLineFor, splitWikilinkTarget } from '@peernotes/shared/note-info'
import { Modal } from './components/Modal'
import { Folder, Note, NoteSummary, Space, Person } from './types'
import { SplitMenu, TitleBar, type TabAction } from './shell/TitleBar'
import { Sidebar } from './shell/Sidebar'
import { NoteList } from './shell/NoteList'
import { EditorPane } from './shell/EditorPane'
import { NoteInfoPanel } from './shell/NoteInfoPanel'
import { useSideNote } from './shell/useSideNote'
import { StatusBar, type StatusDevice } from './shell/StatusBar'
import {
  DEFAULT_PANEL_LAYOUTS,
  isNoteSort,
  readStoredLayout,
  readStoredPanelLayouts,
  sortNotes,
  type LayoutMode,
  type NoteSort,
  type PaneLayout
} from './shell/layout'
import type { DragPayload, DropTarget, EditorMode, SaveStatus } from './shell/types'
import {
  LEGACY_SPLIT_KEY,
  TABS_STORAGE_KEY,
  activateTab,
  changePair,
  closeOthers as closeTabsOthers,
  closeTab as closeOneTab,
  closeToTheRight as closeTabsRight,
  cycleNext as cycleTabNext,
  cyclePrevious as cycleTabPrevious,
  joinTabs,
  jumpTab,
  loadTabs,
  migrateSplit,
  openNewTab,
  openNote as openNoteInTabState,
  pairFor,
  pinTab,
  reorderTabs,
  resizePair,
  spaceState as getSpaceTabsState,
  tabItems,
  visiblePanes,
  type PaneSide
} from './shell/tabs'
import { SaveQueue } from './saveQueue'
import { safeUndo, tabsAfterList, tabsAfterUndoCreate } from './tabsAfterList'
import { parseJoinLink } from './joinLink'
import { spaceToSelect } from './spaceSelection'
import { folderSyncTarget } from './shell/folderSync'
import { toggleMode, rememberEditing } from './shell/mode'

// Developer-only UI gallery (command `ui.gallery`, route `#/__ui`). Every use
// below is guarded by `import.meta.env.DEV`, which Vite replaces with `false`
// in a production build, so the gallery and its CSS are not shipped
// (apps/desktop/test/dev-only-gallery.test.mjs checks the guards).
const UiGallery = import.meta.env.DEV
  ? React.lazy(() => import('./screens/UiGallery').then((m) => ({ default: m.UiGallery })))
  : null

const MODE_COMMANDS: Record<EditorMode, CommandId> = {
  live: 'mode.live',
  source: 'mode.source',
  reading: 'mode.reading'
}

// Responsive panes: below ~900 px the sidebar
// collapses to an overlay; below ~640 px one pane shows at a time
// (list → editor, with a back button).
const WIDE_BREAK = 900
const RIGHT_BREAK = 1100
const NARROW_BREAK = 640
type NoteTarget = { spaceId: string; noteId: string }

function editorFor(editor: NoteEditorHandle | null, { spaceId, noteId }: NoteTarget) {
  return editor?.spaceId === spaceId && editor.noteId === noteId ? editor : null
}

export default function App() {
  return (
    <Tooltip.Provider delayDuration={300}>
      <AppInner />
      <LinkApprovalPrompt />
      <AiWriteApprovalPrompt />
    </Tooltip.Provider>
  )
}

function AppMain({ spaceId, children }: { spaceId: string | null; children: React.ReactNode }) {
  return (
    <PrivacyProvider spaceId={spaceId}>
      <div className="app-main">{children}</div>
    </PrivacyProvider>
  )
}

function AppInner() {
  const { add: addToast } = useToasts()
  const [loading, setLoading] = useState(true)
  const [startupError, setStartupError] = useState<string | null>(null)
  const [startupAttempt, setStartupAttempt] = useState(0)
  const [spaces, setSpaces] = useState<Space[]>([])
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null)
  const [folders, setFolders] = useState<Folder[]>([])
  const foldersRef = useRef(folders)
  foldersRef.current = folders
  const [folderLoadError, setFolderLoadError] = useState(false)
  const [folderLoadedSpace, setFolderLoadedSpace] = useState<string | null>(null)
  const [noteLoadError, setNoteLoadError] = useState(false)
  const folderRequest = useRef(0)
  const noteRequest = useRef(0)
  const spaceNoteRequest = useRef(0)
  const spaceRequest = useRef(0)
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null)
  const [notes, setNotes] = useState<NoteSummary[]>([])
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null)
  const [selectedNote, setSelectedNote] = useState<Note | null>(null)
  const [spaceNotes, setSpaceNotes] = useState<NoteSummary[]>([])
  const [tabs, setTabs] = useState(() => {
    try {
      return migrateSplit(loadTabs(localStorage.getItem(TABS_STORAGE_KEY)), localStorage.getItem(LEGACY_SPLIT_KEY))
    } catch {
      return {}
    }
  })
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const flushEditorsRef = useRef<() => Promise<void>>(async () => {})
  const [splitPicker, setSplitPicker] = useState<{ spaceId: string; noteId: string | null } | null>(null)
  const pickerRef = useRef<HTMLDivElement>(null)
  const focusRequest = useRef<string | null>(null)
  const splitGroup = useGroupRef()
  const currentTabs = getSpaceTabsState(tabs, selectedSpaceId ?? '')
  const currentPair = pairFor(currentTabs, currentTabs.active)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('clean')

  // The View menu offers Three panes / Two panes / Focus (Ctrl+.).
  const [layout, setLayout] = useState<LayoutMode>('three')
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [noteSort, setNoteSort] = useState<NoteSort>(() => {
    try {
      const raw = localStorage.getItem('peernotes.noteSort')
      return isNoteSort(raw) ? raw : 'edited'
    } catch {
      return 'edited'
    }
  })
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const widthRef = useRef(window.innerWidth)
  const [devices, setDevices] = useState<StatusDevice[] | null>(null)
  const [history, setHistory] = useState<(NoteTarget & { name: string; canWrite: boolean }) | null>(null)
  const [exportTarget, setExportTarget] = useState<{ spaceId: string; noteId: string; noteTitles: string[] } | null>(
    null
  )
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [paletteMode, setPaletteMode] = useState<PaletteMode>('command')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [galleryOpen, setGalleryOpen] = useState(() => import.meta.env.DEV && window.location.hash === '#/__ui')
  const [rightOpen, setRightOpen] = useState(() => {
    try {
      return localStorage.getItem('peernotes.rightPanel') === 'true'
    } catch {
      return false
    }
  })
  const [shareOpen, setShareOpen] = useState(false)
  const [shareTarget, setShareTarget] = useState<Space | null>(null)
  const [attachmentsOpen, setAttachmentsOpen] = useState(false)
  const [joinOpen, setJoinOpen] = useState(false)
  // Code from a peernotes://link URL, prefilled into the Join dialog.
  const [joinCode, setJoinCode] = useState<string | undefined>(undefined)
  const [settingsSection, setSettingsSection] = useState<string | undefined>(undefined)
  const { status: account, refresh: refreshAccount } = useAccountStatus()
  const [hasNotes, setHasNotes] = useState<boolean | null>(null)
  const [firstRun, setFirstRun] = useState(false)
  const [onboarded, setOnboarded] = useState(false)
  const restoringAtStartRef = useRef(false)
  const [editorMode, setEditorMode] = useState<EditorMode>('live')
  const [editorContext, setEditorContext] = useState<EditorContext | null>(null)
  const [writingStats, setWritingStats] = useState<NoteWritingStats | null>(null)
  const [showToolbar] = useSetting<boolean>('editor.toolbar')
  const [openIn] = useSetting<EditorMode>('editor.openIn')
  const [confirmDelete] = useSetting<boolean>('notes.confirmDelete')
  // The last editing view (live/source), restored when leaving Reading.
  const lastEditingRef = useRef<'live' | 'source'>('live')
  const toggleEditorMode = useCallback(() => {
    setEditorMode((m) => toggleMode(m, lastEditingRef.current))
  }, [])

  // Remember the last editing view so the Reading toggle restores it.
  useEffect(() => {
    lastEditingRef.current = rememberEditing(editorMode, lastEditingRef.current)
  }, [editorMode])

  type NameDialog =
    | { kind: 'create-space' }
    | { kind: 'create-folder'; parentId: string | null }
    | { kind: 'rename-note'; note: NoteSummary }
    | { kind: 'rename-folder'; folder: Folder }
    | null
  const [nameDialog, setNameDialog] = useState<NameDialog>(null)
  const [folderNameError, setFolderNameError] = useState<string | null>(null)
  const [confirmFolder, setConfirmFolder] = useState<Folder | null>(null)
  const [confirmNote, setConfirmNote] = useState<{ noteId: string; name: string } | null>(null)
  const [spaceConfirm, setSpaceConfirm] = useState<{
    action: 'leave' | 'delete'
    spaceId: string
    name: string
  } | null>(null)
  const [moveDialog, setMoveDialog] = useState<NoteSummary | null>(null)
  const [dragPayload, setDragPayload] = useState<DragPayload>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget>(null)
  const [pendingLink, setPendingLink] = useState<string | null>(null)
  const [pendingWikilink, setPendingWikilink] = useState<{ target: string; name: string; spaceId: string } | null>(null)

  const titleRef = useRef(title)
  titleRef.current = title

  const spaceIdRef = useRef(selectedSpaceId)
  spaceIdRef.current = selectedSpaceId
  const selectedFolderIdRef = useRef(selectedFolderId)
  selectedFolderIdRef.current = selectedFolderId
  const noteIdRef = useRef(selectedNoteId)
  noteIdRef.current = selectedNoteId
  // The note whose title text is currently shown in the title input (set by
  // loadNote). Title saves use this id, never noteIdRef, which may already point
  // at the next note while the next note is still loading.
  const titleNoteIdRef = useRef<string | null>(null)
  const titleSpaceIdRef = useRef<string | null>(null)
  // Titles whose save failed, kept by useSideNote for both panes.
  const titleDraftsRef = useRef<Pick<ReturnType<typeof useSideNote>, 'keepTitle' | 'unsavedTitle'> | null>(null)

  const bodyFlushedRef = useRef(false)
  const titleDirtyRef = useRef(false)
  const bodyDirtyRef = useRef(false)
  const savingRef = useRef(0)
  const errorRef = useRef(errorMsg)
  errorRef.current = errorMsg
  const titleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const titleSelectPendingRef = useRef<{ spaceId: string; noteId: string } | null>(null)
  // Explicit navigation runs after the destination editor restores its position.
  const pendingJumpRef = useRef<
    ({ spaceId: string; noteId: string } & ({ heading: string } | { line: number })) | null
  >(null)
  const quickNoteRef = useRef<() => void>(() => {})

  const editorRef = useRef<NoteEditorHandle | null>(null)
  const pendingSavesRef = useRef(new Set<{ spaceId: string; noteId: string; update: string; failed: boolean }>())
  const reloadRef = useRef<{ spaceId: string; noteId: string; updates: string[] } | null>(null)
  const reloadEpochRef = useRef(0)
  const lastRemoteBodyRef = useRef('')
  // Note navigation history for Back / Forward (nav.back, nav.forward).
  const navRef = useRef<{ entries: { noteId: string; folderId: string | null }[]; index: number; suppress: boolean }>({
    entries: [],
    index: -1,
    suppress: false
  })
  const [navTick, setNavTick] = useState(0)
  // Context menus act on the row that was clicked, not on the open note.
  const commandTargetRef = useRef<{ note?: NoteSummary; folderId?: string | null } | null>(null)

  const selectedSpace = useMemo(
    () => spaces.find((s) => s.spaceId === selectedSpaceId) || null,
    [spaces, selectedSpaceId]
  )
  const selectedFolder = useMemo(
    () => folders.find((f) => f.folderId === selectedFolderId) || null,
    [folders, selectedFolderId]
  )

  useEffect(() => {
    if (!selectedSpaceId || selectedSpace?.kind !== 'shared' || selectedSpace.memberCount !== undefined) return
    let cancelled = false
    void call<{ persons: Person[] }>('members.list', { spaceId: selectedSpaceId })
      .then(({ persons }) => {
        if (cancelled) return
        const active = persons.filter((m) => m.status === 'active')
        const role = active.find((m) => m.isMe)?.role
        setSpaces((prev) =>
          prev.map((space) =>
            space.spaceId === selectedSpaceId
              ? { ...space, memberCount: active.length, role: role ?? space.role }
              : space
          )
        )
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [selectedSpaceId, selectedSpace?.kind, selectedSpace?.memberCount])

  const folderPath = useMemo(() => {
    if (!selectedSpace) return '—'
    return [selectedSpace, ...folderAncestry(selectedFolderId, folders)].map((item) => item.name).join(' › ')
  }, [selectedSpace, selectedFolderId, folders])

  const hasWriteAccess = !selectedSpace?.access || selectedSpace.access === 'edit'
  const writable = hasWriteAccess && (selectedSpace?.writable ?? false) && selectedSpace?.role !== 'viewer'

  // The last pane layout used before Focus, so Ctrl+. can return to it.
  const lastPaneLayoutRef = useRef<Exclude<LayoutMode, 'focus'>>('three')

  // Load persisted layout / sidebar visibility.
  useEffect(() => {
    try {
      const stored = readStoredLayout(localStorage.getItem('peernotes.layout'))
      if (stored) {
        setLayout(stored)
        if (stored !== 'focus') lastPaneLayoutRef.current = stored
      }
      const rawSidebar = localStorage.getItem('peernotes.sidebar')
      if (rawSidebar === 'false') setSidebarOpen(false)
      else setSidebarOpen(window.innerWidth >= WIDE_BREAK)
    } catch {
      // Ignore storage errors.
    }
  }, [])

  useEffect(() => {
    localStorage.setItem('peernotes.layout', layout)
  }, [layout])

  // True while the sidebar is closed only because the window got narrow; that
  // automatic close is not the user's choice, so it is not stored and is undone
  // when the window widens again.
  const autoCollapsedRef = useRef(false)

  useEffect(() => {
    if (autoCollapsedRef.current && !sidebarOpen) return
    autoCollapsedRef.current = false
    try {
      localStorage.setItem('peernotes.sidebar', String(sidebarOpen))
    } catch {
      // Ignore storage errors.
    }
  }, [sidebarOpen])

  useEffect(() => {
    try {
      localStorage.setItem('peernotes.noteSort', noteSort)
    } catch {
      // Ignore storage errors.
    }
  }, [noteSort])

  useEffect(() => {
    try {
      localStorage.setItem('peernotes.rightPanel', String(rightOpen))
    } catch {
      // Ignore storage errors.
    }
  }, [rightOpen])

  // Responsive panes: track the window width; crossing below the wide
  // breakpoint collapses the inline sidebar to an overlay.
  useEffect(() => {
    function onResize() {
      const width = window.innerWidth
      const prev = widthRef.current
      widthRef.current = width
      if (prev < NARROW_BREAK !== width < NARROW_BREAK) void flushEditorsRef.current()
      setViewportWidth(width)
      if (prev >= WIDE_BREAK && width < WIDE_BREAK) {
        setSidebarOpen((open) => {
          if (open) autoCollapsedRef.current = true
          return false
        })
      } else if (prev < WIDE_BREAK && width >= WIDE_BREAK && autoCollapsedRef.current) {
        autoCollapsedRef.current = false
        setSidebarOpen(true)
      }
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const updateStatus = useCallback(() => {
    const next: SaveStatus = errorRef.current
      ? 'error'
      : savingRef.current > 0
        ? 'saving'
        : titleDirtyRef.current || bodyDirtyRef.current
          ? 'dirty'
          : 'clean'
    setSaveStatus(next)
  }, [])

  const setError = useCallback(
    (message: string | null) => {
      errorRef.current = message
      setErrorMsg(message)
      updateStatus()
    },
    [updateStatus]
  )

  // Per-note body save pipeline: unsent updates are keyed by note id, so a failed
  // save for note A is only ever retried for A.
  const saveQueue = useMemo(
    () =>
      new SaveQueue({
        send: async (spaceId, noteId, update) => {
          const failed = [...pendingSavesRef.current].filter(
            (p) => p.spaceId === spaceId && p.noteId === noteId && p.failed
          )
          const pending = { spaceId, noteId, update, failed: false }
          pendingSavesRef.current.add(pending)
          const reload = reloadRef.current
          if (reload?.spaceId === spaceId && reload.noteId === noteId) reload.updates.push(update)
          try {
            await call('notes.update', { spaceId, noteId, update })
            pendingSavesRef.current.delete(pending)
            for (const p of failed) pendingSavesRef.current.delete(p)
          } catch (e) {
            pending.failed = true
            throw e
          }
        },
        merge: (list) => b4a.toString(Y.mergeUpdates(list.map((u) => b4a.from(u, 'base64'))), 'base64'),
        onStart: () => {
          savingRef.current += 1
          updateStatus()
        },
        onSettled: (noteId, error) => {
          savingRef.current -= 1
          const current = noteIdRef.current
          bodyDirtyRef.current = current ? saveQueue.hasUnsent(current) : false
          if (error !== undefined) setError(userMessage(error))
          else if (!saveQueue.hasAnyUnsent()) setError(null)
          updateStatus()
        }
      }),
    [updateStatus, setError]
  )

  const loadSpaces = useCallback(async () => {
    const request = ++spaceRequest.current
    try {
      const list = await call<Space[]>('spaces.list', {})
      const sorted = [...list].sort((a, b) => {
        if (a.kind === 'personal' && b.kind !== 'personal') return -1
        if (b.kind === 'personal' && a.kind !== 'personal') return 1
        return a.name.localeCompare(b.name)
      })
      if (request === spaceRequest.current) setSpaces(sorted)
      return sorted
    } catch (e) {
      // A failed read is not an empty account. Keep existing data visible and
      // let startup show a recoverable error instead of the empty shell.
      addToast({ message: `Couldn’t refresh your spaces. ${userMessage(e)}` })
      throw e
    }
  }, [addToast])

  // Devices of this account, for the status-bar sync line. Refreshed whenever
  // presence changes (account.changed events).
  const loadDevices = useCallback(async () => {
    try {
      const status = await call<{ devices?: StatusDevice[] }>('account.status', {})
      setDevices(Array.isArray(status.devices) ? status.devices : null)
    } catch {
      setDevices(null)
    }
  }, [])

  useEffect(() => {
    void loadDevices()
  }, [loadDevices])

  const loadFolders = useCallback(async (spaceId: string) => {
    const request = ++folderRequest.current
    try {
      const list = (await call<Folder[]>('folders.list', { spaceId })).filter((f) => !f.deleted).sort(sortSiblings)
      if (request !== folderRequest.current || spaceId !== spaceIdRef.current) return null
      const selected = selectedFolderIdRef.current
      if (!selected || !list.some((f) => f.folderId === selected)) {
        const next = selected
          ? fallbackSelection(selected, foldersRef.current, list)
          : (list.find((f) => f.parentId === null)?.folderId ?? null)
        selectedFolderIdRef.current = next
        setSelectedFolderId(next)
        ++noteRequest.current
        setNotes([])
        setSelectedNoteId(null)
        setSelectedNote(null)
      }
      foldersRef.current = list
      setFolders(list)
      setFolderLoadError(false)
      setFolderLoadedSpace(spaceId)
      return list
    } catch {
      if (request === folderRequest.current && spaceId === spaceIdRef.current) setFolderLoadError(true)
      return null
    }
  }, [])

  const loadNotes = useCallback(async (spaceId: string, folderId: string | null) => {
    const request = ++noteRequest.current
    setNoteLoadError(false)
    if (!folderId) {
      setNotes([])
      return []
    }
    try {
      const list = await call<NoteSummary[]>('notes.list', { spaceId, folderId })
      if (request !== noteRequest.current || spaceId !== spaceIdRef.current || folderId !== selectedFolderIdRef.current)
        return []
      setNotes(list.filter((n) => !n.deleted))
      return list
    } catch {
      if (request === noteRequest.current && spaceId === spaceIdRef.current && folderId === selectedFolderIdRef.current)
        setNoteLoadError(true)
      return []
    }
  }, [])

  const loadSpaceNotes = useCallback(async (spaceId: string) => {
    const request = ++spaceNoteRequest.current
    try {
      const list = await call<NoteSummary[]>('notes.list', { spaceId })
      if (request !== spaceNoteRequest.current || spaceId !== spaceIdRef.current) return null
      const visible = list.filter((n) => !n.deleted)
      setSpaceNotes(visible)
      if (tabsAfterList(tabsRef.current, spaceId, visible) !== tabsRef.current) {
        await flushEditorsRef.current()
        if (request !== spaceNoteRequest.current || spaceId !== spaceIdRef.current) return null
        setTabs((prev) => tabsAfterList(prev, spaceId, visible))
      }
      return visible
    } catch {
      return null
    }
  }, [])

  /** Before the title input leaves its note: keep an unsaved title with that note. */
  const releaseTitle = useCallback(() => {
    if (titleTimerRef.current) clearTimeout(titleTimerRef.current)
    titleTimerRef.current = null
    const spaceId = titleSpaceIdRef.current
    const noteId = titleNoteIdRef.current
    if (titleDirtyRef.current && spaceId && noteId) titleDraftsRef.current?.keepTitle(spaceId, noteId, titleRef.current)
    titleDirtyRef.current = false
  }, [])

  const loadNote = useCallback(
    async (spaceId: string, noteId: string) => {
      const pendingUpdates = () =>
        [...pendingSavesRef.current]
          .filter((save) => save.spaceId === spaceId && save.noteId === noteId)
          .map((save) => b4a.from(save.update, 'base64'))
      const pending = pendingUpdates()
      try {
        const note = await call<Note>('notes.get', { spaceId, noteId })
        // A late result for a note that is no longer selected must not replace
        // the open note.
        if (spaceIdRef.current !== spaceId || noteIdRef.current !== noteId) return null
        pending.push(...pendingUpdates())
        if (pending.length) {
          if (note.ydoc) pending.unshift(b4a.from(note.ydoc, 'base64'))
          note.ydoc = b4a.toString(Y.mergeUpdates(pending), 'base64')
        }
        setSelectedNote(note)
        lastRemoteBodyRef.current = note.body
        bodyDirtyRef.current = saveQueue.hasUnsent(noteId)
        // Refreshing the open note must not drop a typed title that is not saved yet.
        if (titleDirtyRef.current && titleNoteIdRef.current === noteId) return note
        releaseTitle()
        setTitle(titleDraftsRef.current?.unsavedTitle(spaceId, noteId) ?? note.name)
        titleNoteIdRef.current = note.noteId
        titleSpaceIdRef.current = spaceId
        setError(null)
        return note
      } catch {
        if (spaceIdRef.current === spaceId && noteIdRef.current === noteId) setSelectedNote(null)
        return null
      }
    },
    [setError, saveQueue, releaseTitle]
  )

  const flushBody = useCallback(async () => {
    // Hands any debounced edit to handleBodyUpdate synchronously (registering
    // its save), then wait for every in-flight save and retry failed ones.
    editorRef.current?.flush()
    await saveQueue.flush()
    const spaceId = spaceIdRef.current
    const noteId = noteIdRef.current
    if (spaceId && noteId && !saveQueue.hasUnsent(noteId)) {
      // Refresh seq/updatedBy so the poll doesn't re-apply our own merged body.
      if (bodyFlushedRef.current) {
        bodyFlushedRef.current = false
        loadNote(spaceId, noteId).catch(() => {})
      }
    }
  }, [saveQueue, loadNote])

  const narrow = viewportWidth < NARROW_BREAK
  const { left: visibleLeft, right: visibleRight } = visiblePanes(currentTabs, narrow)
  const mainId = currentPair?.left ?? currentTabs.active
  const pickerOpen =
    !currentPair && !!splitPicker && splitPicker.spaceId === selectedSpaceId && splitPicker.noteId === mainId
  useEffect(() => {
    if (pickerOpen) pickerRef.current?.focus()
  }, [pickerOpen])
  const splitShown = !narrow && (!!currentPair || pickerOpen)
  const sideTarget = selectedSpaceId && visibleRight ? { spaceId: selectedSpaceId, noteId: visibleRight } : null
  const shownSplitRef = useRef<NoteTarget | null>(null)
  shownSplitRef.current = sideTarget
  const side = useSideNote({
    spaceId: sideTarget?.spaceId ?? null,
    noteId: sideTarget?.noteId ?? null,
    openIn,
    save: (spaceId, noteId, update) => {
      setError(null)
      return saveQueue.push(spaceId, noteId, update)
    },
    unsavedUpdates: (spaceId, noteId) =>
      [...pendingSavesRef.current].filter((p) => p.spaceId === spaceId && p.noteId === noteId).map((p) => p.update),
    onEdit: (spaceId, noteId) => setTabs((prev) => pinTab(prev, spaceId, noteId)),
    onRenamed: (spaceId) => void loadNotes(spaceId, selectedFolderIdRef.current),
    onError: setError,
    onGone: async (spaceId, noteId) => {
      await flushEditorsRef.current()
      if (shownSplitRef.current?.spaceId === spaceId && shownSplitRef.current.noteId === noteId)
        setTabs((prev) => closeOneTab(prev, spaceId, noteId).snapshot)
    }
  })
  const sideActive = currentPair?.focused === 'right'
  // A note moving between panes must never be rendered by both while a load is pending.
  const mainNote = selectedNote?.noteId === visibleRight ? null : selectedNote
  const activeNote = sideActive ? side.note : mainNote
  const handwritten = !!activeNote && isHandwritten(activeNote.body)
  const activeEditorRef = sideActive ? side.editorRef : editorRef
  const activeMode = sideActive ? side.mode : editorMode
  const setActiveMode = sideActive ? side.setMode : setEditorMode
  const sideEditorRef = side.editorRef
  const flushSide = side.flush
  const refreshSide = side.refresh
  const renameElsewhere = side.renameElsewhere
  const { hasUnsavedTitles, takeTitle } = side
  titleDraftsRef.current = side

  const flushTitle = useCallback(async () => {
    if (titleTimerRef.current) {
      clearTimeout(titleTimerRef.current)
      titleTimerRef.current = null
    }
    if (!titleDirtyRef.current) return
    const spaceId = titleSpaceIdRef.current
    const noteId = titleNoteIdRef.current
    if (!spaceId || !noteId) return
    const snapshot = titleRef.current
    savingRef.current += 1
    updateStatus()
    try {
      await renameElsewhere(spaceId, noteId, snapshot)
      // Stays dirty until it is really saved, unless another title was typed meanwhile.
      if (titleNoteIdRef.current === noteId && titleRef.current === snapshot) titleDirtyRef.current = false
      savingRef.current -= 1
      setError(null)
      updateStatus()
      if (selectedFolderId) await loadNotes(spaceId, selectedFolderId)
    } catch (e) {
      savingRef.current -= 1
      setError(userMessage(e))
    }
  }, [updateStatus, setError, selectedFolderId, loadNotes, renameElsewhere])

  // Deletes, renames and moves (here or on another device) reload the note list.
  useEffect(() => {
    void refreshSide()
  }, [spaceNotes, refreshSide])

  const flush = useCallback(async () => {
    // The side pane hands over its edits first; flushBody waits for the shared queue.
    await Promise.all([flushSide(), flushTitle(), flushBody()])
  }, [flushSide, flushTitle, flushBody])

  flushEditorsRef.current = flush

  /** Save everything for Quit. Resolves true when an edit is still not saved. */
  const flushForQuit = useCallback(async () => {
    try {
      await flush()
      return titleDirtyRef.current || hasUnsavedTitles() || saveQueue.hasAnyUnsent()
    } catch {
      return true
    }
  }, [flush, saveQueue, hasUnsavedTitles])

  /**
   * The single path for every tab change that can alter the active tab (Ctrl+Tab,
   * Ctrl+1..9, close / close others / close right, the tab x and its context
   * menu): saves pending edits first so the editor unmounts with nothing lost.
   */
  const changeTabs = useCallback(
    async (update: (prev: typeof tabs) => typeof tabs, focusSpace?: string) => {
      await flush()
      if (focusSpace && focusSpace !== spaceIdRef.current) return
      if (focusSpace) focusRequest.current = focusSpace
      setTabs(update)
    },
    [flush]
  )

  const openToSide = useCallback(
    async (noteId: string, side: PaneSide = 'right') => {
      const spaceId = spaceIdRef.current
      if (!spaceId) return
      setSplitPicker(null)
      await changeTabs((prev) => joinTabs(prev, spaceId, noteId, side), spaceId)
    },
    [changeTabs]
  )

  const focusPane = (side: PaneSide) => {
    if (!currentPair || !selectedSpaceId || currentPair.focused === side) return
    void flush()
    const noteId = currentPair[side]
    // Keep the folder the user was browsing when they click into an editor.
    prevActiveTabRef.current = noteId
    setTabs((prev) => activateTab(prev, selectedSpaceId, noteId))
  }

  /** Editing a note that is in the preview tab pins it as a regular tab. */
  const pinPreviewIfActive = useCallback((noteId: string | null) => {
    const spaceId = spaceIdRef.current
    if (!spaceId || !noteId) return
    setTabs((prev) => pinTab(prev, spaceId, noteId))
  }, [])

  const onTitleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value
      setTitle(value)
      titleRef.current = value
      titleDirtyRef.current = true
      if (titleSpaceIdRef.current && titleNoteIdRef.current) takeTitle(titleSpaceIdRef.current, titleNoteIdRef.current)
      setError(null)
      updateStatus()
      pinPreviewIfActive(titleNoteIdRef.current)
      if (titleTimerRef.current) clearTimeout(titleTimerRef.current)
      titleTimerRef.current = setTimeout(() => {
        flushTitle()
      }, 400)
    },
    [flushTitle, updateStatus, setError, pinPreviewIfActive, takeTitle]
  )

  const handleBodyUpdate = useCallback(
    (updateB64: string, noteId: string, boundSpaceId?: string) => {
      const spaceId = boundSpaceId ?? spaceIdRef.current
      if (!spaceId || !noteId) return Promise.resolve()
      pinPreviewIfActive(noteId)
      bodyDirtyRef.current = true
      bodyFlushedRef.current = true
      setError(null)
      return saveQueue.push(spaceId, noteId, updateB64)
    },
    [saveQueue, setError, pinPreviewIfActive]
  )

  const selectFolder = useCallback(
    async (folderId: string) => {
      // Same as selectSpace: re-selecting the open folder must not empty its notes.
      if (folderId === selectedFolderIdRef.current) return
      await flush()
      selectedFolderIdRef.current = folderId
      ++noteRequest.current
      setNotes([])
      setSelectedFolderId(folderId)
      setSelectedNoteId(null)
      setSelectedNote(null)
    },
    [flush]
  )

  const selectSpace = useCallback(
    async (spaceId: string) => {
      // Re-selecting the open space must not clear it: its id would not change,
      // so the effects that reload folders and notes would never run again.
      if (spaceId === spaceIdRef.current) return
      await flush()
      navRef.current = { entries: [], index: -1, suppress: false }
      setSplitPicker(null)
      focusRequest.current = null
      spaceIdRef.current = spaceId
      setPendingWikilink(null)
      ++folderRequest.current
      ++noteRequest.current
      ++spaceNoteRequest.current
      foldersRef.current = []
      setFolders([])
      setFolderLoadError(false)
      setFolderLoadedSpace(null)
      setNotes([])
      setSpaceNotes([])
      setSelectedSpaceId(spaceId)
      selectedFolderIdRef.current = null
      setSelectedFolderId(null)
      setSelectedNoteId(null)
      setSelectedNote(null)
    },
    [flush]
  )

  /** Note navigation follows the focused pane; a tab click selects a strip item. */
  const openNoteInTabs = useCallback(
    async (noteId: string, opts: { newTab?: boolean; separate?: boolean } = {}) => {
      const spaceId = spaceIdRef.current
      if (!spaceId) return
      setSplitPicker(null)
      await changeTabs(
        (prev) => (opts.separate ? openNewTab(prev, spaceId, noteId) : openNoteInTabState(prev, spaceId, noteId, opts)),
        spaceId
      )
    },
    [changeTabs]
  )

  useEffect(() => {
    let cancelled = false
    async function init() {
      setLoading(true)
      setStartupError(null)
      try {
        const list = await loadSpaces()
        if (cancelled) return
        const personal = list.find((s) => s.kind === 'personal')
        const first = personal || list[0] || null
        if (first) setSelectedSpaceId(first.spaceId)
      } catch (e) {
        if (!cancelled) setStartupError(userMessage(e))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    init()
    return () => {
      cancelled = true
    }
  }, [loadSpaces, startupAttempt])

  // Auto-select a space when one arrives after linking or restoring an account,
  // and replace a selected space that disappeared (linking swaps the Personal
  // space; another device may remove a shared one). See spaceSelection.ts.
  useEffect(() => {
    const next = spaceToSelect(spaces, selectedSpaceId)
    if (next === null) return
    if (selectedSpaceId === null) setSelectedSpaceId(next)
    else void selectSpace(next)
  }, [spaces, selectedSpaceId, selectSpace])

  // Load all notes for the current space so tab titles and pruning work.
  useEffect(() => {
    if (selectedSpaceId) void loadSpaceNotes(selectedSpaceId)
    else setSpaceNotes([])
  }, [selectedSpaceId, loadSpaceNotes])

  // Persist tabs, wrapped in try/catch.
  useEffect(() => {
    try {
      localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(tabs))
      localStorage.removeItem(LEGACY_SPLIT_KEY)
    } catch {
      // Ignore storage errors.
    }
  }, [tabs])

  // Keep the open note in sync with the active tab for the current space.
  useEffect(() => {
    if (!selectedSpaceId) return
    if (mainId && mainId !== selectedNoteId) {
      setSelectedNoteId(mainId)
    } else if (!mainId && selectedNoteId) {
      setSelectedNoteId(null)
      setSelectedNote(null)
    }
  }, [mainId, selectedSpaceId, selectedNoteId])

  // Keep the selected folder in sync with the active tab's folder — but only
  // when the active tab *changes* (tab switch, cycle, close, space switch).
  // A plain folder pick must never snap the selection back to the open note.
  const prevActiveTabRef = useRef<string | null>(null)
  useEffect(() => {
    if (!selectedSpaceId) return
    const active = getSpaceTabsState(tabs, selectedSpaceId).active
    const note = active ? spaceNotes.find((n) => n.noteId === active) : null
    // If a tab is active but its note is not in the loaded notes yet (startup,
    // space switch), wait; do not advance the ref, so the folder still syncs
    // once the notes for this space arrive.
    if (active !== null && !note) return
    const target = folderSyncTarget({
      prevActiveNoteId: prevActiveTabRef.current,
      activeNoteId: active,
      activeNoteFolderId: note?.folderId ?? null,
      selectedFolderId
    })
    prevActiveTabRef.current = active
    if (target !== null) setSelectedFolderId(target)
  }, [tabs, selectedSpaceId, spaceNotes, selectedFolderId])

  useEffect(() => {
    if (!selectedSpaceId) return
    ++folderRequest.current
    ++noteRequest.current
    foldersRef.current = []
    setFolders([])
    setNotes([])
    setFolderLoadError(false)
    setFolderLoadedSpace(null)
    let cancelled = false
    async function run() {
      const folderList = await loadFolders(selectedSpaceId!)
      if (cancelled || !folderList) return
      // Prefer the active note's folder over the root folder.
      const activeId = getSpaceTabsState(tabsRef.current, selectedSpaceId!).active
      const activeNote = activeId
        ? (await loadSpaceNotes(selectedSpaceId!))?.find((n) => n.noteId === activeId)
        : undefined
      if (cancelled) return
      const activeFolder = activeNote
        ? folderList.find((f) => !f.deleted && f.folderId === activeNote.folderId)
        : undefined
      const initial = activeFolder ?? folderList.find((f) => !f.deleted && f.parentId === null)
      if (initial) {
        selectedFolderIdRef.current = initial.folderId
        setSelectedFolderId(initial.folderId)
        await loadNotes(selectedSpaceId!, initial.folderId)
      } else {
        setSelectedFolderId(null)
        await loadNotes(selectedSpaceId!, null)
      }
    }
    run()
    return () => {
      cancelled = true
    }
  }, [selectedSpaceId, loadFolders, loadNotes, loadSpaceNotes])

  useEffect(() => {
    if (!selectedSpaceId) return
    if (!selectedFolderId) {
      setNotes([])
      return
    }
    const spaceId = selectedSpaceId
    const folderId = selectedFolderId
    void loadNotes(spaceId, folderId)
  }, [selectedFolderId, selectedSpaceId, loadNotes])

  useEffect(() => {
    if (!selectedSpaceId || !selectedNoteId) {
      setSelectedNote(null)
      releaseTitle()
      titleNoteIdRef.current = null
      setTitle('')
      setError(null)
      return
    }
    loadNote(selectedSpaceId, selectedNoteId)
  }, [selectedSpaceId, selectedNoteId, loadNote, setError, releaseTitle])

  // Explicit navigation focuses the destination after its editor mounts.
  const pendingTitle = titleSelectPendingRef.current
  const focusNewNoteTitle =
    pendingTitle !== null && pendingTitle.spaceId === selectedSpaceId && pendingTitle.noteId === activeNote?.noteId
  useLayoutEffect(() => {
    if (!focusNewNoteTitle) return
    const input = sideActive ? side.titleInputRef.current : titleInputRef.current
    if (!input) return
    titleSelectPendingRef.current = null
    focusRequest.current = null
    input.focus()
    input.select()
  }, [focusNewNoteTitle, sideActive, side.titleInputRef])

  useEffect(() => {
    if (!selectedSpaceId || focusRequest.current !== selectedSpaceId || focusNewNoteTitle || !currentTabs.active) return
    const bound = editorFor(activeEditorRef.current, { spaceId: selectedSpaceId, noteId: currentTabs.active })
    if (!bound) return
    focusRequest.current = null
    bound.focus()
  })

  const splitRatio = currentPair?.ratio ?? 50
  const restoreSplitRatio = useCallback(() => {
    if (!splitShown) return
    const group = splitGroup.current
    const layout = group?.getLayout()
    // The group still has one panel until the new pane finishes registering.
    if (layout?.main !== undefined && layout.side !== undefined && Math.abs(layout.main - splitRatio) > 0.01)
      group?.setLayout({ main: splitRatio, side: 100 - splitRatio })
  }, [splitShown, splitRatio, splitGroup])
  useLayoutEffect(restoreSplitRatio, [restoreSplitRatio])

  // Catch missed push events without transferring the full document history.
  useEffect(() => {
    if (!selectedSpaceId || !selectedNoteId || !selectedNote) return
    const spaceId = selectedSpaceId
    const noteId = selectedNoteId
    let busy = false
    let cancelled = false
    const interval = setInterval(async () => {
      const editor = editorRef.current
      const reload = reloadRef.current
      const epoch = reloadEpochRef.current
      if (!editor || editor.noteId !== noteId || editor.spaceId !== spaceId || reload || busy) return
      const stateVector = editor.encodeStateVector()
      if (!stateVector) return
      busy = true
      try {
        const { update } = await call<{ update: string }>('notes.diff', { spaceId, noteId, stateVector })
        if (
          cancelled ||
          spaceIdRef.current !== spaceId ||
          noteIdRef.current !== noteId ||
          editorRef.current !== editor ||
          reloadEpochRef.current !== epoch
        )
          return
        if (update) editor.applyRemoteUpdate(update)
      } catch {
        // Ignore intermittent poll failures.
      } finally {
        busy = false
      }
    }, 5000)
    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [selectedSpaceId, selectedNoteId, selectedNote])

  const reloadOpenNote = useCallback(
    async (spaceId: string, noteId: string) => {
      const editor = editorRef.current
      if (!editor || editor.noteId !== noteId || editor.spaceId !== spaceId) return
      reloadEpochRef.current += 1
      const reload = {
        spaceId,
        noteId,
        updates: [...pendingSavesRef.current]
          .filter((p) => p.spaceId === spaceId && p.noteId === noteId)
          .map((p) => p.update)
      }
      // A second invalidation must retain edits acknowledged during the first read.
      if (reloadRef.current?.spaceId === spaceId && reloadRef.current.noteId === noteId) {
        reload.updates.push(...reloadRef.current.updates)
      }
      reloadRef.current = reload
      try {
        const { update } = await call<{ update: string }>('notes.diff', { spaceId, noteId, stateVector: 'AA==' })
        if (
          reloadRef.current !== reload ||
          spaceIdRef.current !== spaceId ||
          noteIdRef.current !== noteId ||
          editorRef.current !== editor
        )
          return
        if (update) editor.reload(update, reload.updates)
      } catch (e) {
        if (reloadRef.current === reload && spaceIdRef.current === spaceId && noteIdRef.current === noteId)
          setError(userMessage(e))
      } finally {
        if (reloadRef.current === reload) reloadRef.current = null
      }
    },
    [setError]
  )

  useEffect(() => {
    function onBlur() {
      flush()
    }
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [flush])

  useEffect(() => {
    let spaceRefresh: ReturnType<typeof setTimeout> | undefined
    const off = onEvent((name, data) => {
      // Global quick-capture hotkey (or tray / --quick-note): new note, editor focused.
      if (name === 'quick-note') {
        quickNoteRef.current()
        return
      }
      // Quit: save everything pending, then tell main whether it may close the core.
      if (name === 'app.flush') {
        void flushForQuit().then((unsaved) => {
          call('app.flushed', { unsaved }).catch(() => {})
        })
        return
      }
      // peernotes:// links from the OS (cold start, second instance, open-url).
      if (name === 'command') {
        const d = data as { command?: string; url?: string } | undefined
        if (d?.command !== 'open-url') return
        const code = parseJoinLink(d.url)
        if (code === null) {
          addToast({ message: 'That isn’t a PeerNotes code.' })
          return
        }
        setJoinCode(code)
        setJoinOpen(true)
        return
      }
      // Remote Yjs update for the open note: merge it into the live editor
      // (applied with a remote origin, so it is never echoed back).
      if (name === 'note.remoteUpdate') {
        const d = data as { spaceId?: string; noteId?: string; update?: string } | undefined
        if (!d || !d.update) return
        if (d.spaceId !== spaceIdRef.current || d.noteId !== noteIdRef.current || reloadRef.current) return
        const editor = editorRef.current
        if (editor?.spaceId === d.spaceId && editor.noteId === d.noteId) editor.applyRemoteUpdate(d.update)
        return
      }
      if (name === 'note.reload') {
        const d = data as { spaceId?: string; noteIds?: string[] } | undefined
        const noteId = noteIdRef.current
        if (!d?.spaceId || d.spaceId !== spaceIdRef.current || !noteId) return
        if (d.noteIds && !d.noteIds.includes(noteId)) return
        void reloadOpenNote(d.spaceId, noteId)
        return
      }
      // Live lists (P0-3): reload on core change events, keeping the selection.
      if (name === 'spaces.changed') {
        if ((data as { access?: string } | undefined)?.access === 'person-removed') {
          addToast({ message: spaceAccessMessage('person-removed') })
        }
        loadSpaces().catch(() => {})
        return
      }
      if (name === 'account.changed') {
        // Device presence changed — the sync line may need a new state.
        loadDevices().catch(() => {})
        return
      }
      if (name === 'space.changed') {
        const d = data as { spaceId?: string } | undefined
        const spaceId = d?.spaceId
        if (!spaceId) return
        if (spaceRefresh === undefined) {
          spaceRefresh = setTimeout(() => {
            spaceRefresh = undefined
            void loadSpaces().catch(() => {})
          }, 500)
        }
        if (spaceId !== spaceIdRef.current) return
        setSpaces((prev) =>
          prev.map((space) => (space.spaceId === spaceId ? { ...space, memberCount: undefined } : space))
        )
        void loadFolders(spaceId).then((list) => {
          if (list && spaceId === spaceIdRef.current) void loadNotes(spaceId, selectedFolderIdRef.current)
        })
        void loadSpaceNotes(spaceId)
      }
    })
    return () => {
      off()
      clearTimeout(spaceRefresh)
    }
  }, [loadSpaces, loadFolders, loadNotes, loadSpaceNotes, loadDevices, flushForQuit, addToast, reloadOpenNote])

  // Record every note the person opens so Back / Forward can return to it.
  useEffect(() => {
    const active = currentTabs.active
    if (!active) return
    const nav = navRef.current
    if (nav.suppress) {
      nav.suppress = false
      return
    }
    if (nav.entries[nav.index]?.noteId === active) return
    nav.entries = nav.entries.slice(0, nav.index + 1)
    const folderId = spaceNotes.find((note) => note.noteId === active)?.folderId ?? selectedFolderIdRef.current
    nav.entries.push({ noteId: active, folderId })
    if (nav.entries.length > 100) nav.entries.shift()
    nav.index = nav.entries.length - 1
    setNavTick((t) => t + 1)
    // Only changing notes adds a history entry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTabs.active])

  // "Open notes in" applies when a note is opened.
  useEffect(() => {
    if (selectedNoteId) setEditorMode(openIn)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedNoteId])

  // Wait for the destination's preferred mode so entering Reading keeps the jump.
  useEffect(() => {
    const pending = pendingJumpRef.current
    if (
      !pending ||
      selectedSpaceId !== pending.spaceId ||
      currentTabs.active !== pending.noteId ||
      activeMode !== openIn
    )
      return
    const editor = editorFor(activeEditorRef.current, pending)
    if (!editor) return
    pendingJumpRef.current = null
    const line = 'heading' in pending ? headingLineFor(editor.getText(), pending.heading) : pending.line
    if (line !== null) editor.scrollToLine(line)
  })

  async function goInHistory(delta: -1 | 1) {
    const nav = navRef.current
    const target = nav.entries[nav.index + delta]
    if (!target || !selectedSpaceId) return
    nav.index += delta
    if (target.noteId !== currentTabs.active) nav.suppress = true
    setSelectedFolderId(target.folderId)
    await openNoteInTabs(target.noteId)
    setNavTick((t) => t + 1)
  }

  const writingPane = sideActive ? 'side' : 'main'
  const aiWriting = useAiWriting({
    activePane: writingPane,
    sources: {
      main:
        mainNote && mainNote.noteId === selectedNoteId && titleSpaceIdRef.current === selectedSpaceId
          ? { note: mainNote, editor: editorRef, title: titleInputRef }
          : null,
      side:
        side.note && side.note.noteId === visibleRight
          ? { note: side.note, editor: side.editorRef, title: side.titleInputRef }
          : null
    },
    space: selectedSpace,
    writable,
    folders: folderLoadedSpace === selectedSpaceId ? folders : [],
    openSettings: () => {
      setSettingsSection(AI_WRITING_SECTION)
      setSettingsOpen(true)
    },
    flush,
    hasUnsent: (noteId) => saveQueue.hasUnsent(noteId),
    rename: renameElsewhere,
    refresh: ({ spaceId, noteId }) => {
      if (spaceId !== spaceIdRef.current) return
      void loadSpaceNotes(spaceId)
      void loadNotes(spaceId, selectedFolderIdRef.current)
      if (noteId === noteIdRef.current) void loadNote(spaceId, noteId)
      if (noteId === shownSplitRef.current?.noteId) void refreshSide()
    }
  })

  function writingMenu(pane: WritingPane) {
    return (
      <AiWritingMenu
        actions={aiWriting.menu?.pane === pane ? aiWriting.menu.actions : null}
        language={aiWriting.language}
        onOpenChange={(open) => (open ? void aiWriting.openMenu(pane) : aiWriting.closeMenu())}
        onAction={(action, language) => aiWriting.choose(pane, action, language)}
      />
    )
  }

  // What the `when` conditions of the shared commands are evaluated against.
  const commandContext = useMemo<CommandContext>(
    () => ({
      space: !!selectedSpace,
      note: !!activeNote,
      writable,
      handwritten,
      reading: activeMode === 'reading',
      editable: !!activeNote && !handwritten && writable && activeMode !== 'reading',
      aiSelection: activeMode !== 'reading' && (sideActive ? side.context : editorContext)?.hasSelection === true,
      navBack: navRef.current.index > 0,
      navForward: navRef.current.index < navRef.current.entries.length - 1,
      spaceAdmin: selectedSpace?.role === 'admin',
      spaceOwner: !!account && selectedSpace?.person === account.personId,
      sharedSpace: !!selectedSpace && selectedSpace.kind !== 'personal'
    }),
    // navTick changes whenever the history does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      selectedSpace,
      activeNote,
      handwritten,
      writable,
      activeMode,
      navTick,
      account?.personId,
      sideActive,
      side.context,
      editorContext
    ]
  )

  // Titles for the editor's [[ autocomplete: every note in the open space.
  const getNoteTitles = useCallback(async (): Promise<string[]> => {
    const spaceId = spaceIdRef.current
    if (!spaceId) return []
    try {
      const list = await call<NoteSummary[]>('notes.list', { spaceId })
      return list.filter((n) => !n.deleted && n.name).map((n) => n.name)
    } catch {
      return []
    }
  }, [])

  // Does this device hold any notes of the person's own? Decided once spaces
  // are known (an empty list means the backend is still starting).
  useEffect(() => {
    if (hasNotes !== null || spaces.length === 0) return
    let cancelled = false
    ;(async () => {
      let any = false
      for (const s of spaces) {
        try {
          const ns = await call<NoteSummary[]>('notes.list', { spaceId: s.spaceId })
          // The seeded welcome note does not count as the person's own notes.
          if (ns.some((n) => !n.deleted && n.name !== 'Welcome to PeerNotes')) {
            any = true
            break
          }
        } catch {
          any = true // unreadable: treat as having notes, never as empty
          break
        }
      }
      if (!cancelled) setHasNotes(any)
    })()
    return () => {
      cancelled = true
    }
  }, [spaces, hasNotes])

  // First run: a fresh install with no account yet, or a restore that is
  // still waiting for other devices. Latched so the flow is not torn down
  // halfway when the account gains a name.
  useEffect(() => {
    if (firstRun || onboarded || loading || !account || hasNotes === null) return
    const restoring = account.account.state !== 'ready'
    const fresh = !account.displayName && !account.phraseSaved && !account.phraseShown && !hasNotes
    if (restoring || fresh) {
      restoringAtStartRef.current = restoring
      setFirstRun(true)
    }
  }, [firstRun, onboarded, loading, account, hasNotes])

  const finishFirstRun = useCallback(() => {
    setFirstRun(false)
    setOnboarded(true)
    setSelectedSpaceId(null)
    void refreshAccount()
    void loadDevices()
    void loadSpaces().catch(() => {}) // loadSpaces displays the read error.
  }, [refreshAccount, loadDevices, loadSpaces])
  const keymap = useMemo(() => buildKeymap(), [])

  // Capture phase, so Ctrl+N, Ctrl+B ... work while the editor has focus and
  // CodeMirror's own bindings (Ctrl+I selects the parent syntax node, Ctrl+L
  // selects the line) never see a chord that is a PeerNotes command.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (document.fullscreenElement?.classList.contains('ink-reader')) return
      const chord = chordForEvent(e)
      if (!chord) return
      const commandId = keymap.get(chord)
      if (!commandId) return
      // While a dialog is open the keys belong to the dialog.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      // Formatting needs the editor to have focus (not the title box).
      if (getCommand(commandId)?.when === 'editable' && ![editorRef, sideEditorRef].some((r) => r.current?.hasFocus()))
        return
      if (
        commandId === 'note.delete' &&
        (isEditableTarget() || document.activeElement?.closest('button.peernotes-img-wrap, button.pn-attachment-open'))
      )
        return
      if (
        (commandId === 'note.delete' || commandId === 'note.rename') &&
        // Rows in the sidebar handle these keys for themselves; never act on the open note from there.
        document.activeElement?.closest('.sidebar')
      )
        return
      if (!run(commandId)) return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [keymap, sideEditorRef])

  // F6 and Shift+F6 cycle focus between visible panes.
  useEffect(() => {
    const PANE_SELECTORS = ['.sidebar', '.notes-column', '.editor-column', '.panel-side .editor-column', '.right-panel']
    function onF6(e: KeyboardEvent) {
      if (document.fullscreenElement?.classList.contains('ink-reader')) return
      if (e.key !== 'F6') return
      if (e.ctrlKey || e.altKey || e.metaKey) return
      // While a dialog or menu is open, its layer owns the keys.
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      const panes = PANE_SELECTORS.map((sel) => document.querySelector<HTMLElement>(sel)).filter(
        (el): el is HTMLElement => el !== null && el.getClientRects().length > 0
      )
      if (panes.length === 0) return
      e.preventDefault()
      const direction = e.shiftKey ? -1 : 1
      // The notes column sits inside the sidebar: take the innermost pane that holds focus.
      let index = panes.map((pane) => pane.contains(document.activeElement)).lastIndexOf(true)
      if (index === -1 && e.shiftKey) index = 0
      panes[(index + direction + panes.length) % panes.length].focus()
    }
    window.addEventListener('keydown', onF6, true)
    return () => window.removeEventListener('keydown', onF6, true)
  }, [])

  /** Run a command on a specific row (context menus) instead of on the open note. */
  function runOn(id: CommandId, target: { note?: NoteSummary; folderId?: string | null }) {
    commandTargetRef.current = target
    try {
      run(id, { ignoreWhen: true })
    } finally {
      commandTargetRef.current = null
    }
  }

  // Register every command handler (re-run each render so closures stay fresh).
  // The coverage test checks that every shared and desktop command has a handler.
  useEffect(() => {
    const target = () => commandTargetRef.current
    const format = (kind: Parameters<NonNullable<typeof editorRef.current>['format']>[0]) => () =>
      activeEditorRef.current?.format(kind)

    registerCommand('note.new', () => {
      const t = target()
      if (t?.folderId) void createNoteIn(t.folderId)
      else void createNote()
    })
    registerCommand('daily.open', () => {
      void openDailyNote()
    })
    registerCommand('folder.new', () => {
      if (!selectedSpaceId || !writable) return
      setFolderNameError(null)
      setNameDialog({ kind: 'create-folder', parentId: null })
    })
    registerCommand('note.pin', () => {
      const t = target()
      if (t?.note) void togglePinFor(t.note.noteId, t.note.pinned)
      else void togglePin()
    })
    registerCommand('note.rename', () => {
      const note = target()?.note ?? activeNote
      if (note) requestRenameNote(note)
    })
    registerCommand('note.move', () => {
      const note = target()?.note ?? activeNote
      if (note) requestMoveNote(note)
    })
    registerCommand('note.delete', () => {
      const t = target()
      if (t?.note) void deleteNoteById(t.note)
      else void deleteNote()
    })
    registerCommand('palette.open', () => {
      setPaletteMode('command')
      setPaletteOpen(true)
    })
    registerCommand('quick.open', () => {
      setPaletteMode('note')
      setPaletteOpen(true)
    })
    registerCommand('search.full', () => {
      setPaletteMode('search')
      setPaletteOpen(true)
    })
    registerCommand('aiWriting.open', () => void aiWriting.openMenu(writingPane))
    registerCommand('aiWriting.tidy', () => void aiWriting.start(writingPane, 'tidy'))
    registerCommand('aiWriting.summary', () => void aiWriting.start(writingPane, 'summary'))
    registerCommand('aiWriting.tasks', () => void aiWriting.start(writingPane, 'tasks'))
    registerCommand('aiWriting.title', () => void aiWriting.start(writingPane, 'title'))
    registerCommand('aiWriting.folder', () => void aiWriting.start(writingPane, 'folder'))
    registerCommand('aiWriting.grammar', () => void aiWriting.start(writingPane, 'grammar'))
    registerCommand('aiWriting.shorten', () => void aiWriting.start(writingPane, 'shorten'))
    registerCommand('aiWriting.expand', () => void aiWriting.start(writingPane, 'expand'))
    registerCommand('aiWriting.translate', () => void aiWriting.start(writingPane, 'translate'))
    registerCommand('settings.open', () => setSettingsOpen(true))
    registerCommand('profile.open', () => setProfileOpen(true))
    if (import.meta.env.DEV) registerCommand('ui.gallery', () => setGalleryOpen(true))
    registerCommand('theme.change', () => {
      setSettingsSection('Appearance')
      setSettingsOpen(true)
    })
    registerCommand('mode.live', () => setActiveMode('live'))
    registerCommand('mode.source', () => setActiveMode('source'))
    registerCommand('mode.reading', sideActive ? side.onToggleMode : toggleEditorMode)
    registerCommand('editor.toggleFocus', () => {
      void setSetting('editor.focusMode', !getSetting<boolean>('editor.focusMode'))
    })
    registerCommand('editor.toggleTypewriter', () => {
      void setSetting('editor.typewriterScrolling', !getSetting<boolean>('editor.typewriterScrolling'))
    })
    // Sidebar / View menu. In Focus, the sidebar toggle leaves Focus first.
    registerCommand('sidebar.toggle', () => {
      if (layout === 'focus') {
        setLayoutMode(lastPaneLayoutRef.current)
        return
      }
      setSidebarOpen((v) => !v)
    })
    registerCommand('layout.three', () => setLayoutMode('three'))
    registerCommand('layout.two', () => setLayoutMode('two'))
    registerCommand('layout.focus', () => toggleFocus())
    registerCommand('panel.right', () => toggleRightPanel())
    registerCommand('split.toggle', () => {
      if (!selectedSpaceId) return
      if (currentPair) {
        void changeTabs((prev) => changePair(prev, selectedSpaceId, currentPair.left, 'separate'), selectedSpaceId)
      } else if (pickerOpen) {
        setSplitPicker(null)
      } else {
        const noteId = currentTabs.active
        const recent = navRef.current.entries.map((entry) => entry.noteId).reverse()
        const other = [...recent, ...currentTabs.ids].find(
          (id) => id !== noteId && spaceNotes.some((note) => note.noteId === id)
        )
        if (other) void openToSide(other)
        else
          void flush().then(() => {
            if (selectedSpaceId === spaceIdRef.current) setSplitPicker({ spaceId: selectedSpaceId, noteId })
          })
      }
    })
    registerCommand('space.new', () => setNameDialog({ kind: 'create-space' }))
    registerCommand('space.share', () => {
      if (!selectedSpace || selectedSpace.kind === 'personal') return
      setShareTarget(selectedSpace)
      setShareOpen(true)
    })
    registerCommand('space.join', () => {
      setJoinCode(undefined)
      setJoinOpen(true)
    })
    registerCommand('space.leave', () => {
      if (selectedSpace && selectedSpace.kind !== 'personal') requestLeaveSpace(selectedSpace)
    })
    registerCommand('space.delete', () => {
      if (!selectedSpace || selectedSpace.kind === 'personal') return
      requestDeleteSpace(selectedSpace)
    })
    registerCommand('members.open', () => {
      if (!selectedSpace || selectedSpace.kind === 'personal') return
      setShareTarget(selectedSpace)
      setShareOpen(true)
    })
    registerCommand('attachments.open', () => setAttachmentsOpen(true))
    registerCommand('note.history', openHistory)
    registerCommand('note.export', () => {
      const spaceId = selectedSpaceId
      const noteId = activeNote?.noteId
      if (!spaceId || !noteId) return
      setExportTarget((target) => target ?? { spaceId, noteId, noteTitles: spaceNotes.map((note) => note.name) })
    })
    registerCommand('fmt.bold', format('bold'))
    registerCommand('fmt.italic', format('italic'))
    registerCommand('fmt.strike', format('strike'))
    registerCommand('fmt.highlight', format('highlight'))
    registerCommand('fmt.code', format('code'))
    registerCommand('fmt.h1', format('h1'))
    registerCommand('fmt.h2', format('h2'))
    registerCommand('fmt.h3', format('h3'))
    registerCommand('task.toggle', format('task'))
    registerCommand('nav.back', () => {
      void goInHistory(-1)
    })
    registerCommand('nav.forward', () => {
      void goInHistory(1)
    })
    registerCommand('tab.new', () => {
      void createNote({ newTab: true })
    })
    registerCommand('tab.close', () => {
      const spaceId = spaceIdRef.current
      if (!spaceId) return
      void changeTabs((prev) => {
        const active = getSpaceTabsState(prev, spaceId).active
        if (!active) return prev
        return closeOneTab(prev, spaceId, active).snapshot
      }, spaceId)
    })
    registerCommand('tab.next', () => {
      const spaceId = spaceIdRef.current
      if (!spaceId) return
      void changeTabs((prev) => cycleTabNext(prev, spaceId), spaceId)
    })
    registerCommand('tab.previous', () => {
      const spaceId = spaceIdRef.current
      if (!spaceId) return
      void changeTabs((prev) => cycleTabPrevious(prev, spaceId), spaceId)
    })
    registerCommand('tab.1', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 1), spaceId)
    })
    registerCommand('tab.2', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 2), spaceId)
    })
    registerCommand('tab.3', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 3), spaceId)
    })
    registerCommand('tab.4', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 4), spaceId)
    })
    registerCommand('tab.5', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 5), spaceId)
    })
    registerCommand('tab.6', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 6), spaceId)
    })
    registerCommand('tab.7', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 7), spaceId)
    })
    registerCommand('tab.8', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 8), spaceId)
    })
    registerCommand('tab.9', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 9), spaceId)
    })
    registerCommand('tab.closeOthers', () => {
      const spaceId = spaceIdRef.current
      const active = spaceId ? getSpaceTabsState(tabs, spaceId).active : null
      if (!spaceId || !active) return
      void changeTabs((prev) => closeTabsOthers(prev, spaceId, active))
    })
    registerCommand('tab.closeRight', () => {
      const spaceId = spaceIdRef.current
      const active = spaceId ? getSpaceTabsState(tabs, spaceId).active : null
      if (!spaceId || !active) return
      void changeTabs((prev) => closeTabsRight(prev, spaceId, active))
    })
  })

  useEffect(() => {
    setCommandContext(commandContext)
  }, [commandContext])

  useEffect(() => {
    const w = window as unknown as { __peernotesCommands?: unknown; __peernotesSettings?: unknown }
    w.__peernotesCommands = {
      ids: desktopCommands().map((c) => c.id),
      missing: missingHandlers(),
      run: (id: string) => run(id as CommandId),
      context: commandContext
    }
    // The shown set comes from the schema's platform flags and the applied set
    // from the registered appliers: two sources, so a gap is a real failure.
    const shown = () => settingsFor('desktop').map((e) => e.key)
    w.__peernotesSettings = {
      get shown() {
        return shown()
      },
      get applied() {
        return appliedKeys()
      },
      get missing() {
        const applied = new Set(appliedKeys())
        return shown().filter((k) => !applied.has(k))
      },
      get unknown() {
        return Array.from(document.querySelectorAll('[data-setting-key]'))
          .map((el) => el.getAttribute('data-setting-key') ?? '')
          .filter((k) => !(k in settingsSchema))
      },
      get rendered() {
        return Array.from(document.querySelectorAll('[data-setting-key]')).map(
          (el) => el.getAttribute('data-setting-key') ?? ''
        )
      },
      get values() {
        return allSettingValues()
      },
      set: (key: string, value: unknown) => setSetting(key, value)
    }
  })

  async function submitCreateSpace(name: string) {
    setNameDialog(null)
    try {
      const { spaceId } = await call<{ spaceId: string }>('spaces.createShared', { name })
      const list = await loadSpaces()
      const created = list.find((s) => s.spaceId === spaceId)
      if (created) await selectSpace(spaceId)
    } catch (e) {
      setError(userMessage(e))
    }
  }

  function requestLeaveSpace(space: Space) {
    if (space.kind === 'personal') return
    if (space.person === account?.personId) {
      addToast({ message: 'You own this space. Use Delete space to remove it.' })
      return
    }
    setSpaceConfirm({ action: 'leave', spaceId: space.spaceId, name: space.name })
  }

  function requestDeleteSpace(space: Space) {
    if (space.kind === 'personal') return
    if (!account || space.person !== account.personId) {
      addToast({ message: errorMessages.OWNER_ONLY })
      return
    }
    setSpaceConfirm({ action: 'delete', spaceId: space.spaceId, name: space.name })
  }

  async function performSpaceConfirm() {
    const target = spaceConfirm
    setSpaceConfirm(null)
    if (!target) return
    try {
      const { pending } = await call<{ pending: boolean }>(
        target.action === 'leave' ? 'spaces.leave' : 'spaces.delete',
        { spaceId: target.spaceId }
      )
      if (pending) {
        addToast({ message: 'Space hidden. This device will keep a copy until the removal is confirmed.' })
      }
      const list = await loadSpaces()
      if (spaceIdRef.current === target.spaceId) {
        const next = list.find((s) => s.kind === 'personal') || list[0]
        if (next) await selectSpace(next.spaceId)
        else setSelectedSpaceId(null)
      }
    } catch (e) {
      setError(userMessage(e))
    }
  }

  async function submitCreateFolder(parentId: string | null, name: string) {
    if (!selectedSpaceId || !writable) return
    setFolderNameError(null)
    try {
      const { folderId } = await call<{ folderId: string }>('folders.create', {
        spaceId: selectedSpaceId,
        name,
        parentId
      })
      setNameDialog(null)
      if (parentId)
        setCollapsedFolders((prev) => {
          const next = new Set(prev)
          next.delete(parentId)
          return next
        })
      const list = await loadFolders(selectedSpaceId)
      const created = list?.find((f) => f.folderId === folderId)
      if (created) await selectFolder(folderId)
    } catch (e) {
      setFolderNameError(userMessage(e))
    }
  }

  async function createNoteIn(folderId: string, opts: { newTab?: boolean; focusBody?: boolean } = {}) {
    if (!selectedSpaceId || !writable) return
    const spaceId = selectedSpaceId
    await flush()
    try {
      const { noteId } = await call<{ noteId: string }>('notes.createText', {
        spaceId,
        folderId,
        name: 'Untitled',
        text: ''
      })
      await selectFolder(folderId)
      await loadNotes(spaceId, folderId)
      void loadSpaceNotes(spaceId)
      if (!opts.focusBody) titleSelectPendingRef.current = { spaceId, noteId }
      await openNoteInTabs(noteId, { newTab: opts.newTab ?? true, separate: opts.newTab === true })
      addToast({
        message: 'New note created.',
        durationMs: 6000,
        action: {
          label: 'Undo',
          onClick: safeUndo(
            async () => {
              await call('notes.delete', { spaceId, noteId })
              await loadNotes(spaceId, folderId)
              void loadSpaceNotes(spaceId)
              setTabs((prev) => tabsAfterUndoCreate(prev, spaceId, noteId))
            },
            (e) => addToast({ message: `Couldn’t undo. ${userMessage(e)}` })
          )
        }
      })
    } catch (e) {
      setError(userMessage(e))
    }
  }

  /**
   * Return a folder id to write a new note into: the selected folder, otherwise
   * the space's first root folder, otherwise a "Notes" folder created on the
   * spot. Returns null only when the space is unavailable or the call failed.
   */
  async function resolveWriteFolder(): Promise<string | null> {
    if (!selectedSpaceId) return null
    if (selectedFolderId) return selectedFolderId
    const roots = folders.filter((f) => !f.deleted && f.parentId === null)
    if (roots.length > 0) return roots[0].folderId
    try {
      const { folderId } = await call<{ folderId: string }>('folders.create', {
        spaceId: selectedSpaceId,
        name: 'Notes',
        parentId: null
      })
      await loadFolders(selectedSpaceId)
      return folderId
    } catch (e) {
      setError(userMessage(e))
      return null
    }
  }

  /** Today's date as YYYY-MM-DD in local time (what the daily note is named). */
  function localDateString(d = new Date()): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }

  /** Open (creating if needed) today's note in the "Daily" folder of the current space. */
  async function openDailyNote() {
    if (!selectedSpaceId) return
    const spaceId = selectedSpaceId
    await flush()
    try {
      const { noteId, folderId, created } = await call<{ noteId: string; folderId: string; created: boolean }>(
        'daily.open',
        { spaceId, date: localDateString() }
      )
      await loadFolders(spaceId)
      await selectFolder(folderId)
      await loadNotes(spaceId, folderId)
      void loadSpaceNotes(spaceId)
      await openNoteInTabs(noteId)
      if (created) addToast({ message: 'Started today’s note.' })
    } catch (e) {
      setError(userMessage(e))
    }
  }

  async function createNote(opts: { newTab?: boolean; focusBody?: boolean } = {}) {
    if (!selectedSpaceId || !writable) return
    const folderId = await resolveWriteFolder()
    if (!folderId) return
    await createNoteIn(folderId, opts)
  }

  // Updated every render so the event listener always sees fresh state.
  quickNoteRef.current = () => {
    void createNote({ focusBody: true })
  }

  /** Scroll the open note to the heading named `heading`, if it has one. */
  function jumpToHeading(heading: string, editor = activeEditorRef.current) {
    const line = headingLineFor(editor?.getText() ?? '', heading)
    if (line !== null) editor?.scrollToLine(line)
  }

  /**
   * Open the note named `target` (a `[[wikilink]]`, optionally `Note#Heading`
   * or `#Heading`), asking before creating a missing note.
   */
  async function openWikilink(target: string, confirmed = false) {
    if (!selectedSpaceId) return
    const { page, heading } = splitWikilinkTarget(target)
    const name = page.trim()
    if (!name) {
      if (heading) jumpToHeading(heading)
      return
    }
    try {
      const all = await call<NoteSummary[]>('notes.list', { spaceId: selectedSpaceId })
      if (spaceIdRef.current !== selectedSpaceId) return
      const match = all.find((n) => !n.deleted && (n.name || '').toLowerCase() === name.toLowerCase())
      if (match) {
        if (match.noteId === currentTabs.active) {
          if (heading) jumpToHeading(heading)
          return
        }
        const destination = { spaceId: selectedSpaceId, noteId: match.noteId }
        const editor = editorFor(editorRef.current, destination) ?? editorFor(sideEditorRef.current, destination)
        pendingJumpRef.current = heading && !editor ? { ...destination, heading } : null
        if (heading && editor) jumpToHeading(heading, editor)
        await openNoteInTabs(match.noteId)
        return
      }
      if (!writable) {
        addToast({ message: `There’s no note called “${name}”.` })
        return
      }
      if (!confirmed) {
        setPendingWikilink({ target, name, spaceId: selectedSpaceId })
        return
      }
      const folderId = await resolveWriteFolder()
      if (!folderId || spaceIdRef.current !== selectedSpaceId) return
      const { noteId } = await call<{ noteId: string }>('notes.createText', {
        spaceId: selectedSpaceId,
        folderId,
        name,
        text: ''
      })
      if (spaceIdRef.current !== selectedSpaceId) return
      await selectFolder(folderId)
      await loadNotes(selectedSpaceId, folderId)
      void loadSpaceNotes(selectedSpaceId)
      await openNoteInTabs(noteId, { newTab: true })
      addToast({ message: `Created “${name}”.` })
    } catch (e) {
      setError(userMessage(e))
    }
  }

  /** Open an external http(s) link in the system browser (asks first). */
  function openLink(href: string) {
    const url = href.trim()
    if (!/^https?:\/\//i.test(url)) return
    setPendingLink(url)
  }

  function openHistory() {
    if (!selectedSpaceId || !activeNote) return
    const target = { spaceId: selectedSpaceId, noteId: activeNote.noteId, name: activeNote.name, canWrite: writable }
    void flush().then(() => setHistory(target))
  }

  const onImageError = (error: unknown) => setError(userMessage(error))

  async function readSavedNote(target: NoteTarget) {
    const currentEditor = () => editorFor(editorRef.current, target) ?? editorFor(sideEditorRef.current, target)
    const previousText = currentEditor()?.getText()
    await flush()
    const note = await call<Note>('notes.get', { ...target, commitPending: true })
    const editorText = currentEditor()?.getText() ?? previousText
    if (
      note.deleted ||
      saveQueue.hasUnsent(target.noteId) ||
      [...pendingSavesRef.current].some((p) => p.spaceId === target.spaceId && p.noteId === target.noteId) ||
      (editorText !== undefined && editorText !== note.body)
    ) {
      setError('The note changed or has unsaved edits. Save the note and try again.')
      return null
    }
    return note
  }

  async function togglePin() {
    if (!activeNote) return
    await flush()
    await togglePinFor(activeNote.noteId, activeNote.pinned)
  }

  async function duplicateNote() {
    if (!selectedSpaceId || !activeNote || !writable) return
    const target = { spaceId: selectedSpaceId, noteId: activeNote.noteId }
    try {
      const note = await readSavedNote(target)
      if (!note) return
      const name = (note.name || 'Untitled') + ' copy'
      const { noteId } = await call<{ noteId: string }>('notes.createText', {
        spaceId: selectedSpaceId,
        folderId: note.folderId,
        name,
        text: note.body
      })
      if (target.spaceId === spaceIdRef.current) {
        if (selectedFolderIdRef.current) await loadNotes(target.spaceId, selectedFolderIdRef.current)
        void loadSpaceNotes(target.spaceId)
        if (target.spaceId === spaceIdRef.current) await openNoteInTabs(noteId, { newTab: true })
      }
      addToast({ message: `Duplicated as “${name}”.` })
    } catch (e) {
      setError(userMessage(e))
    }
  }

  async function removeAttachmentFromNote(hash: string) {
    if (!selectedSpaceId || !activeNote || !writable) return
    const target = { spaceId: selectedSpaceId, noteId: activeNote.noteId }
    try {
      const note = await readSavedNote(target)
      if (!note) return
      const text = note.body
      const escaped = hash.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const withoutAttachment = text.replace(new RegExp(`\\s*!?\\[[^\\]]*\\]\\(attachment:${escaped}\\)`, 'g'), '')
      if (withoutAttachment === text) return
      const cleaned = withoutAttachment.replace(/\n{3,}/g, '\n\n').trim()
      await call('notes.updateText', { ...target, text: cleaned, expectedText: text })
      addToast({ message: 'Removed attachment from note.' })
    } catch (e) {
      setError(userMessage(e))
    }
  }

  async function togglePinFor(noteId: string, pinned: boolean) {
    if (!selectedSpaceId) return
    try {
      await call('notes.pin', { spaceId: selectedSpaceId, noteId, pinned: !pinned })
      if (selectedFolderId) await loadNotes(selectedSpaceId, selectedFolderId)
      if (selectedNoteId === noteId) await loadNote(selectedSpaceId, noteId)
      else await side.refresh()
    } catch (e) {
      setError(userMessage(e))
    }
  }

  /** Delete a note now (after any confirmation): soft-delete, refresh, close tab, undo toast. */
  async function performDeleteNote(noteId: string, name: string) {
    const spaceId = spaceIdRef.current
    if (!spaceId || !writable) return
    await flush()
    try {
      await call('notes.delete', { spaceId, noteId })
      if (selectedFolderIdRef.current) await loadNotes(spaceId, selectedFolderIdRef.current)
      void loadSpaceNotes(spaceId)
      setTabs((prev) => closeOneTab(prev, spaceId, noteId).snapshot)
      addToast({
        message: `“${name}” deleted.`,
        durationMs: 6000,
        action: {
          label: 'Undo',
          onClick: safeUndo(
            async () => {
              await call('notes.restore', { spaceId, noteId })
              if (selectedFolderIdRef.current) await loadNotes(spaceId, selectedFolderIdRef.current)
            },
            (e) => addToast({ message: `Couldn’t undo. ${userMessage(e)}` })
          )
        }
      })
    } catch (e) {
      setError(userMessage(e))
    }
  }

  /** The single note-delete entry point: confirm first, then delete. */
  function requestDeleteNote(noteId: string, name: string) {
    if (confirmDelete) {
      setConfirmNote({ noteId, name })
    } else {
      void performDeleteNote(noteId, name)
    }
  }

  function deleteNote() {
    if (!activeNote) return
    requestDeleteNote(activeNote.noteId, activeNote.name || 'Untitled')
  }

  function deleteNoteById(note: NoteSummary) {
    requestDeleteNote(note.noteId, note.name || 'Untitled')
  }

  function requestRenameNote(note: NoteSummary) {
    if (!selectedSpaceId || !writable) return
    setNameDialog({ kind: 'rename-note', note })
  }

  async function submitRenameNote(note: NoteSummary, name: string) {
    setNameDialog(null)
    if (!selectedSpaceId || !writable) return
    try {
      await renameElsewhere(selectedSpaceId, note.noteId, name)
      // The new name replaces whatever was typed in the open note's title.
      if (titleNoteIdRef.current === note.noteId) titleDirtyRef.current = false
      if (selectedFolderId) await loadNotes(selectedSpaceId, selectedFolderId)
      if (selectedNoteId === note.noteId) await loadNote(selectedSpaceId, note.noteId)
    } catch (e) {
      setError(userMessage(e))
    }
  }

  function requestMoveNote(note: NoteSummary) {
    if (!selectedSpaceId || !writable) return
    setMoveDialog(note)
  }

  async function submitMoveNote(folderId: string) {
    if (!moveDialog || !selectedSpaceId || !writable) return
    setMoveDialog(null)
    try {
      await call('notes.move', { spaceId: selectedSpaceId, noteId: moveDialog.noteId, folderId })
      await loadSpaceNotes(selectedSpaceId)
      if (selectedFolderId) await loadNotes(selectedSpaceId, selectedFolderId)
      if (selectedNoteId === moveDialog.noteId) {
        setSelectedNoteId(null)
        setSelectedNote(null)
      }
      const folder = folders.find((f) => f.folderId === folderId)
      addToast({ message: `Moved to “${folder?.name || 'Untitled'}”.` })
    } catch (e) {
      setError(userMessage(e))
    }
  }

  // --- Drag-and-drop ---------------------------------------------------------
  // Notes and folders can be dragged: notes onto a folder (notes.move), folders
  // onto another folder (folders.update parentId) or onto the space root
  // (folders.update parentId = null). The core already enforces the folder
  // cycle rule, so dropping a folder into its own descendant is rejected there;
  // we also skip it client-side for a clear drop cursor.

  /** Move a note (by id) into a folder, then refresh the current lists. */
  async function moveNoteToFolder(noteId: string, folderId: string) {
    if (!selectedSpaceId || !writable) return
    try {
      await call('notes.move', { spaceId: selectedSpaceId, noteId, folderId })
      await loadSpaceNotes(selectedSpaceId)
      if (selectedFolderId) await loadNotes(selectedSpaceId, selectedFolderId)
      if (selectedNoteId === noteId) {
        setSelectedNoteId(null)
        setSelectedNote(null)
      }
      const folder = folders.find((f) => f.folderId === folderId)
      addToast({ message: `Moved to “${folder?.name || 'Untitled'}”.` })
    } catch (e) {
      setError(userMessage(e))
    }
  }

  /** Move a folder under a new parent (null = space root). */
  async function moveFolderToParent(folderId: string, parentId: string | null) {
    if (!selectedSpaceId || !writable) return
    try {
      await call('folders.update', { spaceId: selectedSpaceId, folderId, parentId })
      await loadFolders(selectedSpaceId)
    } catch (e) {
      setError(userMessage(e))
    }
  }

  const handleDragEnd = useCallback(() => {
    setDragPayload(null)
    setDropTarget(null)
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleDragEnd()
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('dragend', handleDragEnd)
    window.addEventListener('drop', handleDragEnd)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('dragend', handleDragEnd)
      window.removeEventListener('drop', handleDragEnd)
    }
  }, [handleDragEnd])

  const splitDropZone = (side: PaneSide) =>
    dragPayload &&
    dragPayload.kind !== 'folder' &&
    mainId &&
    (currentPair || dragPayload.noteId !== mainId) &&
    !narrow ? (
      <div
        className={`split-drop-zone drop-${side}${splitShown ? '' : ' split-drop-edge'}`}
        aria-hidden="true"
        onDragOver={(e) => {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
        }}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          handleDragEnd()
          void openToSide(dragPayload.noteId, side)
        }}
      >
        {side === 'left' ? 'Open on the left' : 'Open on the right'}
      </div>
    ) : null

  const isFolderDescendant = useCallback(
    (dragged: string, target: string) =>
      isSelfOrDescendant(dragged, target, new Map(folders.map((f) => [f.folderId, f]))),
    [folders]
  )

  const handleFolderDragOver = useCallback(
    (e: React.DragEvent, folderId: string) => {
      if (!writable || !dragPayload) return
      if (dragPayload.kind === 'tab') return
      // A note can drop onto any folder; a folder cannot drop into itself or
      // its own descendant (which would be a cycle).
      if (dragPayload.kind === 'folder' && isFolderDescendant(dragPayload.folderId, folderId)) {
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'none'
        setDropTarget(null)
        return
      }
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      e.stopPropagation()
      if (dropTarget?.kind !== 'folder' || dropTarget.folderId !== folderId) {
        setDropTarget({ kind: 'folder', folderId })
      }
    },
    [writable, dragPayload, isFolderDescendant, dropTarget]
  )

  const handleFolderDragLeave = useCallback((e: React.DragEvent, folderId: string) => {
    // dragleave fires when moving over a child element; only clear when the
    // pointer really left this row.
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDropTarget((prev) => (prev?.kind === 'folder' && prev.folderId === folderId ? null : prev))
  }, [])

  const handleFolderDrop = useCallback(
    (e: React.DragEvent, folderId: string) => {
      e.preventDefault()
      e.stopPropagation()
      const payload = dragPayload
      handleDragEnd()
      if (!payload || !writable) return
      if (payload.kind === 'note') {
        void moveNoteToFolder(payload.noteId, folderId)
      } else if (payload.kind === 'folder') {
        if (isFolderDescendant(payload.folderId, folderId)) return
        void moveFolderToParent(payload.folderId, folderId)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Keep the drop handler stable across renders that leave the drag state and folder tree unchanged.
    [dragPayload, handleDragEnd, writable, isFolderDescendant]
  )

  const handleRootDragOver = useCallback(
    (e: React.DragEvent) => {
      if (!writable || !dragPayload) return
      // Only folders can be un-nested to the space root; notes always live in
      // a folder.
      if (dragPayload.kind !== 'folder') return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      if (dropTarget?.kind !== 'root') setDropTarget({ kind: 'root' })
    },
    [writable, dragPayload, dropTarget]
  )

  const handleRootDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      const payload = dragPayload
      handleDragEnd()
      if (!payload || payload.kind !== 'folder' || !writable) return
      void moveFolderToParent(payload.folderId, null)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Keep the root drop handler stable while the drag state and write access are unchanged.
    [dragPayload, handleDragEnd, writable]
  )

  function requestRenameFolder(folder: Folder) {
    if (!selectedSpaceId || !writable) return
    setFolderNameError(null)
    setNameDialog({ kind: 'rename-folder', folder })
  }

  async function submitRenameFolder(folder: Folder, name: string) {
    setFolderNameError(null)
    if (!selectedSpaceId || !writable) return
    try {
      await call('folders.update', {
        spaceId: selectedSpaceId,
        folderId: folder.folderId,
        name
      })
      setNameDialog(null)
      await loadFolders(selectedSpaceId)
    } catch (e) {
      setFolderNameError(userMessage(e))
    }
  }

  function requestDeleteFolder(folder: Folder) {
    if (!selectedSpaceId || !writable) return
    setConfirmFolder(folder)
  }

  async function submitDeleteFolder() {
    const folder = confirmFolder
    setConfirmFolder(null)
    if (!folder || !selectedSpaceId || !writable) return
    const spaceId = selectedSpaceId
    try {
      await call('folders.delete', { spaceId, folderId: folder.folderId })
      await loadFolders(spaceId)
      await loadSpaceNotes(spaceId)
      if (spaceId === spaceIdRef.current) await loadNotes(spaceId, selectedFolderIdRef.current)
      addToast({
        message: `Folder “${folder.name || 'Untitled'}” deleted.`,
        durationMs: 6000,
        action: {
          label: 'Undo',
          onClick: safeUndo(
            async () => {
              await call('folders.restore', { spaceId, folderId: folder.folderId })
              await loadFolders(spaceId)
              await loadSpaceNotes(spaceId)
              if (spaceIdRef.current === spaceId) {
                await selectFolder(folder.folderId)
                await loadNotes(spaceId, folder.folderId)
              }
            },
            (e) => addToast({ message: `Couldn’t undo. ${userMessage(e)}` })
          )
        }
      })
    } catch (e) {
      setError(userMessage(e))
    }
  }

  // Folders whose subfolders are hidden; remembered across restarts.
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem('peernotes.collapsedFolders')
      return new Set(raw ? (JSON.parse(raw) as string[]) : [])
    } catch {
      return new Set()
    }
  })

  const toggleFolderCollapsed = useCallback((folderId: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev)
      if (next.has(folderId)) next.delete(folderId)
      else next.add(folderId)
      return next
    })
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem('peernotes.collapsedFolders', JSON.stringify([...collapsedFolders]))
    } catch {
      /* Storage can be unavailable. */
    }
  }, [collapsedFolders])

  useEffect(() => {
    if (!folderLoadedSpace || folderLoadError || folderLoadedSpace !== selectedSpaceId) return
    const byId = new Map(folders.map((f) => [f.folderId, f]))
    setCollapsedFolders((prev) => {
      // Keep other spaces' collapsed folders so they stay collapsed when the user comes back.
      // shortcut: ids of deleted folders stay in storage; prune per space if the list ever grows large.
      const next = new Set(prev)
      let parent = selectedFolderId ? byId.get(selectedFolderId)?.parentId : null
      const seen = new Set<string>()
      while (parent && !seen.has(parent)) {
        seen.add(parent)
        next.delete(parent)
        parent = byId.get(parent)?.parentId
      }
      return next.size === prev.size && [...next].every((id) => prev.has(id)) ? prev : next
    })
  }, [folders, selectedFolderId, folderLoadError, folderLoadedSpace, selectedSpaceId])

  const [panelLayouts, setPanelLayouts] = useState<Record<PaneLayout, Record<string, number>>>(() => ({
    three: { ...DEFAULT_PANEL_LAYOUTS.three },
    two: { ...DEFAULT_PANEL_LAYOUTS.two }
  }))

  // Old profiles stored panel sizes under the removed A/B/C keys and the old
  // `peernotes.panelLayouts` key. The new layout uses a fresh key so everyone
  // starts from the new defaults.
  useEffect(() => {
    try {
      const raw = localStorage.getItem('peernotes.panelLayouts.v2')
      if (raw) setPanelLayouts(readStoredPanelLayouts(JSON.parse(raw)))
    } catch {
      // Ignore bad stored layout.
    }
  }, [])

  /** Switch to a View-menu layout; two and three keep the left column open. */
  const setLayoutMode = useCallback((next: LayoutMode) => {
    if (next !== 'focus') setSidebarOpen(true)
    if (next !== 'focus') lastPaneLayoutRef.current = next
    setLayout(next)
  }, [])

  /** Ctrl+.: toggle between Focus and the last pane layout. */
  const toggleFocus = useCallback(() => {
    if (layout === 'focus') {
      setLayoutMode(lastPaneLayoutRef.current)
      return
    }
    lastPaneLayoutRef.current = layout
    setLayout('focus')
  }, [layout, setLayoutMode])

  const toggleRightPanel = useCallback(() => {
    setRightOpen((v) => !v)
  }, [])

  const closeRightPanel = useCallback(() => setRightOpen(false), [])

  // Which panes are mounted.
  const hasLeft = layout !== 'focus'
  const leftKey: 'sidebar' | 'notes' | null = layout === 'three' ? 'sidebar' : layout === 'two' ? 'notes' : null
  const leftInline = hasLeft && !narrow && sidebarOpen && viewportWidth >= WIDE_BREAK
  const leftOverlayOpen = hasLeft && !leftInline && (sidebarOpen || (narrow && selectedNoteId === null))
  const showRightInline = rightOpen && layout !== 'focus' && viewportWidth >= RIGHT_BREAK
  const rightOverlayOpen = rightOpen && !showRightInline

  const wantsList = hasLeft
  // One pane at a time below the narrow breakpoint: the left column (list) when
  // nothing is open, the editor when a note is open.
  const showList = narrow ? selectedNoteId === null && wantsList && !pickerOpen : wantsList
  const showEditor = narrow ? selectedNoteId !== null || !showList : true

  const contentFractionRef = useRef(0.8)

  type LayoutMap = {
    outer: Record<string, number>
    inner: Record<string, number>
    rightOpen: boolean
  }

  const currentLayout = useMemo<LayoutMap | null>(() => {
    if (!showEditor) return null
    if (!leftKey) {
      return { outer: { content: 100 }, inner: { editor: 100, right: 0 }, rightOpen: false }
    }
    const stored = panelLayouts[layout as PaneLayout]
    const defaults = DEFAULT_PANEL_LAYOUTS[layout as PaneLayout]
    const leftSize = stored[leftKey] ?? defaults[leftKey]
    const contentSize = 100 - leftSize
    if (!showRightInline) {
      return {
        outer: { [leftKey]: leftSize, content: contentSize },
        inner: { editor: 100, right: 0 },
        rightOpen: false
      }
    }
    const editorWindow = stored.editor ?? defaults.editor
    const rightWindow = stored.right ?? defaults.right
    const scale = contentSize > 0 ? 100 / contentSize : 1
    const editorInner = Math.min(100, Math.max(0, editorWindow * scale))
    const rightInner = Math.min(100, Math.max(0, rightWindow * scale))
    const total = editorInner + rightInner
    const norm = total > 0 ? 100 / total : 1
    return {
      outer: { [leftKey]: leftSize, content: contentSize },
      inner: { editor: editorInner * norm, right: rightInner * norm },
      rightOpen: true
    }
  }, [showEditor, layout, leftKey, panelLayouts, showRightInline])

  const handleOuterLayout = useCallback(
    (sizes: Record<string, number>) => {
      if (!leftKey || !currentLayout) return
      const leftSize = sizes[leftKey]
      const contentSize = sizes.content
      if (!(Number.isFinite(leftSize) && Number.isFinite(contentSize))) return
      contentFractionRef.current = contentSize / 100
      if (!leftInline || !showEditor) return
      setPanelLayouts((prev) => {
        const next = {
          ...prev,
          [layout as PaneLayout]: { ...prev[layout as PaneLayout], [leftKey]: leftSize }
        }
        try {
          localStorage.setItem('peernotes.panelLayouts.v2', JSON.stringify(next))
        } catch {
          // Ignore storage errors.
        }
        return next
      })
    },
    [layout, leftKey, leftInline, showEditor, currentLayout]
  )

  const handleInnerLayout = useCallback(
    (sizes: Record<string, number>) => {
      if (!leftKey || !currentLayout) return
      const editor = sizes.editor
      const right = sizes.right
      if (!(Number.isFinite(editor) && Number.isFinite(right))) return
      if (!leftInline || !showEditor || !showRightInline) return
      const fraction = contentFractionRef.current
      setPanelLayouts((prev) => {
        const next = {
          ...prev,
          [layout as PaneLayout]: {
            ...prev[layout as PaneLayout],
            editor: editor * fraction,
            right: right * fraction
          }
        }
        try {
          localStorage.setItem('peernotes.panelLayouts.v2', JSON.stringify(next))
        } catch {
          // Ignore storage errors.
        }
        return next
      })
    },
    [layout, leftKey, leftInline, showEditor, showRightInline, currentLayout]
  )

  async function openFolderFromPath(folderId: string) {
    await selectFolder(folderId)
    setSidebarOpen(true)
  }

  const handleSelectFolderFromPalette = useCallback(
    async (folderId: string) => {
      await selectFolder(folderId)
    },
    [selectFolder]
  )

  const handleSelectNoteFromPalette = useCallback(
    async (noteId: string, query?: string) => {
      const spaceId = spaceIdRef.current
      if (spaceId && query) {
        const hit = await call<{ matchLine?: number }>('notes.get', { spaceId, noteId, query }).catch(() => null)
        if (spaceIdRef.current !== spaceId) return
        const line = hit?.matchLine
        if (line !== undefined) {
          const target = { spaceId, noteId }
          const editor = editorFor(editorRef.current, target) ?? editorFor(sideEditorRef.current, target)
          if (editor) editor.scrollToLine(line)
          else pendingJumpRef.current = { spaceId, noteId, line }
        }
      }
      await openNoteInTabs(noteId)
    },
    [openNoteInTabs, sideEditorRef]
  )

  // The note list in the order the header's sort control asks for.
  const sortedNotes = useMemo(() => sortNotes(notes, noteSort), [notes, noteSort])

  // Narrow viewport: the editor's Back button closes the active tab so the list reappears.
  const backToNoteList = useCallback(async () => {
    await flush()
    const spaceId = spaceIdRef.current
    const active = spaceId ? getSpaceTabsState(tabs, spaceId).active : null
    if (spaceId && active) {
      setTabs((prev) => closeOneTab(prev, spaceId, active).snapshot)
    } else {
      setSelectedNoteId(null)
      setSelectedNote(null)
    }
  }, [flush, tabs])

  const closeSidebarOverlay = useCallback(() => setSidebarOpen(false), [])

  const sidebarProps = {
    view: (layout === 'three' ? 'full' : 'notes') as 'full' | 'notes',
    spaces,
    selectedSpaceId,
    folders,
    folderLoadError,
    foldersLoading: !!selectedSpaceId && folderLoadedSpace !== selectedSpaceId && !folderLoadError,
    onRetryFolders: () => {
      if (selectedSpaceId) void loadFolders(selectedSpaceId)
    },
    selectedFolderId,
    writable,
    collapsedFolders,
    onSelectSpace: selectSpace,
    onLeaveSpace: requestLeaveSpace,
    onDeleteSpace: requestDeleteSpace,
    onShareSpace: (space: Space) => {
      if (space.spaceId === selectedSpaceId) run('space.share')
      else {
        setShareTarget(space)
        setShareOpen(true)
      }
    },
    accountPersonId: account?.personId,
    onSelectFolder: selectFolder,
    onToggleFolderCollapsed: toggleFolderCollapsed,
    onRenameFolder: requestRenameFolder,
    onDeleteFolder: requestDeleteFolder,
    onNewNoteIn: (folderId: string) => runOn('note.new', { folderId }),
    onNewFolderIn: (parentId: string | null) => {
      if (!writable) return
      setFolderNameError(null)
      setNameDialog({ kind: 'create-folder', parentId })
    },
    onSettings: () => run('settings.open'),
    onDevices: () => {
      setSettingsSection('Your account & devices')
      setSettingsOpen(true)
    },
    accountName: account?.displayName,
    dragPayload,
    dropTarget,
    onFolderDragStart: (folderId: string) => setDragPayload({ kind: 'folder', folderId }),
    onDragEnd: handleDragEnd,
    onFolderDragOver: handleFolderDragOver,
    onFolderDragLeave: handleFolderDragLeave,
    onFolderDrop: handleFolderDrop,
    onRootDragOver: handleRootDragOver,
    onRootDrop: handleRootDrop
  }

  const noteTitle = (noteId: string) =>
    spaceNotes.find((note) => note.noteId === noteId)?.name ||
    (mainNote?.noteId === noteId && mainNote.name) ||
    (side.note?.noteId === noteId && side.note.name) ||
    'Untitled'
  const tabInfos = tabItems(currentTabs).map((noteId) => {
    const pair = pairFor(currentTabs, noteId)
    return {
      noteId,
      title: noteTitle(noteId),
      right: pair ? { noteId: pair.right, title: noteTitle(pair.right) } : undefined
    }
  })
  const pickerNotes = pickerOpen
    ? [...new Set([...currentTabs.ids, ...sortNotes(spaceNotes, 'edited').map((note) => note.noteId)])]
        .filter((noteId) => noteId !== mainId)
        .slice(0, 8)
    : []
  const dismissPicker = () => {
    setSplitPicker(null)
    activeEditorRef.current?.focus()
  }
  const pickerContent = pickerOpen && (
    <div
      ref={pickerRef}
      className="split-picker"
      role="region"
      aria-label="Choose a note"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape') dismissPicker()
      }}
    >
      <h2>Choose a note</h2>
      {pickerNotes.length ? (
        pickerNotes.map((id) => (
          <button key={id} className="button-ghost" onClick={() => void openToSide(id)}>
            {noteTitle(id)}
          </button>
        ))
      ) : (
        <p>Open or create another note to add it here.</p>
      )}
      <button className="button-secondary" onClick={dismissPicker}>
        Cancel
      </button>
    </div>
  )

  const handleCloseTab = useCallback(
    (noteId: string) => {
      const spaceId = spaceIdRef.current
      if (!spaceId) return
      const active = getSpaceTabsState(tabsRef.current, spaceId).active
      void changeTabs((prev) => closeOneTab(prev, spaceId, noteId).snapshot, active === noteId ? spaceId : undefined)
    },
    [changeTabs]
  )

  const handleTabContextMenu = useCallback(
    (action: TabAction, noteId: string) => {
      const spaceId = spaceIdRef.current
      if (!spaceId) return
      if (action === 'openToSide') {
        void openToSide(noteId)
      } else if (action === 'close') {
        handleCloseTab(noteId)
      } else if (action === 'closeOthers') {
        void changeTabs((prev) => closeTabsOthers(prev, spaceId, noteId))
      } else if (action === 'closeTabsRight') {
        void changeTabs((prev) => closeTabsRight(prev, spaceId, noteId))
      } else {
        const state = getSpaceTabsState(tabsRef.current, spaceId)
        const pair = pairFor(state, noteId)
        const focusesPair = pair && pairFor(state, state.active) === pair
        void changeTabs((prev) => changePair(prev, spaceId, noteId, action), focusesPair ? spaceId : undefined)
      }
    },
    [changeTabs, handleCloseTab, openToSide]
  )

  const handleTabReorder = useCallback((fromIndex: number, toIndex: number) => {
    const spaceId = spaceIdRef.current
    if (!spaceId) return
    setTabs((prev) => reorderTabs(prev, spaceId, fromIndex, toIndex))
  }, [])

  const activeStats = sideActive ? side.writingStats : writingStats
  const activeFolderPath =
    selectedSpace && activeNote
      ? [selectedSpace, ...folderAncestry(activeNote.folderId, folders)].map((item) => item.name).join(' › ')
      : folderPath
  const displayName =
    account?.displayName && account.deviceName
      ? `${account.displayName} (${account.deviceName})`
      : account?.displayName || account?.deviceName

  const noteListProps = {
    noteLoadError,
    onRetryNotes: () => {
      if (selectedSpaceId) void loadNotes(selectedSpaceId, selectedFolderId)
    },
    space: selectedSpace,
    folder: selectedFolder,
    notes: sortedNotes,
    sort: noteSort,
    selectedNoteId: currentTabs.active,
    writable,
    onSelectSort: setNoteSort,
    // The overlay left column stays open while choosing a space and folder; picking a note closes it.
    onSelectNote: async (noteId: string) => {
      await openNoteInTabs(noteId)
      if (!leftInline) setSidebarOpen(false)
    },
    onOpenNoteInNewTab: async (noteId: string) => {
      await openNoteInTabs(noteId, { newTab: true })
      if (!leftInline) setSidebarOpen(false)
    },
    onOpenNoteToSide: async (noteId: string) => {
      await openToSide(noteId)
      if (!leftInline) setSidebarOpen(false)
    },
    onPinNote: (note: NoteSummary) => runOn('note.pin', { note }),
    onRenameNote: (note: NoteSummary) => runOn('note.rename', { note }),
    onMoveNote: (note: NoteSummary) => runOn('note.move', { note }),
    onDeleteNote: (note: NoteSummary) => runOn('note.delete', { note }),
    onNewNote: () => run('note.new'),
    onDragStart: (noteId: string) => setDragPayload({ kind: 'note', noteId }),
    onDragEnd: handleDragEnd
  }

  if (loading) {
    return (
      <div className="welcome-screen">
        <div className="welcome-card">Loading…</div>
      </div>
    )
  }

  if (startupError) {
    return (
      <div className="welcome-screen">
        <div className="welcome-card" role="alert">
          <h1>Couldn’t load your notes</h1>
          <p>{startupError}</p>
          <button type="button" onClick={() => setStartupAttempt((n) => n + 1)}>
            Retry
          </button>
        </div>
      </div>
    )
  }

  if (firstRun) {
    return <FirstRun status={account} onDone={finishFirstRun} initialRestoring={restoringAtStartRef.current} />
  }

  return (
    <div className="app">
      <UpdateBanner />
      <UpdateRequired spaceId={selectedSpaceId} />
      <AppMain spaceId={selectedSpaceId}>
        {leftOverlayOpen ? (
          <div className="sidebar-overlay-open">
            <div className="sidebar-overlay-scrim" onClick={closeSidebarOverlay} aria-hidden="true" />
            <Sidebar
              {...sidebarProps}
              notesSlot={<NoteList {...noteListProps} />}
              overlay
              onOverlayClose={closeSidebarOverlay}
            />
          </div>
        ) : null}

        {showEditor && currentLayout ? (
          <Group
            orientation="horizontal"
            className="app-panels"
            defaultLayout={currentLayout.outer}
            onLayoutChanged={handleOuterLayout}
          >
            {leftInline ? (
              <>
                <Panel
                  id={leftKey ?? 'sidebar'}
                  defaultSize={currentLayout.outer[leftKey ?? 'sidebar']}
                  minSize="16%"
                  maxSize="35%"
                  className="panel-sidebar"
                >
                  <Sidebar
                    {...sidebarProps}
                    notesSlot={<NoteList {...noteListProps} />}
                    overlay={false}
                    onOverlayClose={closeSidebarOverlay}
                  />
                </Panel>
                <Separator className="panel-resize-handle" />
              </>
            ) : null}

            <Panel id="content" defaultSize={currentLayout.outer.content} minSize="65%" className="panel-content">
              <div className="app-content">
                <TitleBar
                  layout={layout}
                  splitOpen={!!currentPair || pickerOpen}
                  showExpand={hasLeft && !sidebarOpen}
                  hasSpace={!!selectedSpace}
                  canShare={!!selectedSpace && selectedSpace.kind !== 'personal'}
                  navBack={commandContext.navBack}
                  navForward={commandContext.navForward}
                  tabs={tabInfos}
                  activeTabId={currentTabs.active}
                  previewId={currentTabs.preview}
                  onTabClick={(noteId) => {
                    if (!selectedSpaceId) return
                    setSplitPicker(null)
                    void changeTabs((prev) => activateTab(prev, selectedSpaceId, noteId), selectedSpaceId)
                  }}
                  onTabPin={(noteId) => pinPreviewIfActive(noteId)}
                  onTabClose={handleCloseTab}
                  onTabContextMenu={handleTabContextMenu}
                  onTabReorder={handleTabReorder}
                  onTabDragStart={(noteId) => setDragPayload({ kind: 'tab', noteId })}
                  onNewTab={() => run('tab.new')}
                />

                <Group
                  orientation="horizontal"
                  className="app-panels app-inner-panels"
                  defaultLayout={currentLayout.inner}
                  onLayoutChanged={handleInnerLayout}
                >
                  <Panel id="editor" defaultSize={currentLayout.inner.editor} minSize="60%" className="panel-editor">
                    <Group
                      orientation="horizontal"
                      groupRef={splitGroup}
                      defaultLayout={splitShown ? { main: splitRatio, side: 100 - splitRatio } : undefined}
                      onLayoutChanged={({ main }, { isUserInteraction }) => {
                        if (!isUserInteraction) restoreSplitRatio()
                        else if (currentPair && selectedSpaceId && main !== undefined)
                          setTabs((prev) => resizePair(prev, selectedSpaceId, currentPair.left, main))
                      }}
                    >
                      {visibleLeft || !visibleRight ? (
                        <Panel
                          id="main"
                          minSize="30%"
                          className={`panel-main ${splitShown ? 'panel-split' : ''} ${sideActive ? 'pane-idle' : currentPair ? 'pane-active' : ''}`}
                          onFocusCapture={() => focusPane('left')}
                          onPointerDownCapture={() => focusPane('left')}
                        >
                          <EditorPane
                            shortcuts={!sideActive}
                            aiWriting={writingMenu('main')}
                            note={mainNote}
                            title={title}
                            titleInputRef={titleInputRef}
                            focusTitle={focusNewNoteTitle && !sideActive}
                            focusEditor={!sideActive && !focusNewNoteTitle}
                            onTitleChange={onTitleChange}
                            onTitleBlur={flushTitle}
                            onTitleKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                editorRef.current?.focus()
                              }
                            }}
                            editorRef={editorRef}
                            mode={editorMode}
                            onMode={(m) => run(MODE_COMMANDS[m])}
                            onToggleMode={toggleEditorMode}
                            writable={writable}
                            access={selectedSpace?.access}
                            pinned={selectedNote?.pinned ?? false}
                            errorMsg={errorMsg}
                            showBack={narrow && selectedNoteId !== null}
                            onBack={backToNoteList}
                            hasSpace={!!selectedSpace}
                            hasFolder={!!selectedFolder}
                            // The open sidebar already highlights the space and folder; focus layout stays bare.
                            location={
                              hasLeft && !leftInline && selectedSpace && selectedNote
                                ? { space: selectedSpace.name, folders: folderAncestry(selectedNote.folderId, folders) }
                                : null
                            }
                            onOpenFolder={openFolderFromPath}
                            onBodyUpdate={handleBodyUpdate}
                            onOpenWikilink={openWikilink}
                            onOpenLink={openLink}
                            getNoteTitles={getNoteTitles}
                            spaceId={selectedSpaceId}
                            infoActive={rightOpen}
                            onToggleInfo={toggleRightPanel}
                            onContext={setEditorContext}
                            onWritingStats={setWritingStats}
                            onRunCommand={(c, a) => editorRef.current?.run(c, a)}
                            onImageError={onImageError}
                            showToolbar={showToolbar !== false}
                            context={editorContext}
                            displayName={displayName}
                            personId={account?.personId}
                          />
                          {splitShown ? splitDropZone('left') : null}
                        </Panel>
                      ) : null}
                      {splitShown || visibleRight ? (
                        <>
                          {splitShown ? (
                            <Separator
                              className="panel-resize-handle split-divider"
                              aria-label="Resize note panes"
                              disableDoubleClick
                              onDoubleClick={() => {
                                if (selectedSpaceId && currentPair)
                                  setTabs((prev) => resizePair(prev, selectedSpaceId, currentPair.left, 50))
                                splitGroup.current?.setLayout({ main: 50, side: 50 })
                              }}
                            />
                          ) : null}
                          <Panel
                            id="side"
                            minSize="30%"
                            className={`panel-side ${splitShown ? 'panel-split' : ''} ${sideActive ? 'pane-active' : 'pane-idle'}`}
                            onFocusCapture={() => focusPane('right')}
                            onPointerDownCapture={() => focusPane('right')}
                          >
                            {side.note ? (
                              <EditorPane
                                shortcuts={sideActive}
                                aiWriting={writingMenu('side')}
                                onClose={() => visibleRight && handleCloseTab(visibleRight)}
                                note={side.note}
                                title={side.title}
                                titleInputRef={side.titleInputRef}
                                focusTitle={focusNewNoteTitle && sideActive}
                                focusEditor={false}
                                onTitleChange={side.onTitleChange}
                                onTitleBlur={side.flushTitle}
                                onTitleKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault()
                                    side.editorRef.current?.focus()
                                  }
                                }}
                                editorRef={side.editorRef}
                                mode={side.mode}
                                onMode={side.setMode}
                                onToggleMode={side.onToggleMode}
                                writable={writable}
                                access={selectedSpace?.access}
                                pinned={side.note.pinned}
                                errorMsg={null}
                                showBack={narrow}
                                onBack={backToNoteList}
                                hasSpace
                                hasFolder
                                location={
                                  hasLeft && !leftInline && selectedSpace
                                    ? {
                                        space: selectedSpace.name,
                                        folders: folderAncestry(side.note.folderId, folders)
                                      }
                                    : null
                                }
                                onOpenFolder={openFolderFromPath}
                                onBodyUpdate={side.onBodyUpdate}
                                onOpenWikilink={openWikilink}
                                onOpenLink={openLink}
                                getNoteTitles={getNoteTitles}
                                spaceId={selectedSpaceId}
                                infoActive={rightOpen}
                                onToggleInfo={toggleRightPanel}
                                onContext={side.setContext}
                                onWritingStats={side.setWritingStats}
                                onRunCommand={(c, a) => side.editorRef.current?.run(c, a)}
                                onImageError={onImageError}
                                showToolbar={showToolbar !== false}
                                context={side.context}
                                displayName={displayName}
                                personId={account?.personId}
                              />
                            ) : null}
                            {side.loadError ? (
                              <div className="split-load-error" role="alert">
                                <p>Couldn’t load this note. {side.loadError}</p>
                                <div>
                                  <button className="button-secondary" onClick={() => void side.refresh()}>
                                    Retry
                                  </button>
                                  <button
                                    className="button-secondary"
                                    onClick={() => visibleRight && handleCloseTab(visibleRight)}
                                  >
                                    Close note
                                  </button>
                                </div>
                              </div>
                            ) : null}
                            {pickerContent}
                            {splitShown ? splitDropZone('right') : null}
                          </Panel>
                        </>
                      ) : null}
                    </Group>
                    {splitShown && currentPair ? (
                      <SplitMenu
                        ratio={splitRatio}
                        onAction={(action) => handleTabContextMenu(action, currentPair.left)}
                      />
                    ) : null}
                    {narrow && pickerOpen ? <div className="split-picker-overlay">{pickerContent}</div> : null}
                    {!splitShown ? (
                      <>
                        {splitDropZone('left')}
                        {splitDropZone('right')}
                      </>
                    ) : null}
                  </Panel>

                  {currentLayout.rightOpen ? (
                    <>
                      <Separator className="panel-resize-handle" />
                      <Panel
                        id="right"
                        defaultSize={currentLayout.inner.right}
                        minSize="18%"
                        maxSize="46%"
                        className="panel-right"
                        collapsible
                      >
                        <NoteInfoPanel
                          spaceId={selectedSpaceId}
                          space={selectedSpace}
                          note={activeNote}
                          folderPath={activeFolderPath}
                          editorRef={activeEditorRef}
                          writable={writable}
                          pinned={activeNote?.pinned ?? false}
                          onOpenWikilink={openWikilink}
                          onOpenHistory={openHistory}
                          onOpenSharing={() => run('space.share')}
                          onMoveNote={() => {
                            if (activeNote) requestMoveNote(activeNote)
                          }}
                          onPin={() => run('note.pin')}
                          onDuplicate={() => void duplicateNote()}
                          onExport={() => run('note.export')}
                          onDelete={() => run('note.delete')}
                          onRemoveAttachment={(hash) => void removeAttachmentFromNote(hash)}
                          devices={devices}
                        />
                      </Panel>
                    </>
                  ) : null}
                </Group>

                <StatusBar
                  saveStatus={
                    saveStatus === 'error' || side.titleStatus === 'error'
                      ? 'error'
                      : saveStatus === 'saving' || side.titleStatus === 'saving'
                        ? 'saving'
                        : saveStatus === 'dirty' || side.titleStatus === 'dirty'
                          ? 'dirty'
                          : 'clean'
                  }
                  spaceId={selectedSpaceId}
                  devices={devices}
                  note={activeNote}
                  mode={activeMode}
                  writingStats={
                    activeStats && activeStats.noteId === activeNote?.noteId && activeStats.spaceId === selectedSpaceId
                      ? activeStats
                      : null
                  }
                  onRetry={flush}
                  phraseSaved={account ? account.phraseSaved : null}
                  onSavePhrase={() => {
                    setSettingsSection('Your account & devices')
                    setSettingsOpen(true)
                  }}
                  commandHint={shortcutLabel('palette.open')}
                />

                {rightOverlayOpen ? (
                  <div className="right-panel-overlay-open">
                    <div className="right-panel-overlay-scrim" onClick={closeRightPanel} aria-hidden="true" />
                    <div className="right-panel-overlay">
                      <div className="right-panel-overlay-header">
                        <span>About this note</span>
                        <button
                          className="right-panel-overlay-close"
                          onClick={closeRightPanel}
                          aria-label="Close panel"
                        >
                          ✕
                        </button>
                      </div>
                      <NoteInfoPanel
                        spaceId={selectedSpaceId}
                        space={selectedSpace}
                        note={activeNote}
                        folderPath={activeFolderPath}
                        editorRef={activeEditorRef}
                        writable={writable}
                        pinned={activeNote?.pinned ?? false}
                        onOpenWikilink={openWikilink}
                        onOpenHistory={openHistory}
                        onOpenSharing={() => run('space.share')}
                        onMoveNote={() => {
                          if (activeNote) requestMoveNote(activeNote)
                        }}
                        onPin={() => run('note.pin')}
                        onDuplicate={() => void duplicateNote()}
                        onExport={() => run('note.export')}
                        onDelete={() => run('note.delete')}
                        onRemoveAttachment={(hash) => void removeAttachmentFromNote(hash)}
                        devices={devices}
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            </Panel>
          </Group>
        ) : null}
      </AppMain>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        mode={paletteMode}
        spaceId={selectedSpaceId}
        folders={folders}
        notes={spaceNotes}
        selectedFolderId={selectedFolderId}
        selectedNoteId={selectedNoteId}
        commandContext={commandContext}
        canWriteFolders={writable}
        onSelectFolder={handleSelectFolderFromPalette}
        onSelectNote={handleSelectNoteFromPalette}
      />

      {import.meta.env.DEV && UiGallery !== null && galleryOpen ? (
        <Suspense fallback={null}>
          <UiGallery
            onClose={() => {
              setGalleryOpen(false)
              if (import.meta.env.DEV && window.location.hash === '#/__ui')
                window.history.replaceState(null, '', window.location.pathname + window.location.search)
            }}
          />
        </Suspense>
      ) : null}

      {aiWriting.dialog ? <AiWritingDialog writing={aiWriting} canWrite={writable} /> : null}
      <BackupNotifier />
      <SettingsDialog
        layout={layout}
        open={settingsOpen}
        onOpenChange={(o) => {
          setSettingsOpen(o)
          if (!o) {
            if (settingsSection === AI_WRITING_SECTION) requestAnimationFrame(() => activeEditorRef.current?.focus())
            setSettingsSection(undefined)
            void refreshAccount()
          }
        }}
        spaceId={selectedSpaceId ?? undefined}
        initialSection={settingsSection}
      />

      {profileOpen ? <ProfileDialog onClose={() => setProfileOpen(false)} /> : null}

      {shareOpen && shareTarget && shareTarget.kind !== 'personal' ? (
        <ShareDialog
          key={shareTarget.spaceId}
          spaceId={shareTarget.spaceId}
          spaceName={shareTarget.name}
          onClose={() => {
            setShareOpen(false)
            setShareTarget(null)
          }}
          onLeave={() => {
            setShareOpen(false)
            requestLeaveSpace(shareTarget)
          }}
          onDelete={() => {
            setShareOpen(false)
            requestDeleteSpace(shareTarget)
          }}
        />
      ) : null}

      {joinOpen ? (
        <JoinModal
          key={joinCode ?? 'manual'}
          initialCode={joinCode}
          onClose={() => setJoinOpen(false)}
          onJoined={() => {
            setJoinOpen(false)
            void loadSpaces().catch(() => {}) // loadSpaces displays the read error.
          }}
        />
      ) : null}

      {attachmentsOpen && selectedSpaceId ? (
        <AttachmentsDialog spaceId={selectedSpaceId} onClose={() => setAttachmentsOpen(false)} />
      ) : null}

      <TextInputDialog
        open={nameDialog?.kind === 'create-space'}
        title="New space"
        label="Space name"
        placeholder="e.g. Work"
        submitLabel="Create space"
        initialValue=""
        onSubmit={(name) => submitCreateSpace(name)}
        onCancel={() => setNameDialog(null)}
      />

      <TextInputDialog
        open={nameDialog?.kind === 'create-folder'}
        title="New folder"
        validate={validateFolderName}
        submitError={folderNameError}
        label="Folder name"
        submitLabel="Create"
        initialValue=""
        onSubmit={(name) => {
          const d = nameDialog
          if (d?.kind === 'create-folder') return submitCreateFolder(d.parentId, name)
        }}
        onCancel={() => setNameDialog(null)}
      />

      <TextInputDialog
        open={nameDialog?.kind === 'rename-note'}
        title="Rename note"
        label="Note name"
        submitLabel="Rename"
        initialValue={nameDialog?.kind === 'rename-note' ? nameDialog.note.name : ''}
        onSubmit={(name) => {
          const d = nameDialog
          if (d?.kind === 'rename-note') submitRenameNote(d.note, name)
        }}
        onCancel={() => setNameDialog(null)}
      />

      <TextInputDialog
        open={nameDialog?.kind === 'rename-folder'}
        title="Rename folder"
        validate={validateFolderName}
        submitError={folderNameError}
        label="Folder name"
        submitLabel="Rename"
        initialValue={nameDialog?.kind === 'rename-folder' ? nameDialog.folder.name : ''}
        onSubmit={(name) => {
          const d = nameDialog
          if (d?.kind === 'rename-folder') return submitRenameFolder(d.folder, name)
        }}
        onCancel={() => setNameDialog(null)}
      />

      <ConfirmDialog
        open={confirmFolder !== null}
        title="Delete folder"
        message={
          confirmFolder ? (
            <>Delete “{confirmFolder.name || 'Untitled'}” with its subfolders and notes? You can undo this.</>
          ) : null
        }
        confirmLabel="Delete"
        onConfirm={submitDeleteFolder}
        onCancel={() => setConfirmFolder(null)}
      />

      <ConfirmDialog
        open={confirmNote !== null}
        title="Delete note"
        message={confirmNote ? <>Delete note “{confirmNote.name}”?</> : null}
        confirmLabel="Delete"
        onConfirm={() => {
          const target = confirmNote
          setConfirmNote(null)
          if (target) void performDeleteNote(target.noteId, target.name)
        }}
        onCancel={() => setConfirmNote(null)}
      />

      <TypeConfirmDialog
        open={spaceConfirm !== null}
        title={spaceConfirm?.action === 'leave' ? 'Leave space' : 'Delete space'}
        message={
          spaceConfirm ? (
            spaceConfirm.action === 'leave' ? (
              <>
                You will stop syncing <strong>{spaceConfirm.name}</strong> on this device.
              </>
            ) : (
              <>
                Deleting <strong>{spaceConfirm.name}</strong> removes it for everyone. Others keep a read-only copy.
              </>
            )
          ) : null
        }
        expected={spaceConfirm?.name ?? ''}
        confirmLabel={spaceConfirm?.action === 'leave' ? 'Leave' : 'Delete'}
        onConfirm={performSpaceConfirm}
        onCancel={() => setSpaceConfirm(null)}
      />

      <ConfirmDialog
        open={pendingWikilink?.spaceId === selectedSpaceId}
        title={pendingWikilink ? `Create note “${pendingWikilink.name}”?` : 'Create note'}
        message={null}
        confirmLabel="Create"
        tone="primary"
        onConfirm={() => {
          const pending = pendingWikilink
          setPendingWikilink(null)
          if (pending && pending.spaceId === selectedSpaceId) void openWikilink(pending.target, true)
        }}
        onCancel={() => {
          setPendingWikilink(null)
          editorRef.current?.focus()
        }}
      />

      <ConfirmDialog
        open={pendingLink !== null}
        title="Open external link"
        message={
          pendingLink !== null ? (
            <>
              Open this link in your browser?
              <br />
              <span className="dialog-url">{pendingLink}</span>
            </>
          ) : null
        }
        confirmLabel="Open"
        onConfirm={() => {
          const url = pendingLink
          setPendingLink(null)
          if (url) void call('app.openExternal', { url })
        }}
        onCancel={() => setPendingLink(null)}
      />

      <FolderPickerDialog
        open={moveDialog !== null}
        folders={folders}
        onSelect={submitMoveNote}
        onCancel={() => setMoveDialog(null)}
      />

      {errorMsg && saveStatus === 'error' ? (
        <Modal
          title="Save failed"
          onClose={() => {
            setError(null)
          }}
        >
          <p>{errorMsg}</p>
        </Modal>
      ) : null}

      {exportTarget ? (
        <ExportDialog
          {...exportTarget}
          flush={async () => {
            const { spaceId, noteId } = exportTarget
            // Saves both panes of split view, whichever holds this note.
            await flush()
            return (
              !(titleNoteIdRef.current === noteId && titleDirtyRef.current) &&
              side.unsavedTitle(spaceId, noteId) === undefined &&
              !saveQueue.hasUnsent(noteId)
            )
          }}
          onClose={() => setExportTarget(null)}
        />
      ) : null}

      {history ? (
        <HistoryDialog
          spaceId={history.spaceId}
          noteId={history.noteId}
          noteName={history.name}
          canWrite={history.canWrite}
          onClose={() => setHistory((current) => (current === history ? null : current))}
          onRestored={async () => {
            const { spaceId, noteId } = history
            const note = await call<Note>('notes.get', { spaceId, noteId })
            const left = editorFor(editorRef.current, history)
            if (left && note.ydoc) {
              lastRemoteBodyRef.current = note.body
              left.applyRemoteUpdate(note.ydoc)
            }
            if (note.ydoc) editorFor(sideEditorRef.current, history)?.applyRemoteUpdate(note.ydoc)
            if (spaceIdRef.current !== spaceId) return
            if (noteIdRef.current === noteId) await loadNote(spaceId, noteId)
            else if (shownSplitRef.current?.noteId === noteId) await refreshSide()
            if (spaceIdRef.current === spaceId && selectedFolderIdRef.current) {
              await loadNotes(spaceId, selectedFolderIdRef.current)
            }
          }}
          onOpenNote={async (noteId, folderId) => {
            if (spaceIdRef.current !== history.spaceId) await selectSpace(history.spaceId)
            if (spaceIdRef.current !== history.spaceId) return
            await selectFolder(folderId)
            if (spaceIdRef.current === history.spaceId) await openNoteInTabs(noteId)
          }}
        />
      ) : null}
    </div>
  )
}

/** True when focus is inside a text input, textarea or content-editable. */
function isEditableTarget(): boolean {
  const el = document.activeElement
  if (!el) return false
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return true
  return el instanceof HTMLElement && el.isContentEditable
}
