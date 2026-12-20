import { isSelfOrDescendant, fallbackSelection, sortSiblings, validateFolderName } from './folderTree'
import * as Tooltip from '@radix-ui/react-tooltip'
import React, { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Group, Panel, Separator } from 'react-resizable-panels'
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
import { AiWriteApprovalPrompt } from './screens/ai/AiWriteApprovalPrompt'
import { useToasts } from './hooks/useToasts'
import { errorMessages, userMessage } from './labels'
import { appliedKeys, allSettingValues, useSetting } from './settings-runtime'
import { getSetting, setSetting } from './settings-store'
import { settingsFor, settingsSchema } from '@peernotes/shared/settings'
import { headingLineFor, splitWikilinkTarget } from '@peernotes/shared/note-info'
import { Modal } from './components/Modal'
import { Folder, Note, NoteSummary, Space, Person } from './types'
import { TitleBar } from './shell/TitleBar'
import { Sidebar } from './shell/Sidebar'
import { NoteList } from './shell/NoteList'
import { EditorPane } from './shell/EditorPane'
import { NoteInfoPanel } from './shell/NoteInfoPanel'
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
  TABS_STORAGE_KEY,
  closeOthers as closeTabsOthers,
  closeTab as closeOneTab,
  closeToTheRight as closeTabsRight,
  cycleNext as cycleTabNext,
  cyclePrevious as cycleTabPrevious,
  jumpTab,
  loadTabs,
  openNote as openNoteInTabState,
  pinTab,
  reorderTabs,
  spaceState as getSpaceTabsState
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

export default function App() {
  return (
    <Tooltip.Provider delayDuration={300}>
      <AppInner />
      <LinkApprovalPrompt />
      <AiWriteApprovalPrompt />
    </Tooltip.Provider>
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
  const folderRequest = useRef(0)
  const noteRequest = useRef(0)
  const spaceNoteRequest = useRef(0)
  const spaceRequest = useRef(0)
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null)
  const [notes, setNotes] = useState<NoteSummary[]>([])
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null)
  const [selectedNote, setSelectedNote] = useState<Note | null>(null)
  const [spaceNotes, setSpaceNotes] = useState<NoteSummary[]>([])
  const [tabs, setTabs] = useState(() => loadTabs(localStorage.getItem(TABS_STORAGE_KEY)))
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
  const [historyOpen, setHistoryOpen] = useState(false)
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

  const bodyFlushedRef = useRef(false)
  const titleDirtyRef = useRef(false)
  const titleSaveRef = useRef<Promise<unknown> | null>(null)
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
    if (!selectedFolder) return selectedSpace.name
    const parts: string[] = [selectedSpace.name, selectedFolder.name]
    let current = selectedFolder
    while (current.parentId) {
      const parent = folders.find((f) => f.folderId === current.parentId)
      if (!parent) break
      parts.splice(1, 0, parent.name)
      current = parent
    }
    return parts.join(' › ')
  }, [selectedSpace, selectedFolder, folders])

  const writable = (selectedSpace?.writable ?? false) && selectedSpace?.role !== 'viewer'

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
      setTabs((prev) => tabsAfterList(prev, spaceId, visible))
      return visible
    } catch {
      return null
    }
  }, [])

  /** Prune the current space's tabs to notes that really exist (null = list failed: keep all tabs). */
  const pruneTabsForSpace = useCallback((spaceId: string, available: NoteSummary[] | null) => {
    setTabs((prev) => tabsAfterList(prev, spaceId, available))
  }, [])

  const loadNote = useCallback(
    async (spaceId: string, noteId: string) => {
      try {
        const note = await call<Note>('notes.get', { spaceId, noteId })
        // A late result for a note that is no longer selected must not replace
        // the open note.
        if (spaceIdRef.current !== spaceId || noteIdRef.current !== noteId) return null
        setSelectedNote(note)
        setTitle(note.name)
        titleNoteIdRef.current = note.noteId
        lastRemoteBodyRef.current = note.body
        titleDirtyRef.current = false
        bodyDirtyRef.current = saveQueue.hasUnsent(noteId)
        setError(null)
        return note
      } catch {
        if (spaceIdRef.current === spaceId && noteIdRef.current === noteId) setSelectedNote(null)
        return null
      }
    },
    [setError, saveQueue]
  )

  const flushTitle = useCallback(async () => {
    if (titleTimerRef.current) {
      clearTimeout(titleTimerRef.current)
      titleTimerRef.current = null
    }
    while (titleSaveRef.current) await titleSaveRef.current.catch(() => {})
    if (!titleDirtyRef.current) return
    const spaceId = spaceIdRef.current
    const noteId = titleNoteIdRef.current
    if (!spaceId || !noteId) return
    const snapshot = titleRef.current
    titleDirtyRef.current = false
    savingRef.current += 1
    updateStatus()
    const save = call('notes.rename', { spaceId, noteId, name: snapshot }).finally(() => {
      titleSaveRef.current = null
    })
    titleSaveRef.current = save
    try {
      await save
      savingRef.current -= 1
      setError(null)
      updateStatus()
      if (selectedFolderId) await loadNotes(spaceId, selectedFolderId)
    } catch (e) {
      titleDirtyRef.current = true
      savingRef.current -= 1
      setError(userMessage(e))
    }
  }, [updateStatus, setError, selectedFolderId, loadNotes])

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

  const flush = useCallback(async () => {
    await Promise.all([flushTitle(), flushBody()])
  }, [flushTitle, flushBody])

  /**
   * The single path for every tab change that can alter the active tab (Ctrl+Tab,
   * Ctrl+1..9, close / close others / close right, the tab x and its context
   * menu): saves pending edits first so the editor unmounts with nothing lost.
   */
  const changeTabs = useCallback(
    async (update: (prev: typeof tabs) => typeof tabs) => {
      await flush()
      setTabs(update)
    },
    [flush]
  )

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
      setError(null)
      updateStatus()
      pinPreviewIfActive(titleNoteIdRef.current)
      if (titleTimerRef.current) clearTimeout(titleTimerRef.current)
      titleTimerRef.current = setTimeout(() => {
        flushTitle()
      }, 400)
    },
    [flushTitle, updateStatus, setError, pinPreviewIfActive]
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
      setTitle('')
    },
    [flush]
  )

  /** Open a note in the active tab (or a new tab). */
  const openNoteInTabs = useCallback(
    async (noteId: string, opts: { newTab?: boolean } = {}) => {
      await flush()
      const spaceId = spaceIdRef.current
      if (!spaceId) return
      const note = spaceNotes.find((n) => n.noteId === noteId)
      if (note && note.folderId !== selectedFolderIdRef.current) {
        setSelectedFolderId(note.folderId)
      }
      setTabs((prev) => openNoteInTabState(prev, spaceId, noteId, { newTab: opts.newTab }))
    },
    [flush, spaceNotes]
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
    if (!selectedSpaceId) {
      setSpaceNotes([])
      return
    }
    let cancelled = false
    async function run() {
      const all = await loadSpaceNotes(selectedSpaceId!)
      if (cancelled) return
      pruneTabsForSpace(selectedSpaceId!, all)
    }
    run()
    return () => {
      cancelled = true
    }
  }, [selectedSpaceId, loadSpaceNotes, pruneTabsForSpace])

  // Persist tabs, wrapped in try/catch.
  useEffect(() => {
    try {
      localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(tabs))
    } catch {
      // Ignore storage errors.
    }
  }, [tabs])

  // Keep the open note in sync with the active tab for the current space.
  useEffect(() => {
    if (!selectedSpaceId) return
    const active = getSpaceTabsState(tabs, selectedSpaceId).active
    if (active && active !== selectedNoteId) {
      setSelectedNoteId(active)
    } else if (!active && selectedNoteId) {
      setSelectedNoteId(null)
      setSelectedNote(null)
    }
  }, [tabs, selectedSpaceId, selectedNoteId])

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

  const tabsRef = useRef(tabs)
  tabsRef.current = tabs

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
      setTitle('')
      setError(null)
      return
    }
    loadNote(selectedSpaceId, selectedNoteId)
  }, [selectedSpaceId, selectedNoteId, loadNote, setError])

  // Focus + select the title as soon as the new note's input is mounted.
  const pendingTitle = titleSelectPendingRef.current
  const focusNewNoteTitle =
    pendingTitle !== null &&
    pendingTitle.spaceId === selectedSpaceId &&
    pendingTitle.noteId === selectedNoteId &&
    pendingTitle.noteId === selectedNote?.noteId
  useLayoutEffect(() => {
    const input = titleInputRef.current
    if (!focusNewNoteTitle || !input) return
    titleSelectPendingRef.current = null
    input.focus()
    input.select()
  }, [focusNewNoteTitle])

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
    return onEvent((name, data) => {
      // Global quick-capture hotkey (or tray / --quick-note): new note, editor focused.
      if (name === 'quick-note') {
        quickNoteRef.current()
        return
      }
      // Tray Quit: save everything pending, then tell main it may close the core.
      if (name === 'app.flush') {
        void flush().finally(() => {
          call('app.flushed', {}).catch(() => {})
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
        if (!spaceId || spaceId !== spaceIdRef.current) return
        setSpaces((prev) =>
          prev.map((space) => (space.spaceId === spaceId ? { ...space, memberCount: undefined } : space))
        )
        void loadFolders(spaceId).then((list) => {
          if (list && spaceId === spaceIdRef.current) void loadNotes(spaceId, selectedFolderIdRef.current)
        })
        void loadSpaceNotes(spaceId)
      }
    })
  }, [loadSpaces, loadFolders, loadNotes, loadSpaceNotes, loadDevices, flush, addToast, reloadOpenNote])

  // Record every note the person opens so Back / Forward can return to it.
  useEffect(() => {
    if (!selectedNoteId) return
    const nav = navRef.current
    if (nav.suppress) {
      nav.suppress = false
      return
    }
    if (nav.entries[nav.index]?.noteId === selectedNoteId) return
    nav.entries = nav.entries.slice(0, nav.index + 1)
    nav.entries.push({ noteId: selectedNoteId, folderId: selectedFolderIdRef.current })
    if (nav.entries.length > 100) nav.entries.shift()
    nav.index = nav.entries.length - 1
    setNavTick((t) => t + 1)
  }, [selectedNoteId])

  // "Open notes in" applies when a note is opened.
  useEffect(() => {
    if (selectedNoteId) setEditorMode(openIn)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedNoteId])

  // Wait for the new note's preferred mode so entering Reading doesn't lose the jump.
  useEffect(() => {
    const pending = pendingJumpRef.current
    if (!pending || selectedSpaceId !== pending.spaceId || selectedNote?.noteId !== pending.noteId) return
    const editor = editorRef.current
    if (editorMode !== openIn || editor?.spaceId !== pending.spaceId || editor.noteId !== pending.noteId) return
    pendingJumpRef.current = null
    const line = 'heading' in pending ? headingLineFor(selectedNote.body, pending.heading) : pending.line
    if (line !== null) editor.scrollToLine(line)
  }, [editorMode, openIn, selectedNote, selectedSpaceId])

  async function goInHistory(delta: -1 | 1) {
    const nav = navRef.current
    const target = nav.entries[nav.index + delta]
    if (!target) return
    await flush()
    nav.index += delta
    if (target.noteId !== noteIdRef.current) nav.suppress = true
    setSelectedFolderId(target.folderId)
    setTabs((prev) => openNoteInTabState(prev, spaceIdRef.current!, target.noteId))
    setNavTick((t) => t + 1)
  }

  // What the `when` conditions of the shared commands are evaluated against.
  const commandContext = useMemo<CommandContext>(
    () => ({
      space: !!selectedSpace,
      note: !!selectedNote,
      writable,
      reading: editorMode === 'reading',
      editable: !!selectedNote && writable && editorMode !== 'reading',
      navBack: navRef.current.index > 0,
      navForward: navRef.current.index < navRef.current.entries.length - 1,
      spaceAdmin: selectedSpace?.role === 'admin',
      spaceOwner: !!account && selectedSpace?.person === account.personId,
      sharedSpace: !!selectedSpace && selectedSpace.kind !== 'personal'
    }),
    // navTick changes whenever the history does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedSpace, selectedNote, writable, editorMode, navTick, account?.personId]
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
      const chord = chordForEvent(e)
      if (!chord) return
      const commandId = keymap.get(chord)
      if (!commandId) return
      // While a dialog is open the keys belong to the dialog.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      // Formatting needs the editor to have focus (not the title box).
      if (getCommand(commandId)?.when === 'editable' && !editorRef.current?.hasFocus()) return
      if (
        commandId === 'note.delete' &&
        (isEditableTarget() || document.activeElement?.closest('button.peernotes-img-wrap, button.pn-attachment-open'))
      )
        return
      if (
        (commandId === 'note.delete' || commandId === 'note.rename') &&
        document.activeElement?.closest('.folder-item[role="treeitem"]')
      )
        return
      if (!run(commandId)) return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [keymap])

  // F6 and Shift+F6 cycle focus between visible panes.
  useEffect(() => {
    const PANE_SELECTORS = ['.sidebar', '.notes-column', '.editor-column', '.right-panel']
    function onF6(e: KeyboardEvent) {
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
      let index = panes.findIndex((pane) => pane.contains(document.activeElement))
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
  // The command LIST is packages/shared/src/commands.ts; a desktop command
  // without a registerCommand line here fails the coverage test.
  useEffect(() => {
    const target = () => commandTargetRef.current
    const format = (kind: Parameters<NonNullable<typeof editorRef.current>['format']>[0]) => () =>
      editorRef.current?.format(kind)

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
      const note = target()?.note ?? selectedNote
      if (note) requestRenameNote(note)
    })
    registerCommand('note.move', () => {
      const note = target()?.note ?? selectedNote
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
    registerCommand('settings.open', () => setSettingsOpen(true))
    registerCommand('profile.open', () => setProfileOpen(true))
    if (import.meta.env.DEV) registerCommand('ui.gallery', () => setGalleryOpen(true))
    registerCommand('theme.change', () => {
      setSettingsSection('Appearance')
      setSettingsOpen(true)
    })
    registerCommand('mode.live', () => setEditorMode('live'))
    registerCommand('mode.source', () => setEditorMode('source'))
    registerCommand('mode.reading', toggleEditorMode)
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
    registerCommand('note.history', () => {
      if (selectedNote) void flush().then(() => setHistoryOpen(true))
    })
    registerCommand('note.export', () => {
      const spaceId = selectedSpaceId
      const noteId = selectedNote?.noteId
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
      })
    })
    registerCommand('tab.next', () => {
      const spaceId = spaceIdRef.current
      if (!spaceId) return
      void changeTabs((prev) => cycleTabNext(prev, spaceId))
    })
    registerCommand('tab.previous', () => {
      const spaceId = spaceIdRef.current
      if (!spaceId) return
      void changeTabs((prev) => cycleTabPrevious(prev, spaceId))
    })
    registerCommand('tab.1', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 1))
    })
    registerCommand('tab.2', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 2))
    })
    registerCommand('tab.3', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 3))
    })
    registerCommand('tab.4', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 4))
    })
    registerCommand('tab.5', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 5))
    })
    registerCommand('tab.6', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 6))
    })
    registerCommand('tab.7', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 7))
    })
    registerCommand('tab.8', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 8))
    })
    registerCommand('tab.9', () => {
      const spaceId = spaceIdRef.current
      if (spaceId) void changeTabs((prev) => jumpTab(prev, spaceId, 9))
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
        addToast({ message: "Removed from this device's list. It will finish when another device is online." })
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
      await openNoteInTabs(noteId, { newTab: opts.newTab ?? true })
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
  function jumpToHeading(heading: string) {
    const line = headingLineFor(editorRef.current?.getText() ?? '', heading)
    if (line !== null) editorRef.current?.scrollToLine(line)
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
        if (match.noteId === noteIdRef.current) {
          if (heading) jumpToHeading(heading)
          return
        }
        pendingJumpRef.current = heading ? { spaceId: selectedSpaceId, noteId: match.noteId, heading } : null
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

  /** Insert a toolbar-picked image through the editor's own image path. */
  async function insertImageFromToolbar(file: File) {
    try {
      await editorRef.current?.insertImage(file)
    } catch (e) {
      setError(userMessage(e))
    }
  }

  async function togglePin() {
    if (!selectedSpaceId || !selectedNote) return
    await flush()
    try {
      await call('notes.pin', { spaceId: selectedSpaceId, noteId: selectedNote.noteId, pinned: !selectedNote.pinned })
      if (selectedFolderId) await loadNotes(selectedSpaceId, selectedFolderId)
      await loadNote(selectedSpaceId, selectedNote.noteId)
    } catch (e) {
      setError(userMessage(e))
    }
  }

  async function duplicateNote() {
    if (!selectedSpaceId || !selectedNote || !writable) return
    await flush()
    try {
      const text = editorRef.current?.getText() ?? selectedNote.body
      const folderId = selectedNote.folderId
      const name = (selectedNote.name || 'Untitled') + ' copy'
      const { noteId } = await call<{ noteId: string }>('notes.createText', {
        spaceId: selectedSpaceId,
        folderId,
        name,
        text
      })
      if (selectedFolderId) await loadNotes(selectedSpaceId, selectedFolderId)
      void loadSpaceNotes(selectedSpaceId)
      await openNoteInTabs(noteId, { newTab: true })
      addToast({ message: `Duplicated as “${name}”.` })
    } catch (e) {
      setError(userMessage(e))
    }
  }

  async function removeAttachmentFromNote(hash: string) {
    if (!selectedSpaceId || !selectedNote || !writable) return
    await flush()
    const text = editorRef.current?.getText() ?? selectedNote.body
    const escaped = hash.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const cleaned = text
      .replace(new RegExp(`\\s*!?\\[[^\\]]*\\]\\(attachment:${escaped}\\)`, 'g'), '')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    if (cleaned === text) return
    try {
      await call('notes.updateText', { spaceId: selectedSpaceId, noteId: selectedNote.noteId, text: cleaned })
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
    if (!selectedNote) return
    requestDeleteNote(selectedNote.noteId, selectedNote.name || 'Untitled')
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
      await call('notes.rename', { spaceId: selectedSpaceId, noteId: note.noteId, name })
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

  const isFolderDescendant = useCallback(
    (dragged: string, target: string) =>
      isSelfOrDescendant(dragged, target, new Map(folders.map((f) => [f.folderId, f]))),
    [folders]
  )

  const handleDragEnd = useCallback(() => {
    setDragPayload(null)
    setDropTarget(null)
  }, [])

  const handleFolderDragOver = useCallback(
    (e: React.DragEvent, folderId: string) => {
      if (!writable || !dragPayload) return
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
      const next = new Set([...prev].filter((id) => byId.has(id)))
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
  const narrow = viewportWidth < NARROW_BREAK
  const leftInline = hasLeft && !narrow && sidebarOpen && viewportWidth >= WIDE_BREAK
  const leftOverlayOpen = hasLeft && !leftInline && (sidebarOpen || (narrow && selectedNoteId === null))
  const showRightInline = rightOpen && layout !== 'focus' && viewportWidth >= RIGHT_BREAK
  const rightOverlayOpen = rightOpen && !showRightInline

  const wantsList = hasLeft
  // One pane at a time below the narrow breakpoint: the left column (list) when
  // nothing is open, the editor when a note is open.
  const showList = narrow ? selectedNoteId === null && wantsList : wantsList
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
          const editor = editorRef.current
          if (editor?.spaceId === spaceId && editor.noteId === noteId) editor.scrollToLine(line)
          else pendingJumpRef.current = { spaceId, noteId, line }
        }
      }
      await openNoteInTabs(noteId)
    },
    [openNoteInTabs]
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

  // Selecting from the overlay left column also closes it.
  const selectFolderFromSidebar = useCallback(
    async (folderId: string) => {
      await selectFolder(folderId)
      if (!leftInline) setSidebarOpen(false)
    },
    [selectFolder, leftInline]
  )

  const selectSpaceFromSidebar = useCallback(
    async (spaceId: string) => {
      await selectSpace(spaceId)
      if (!leftInline) setSidebarOpen(false)
    },
    [selectSpace, leftInline]
  )

  const closeSidebarOverlay = useCallback(() => setSidebarOpen(false), [])

  const sidebarProps = {
    view: (layout === 'three' ? 'full' : 'notes') as 'full' | 'notes',
    spaces,
    selectedSpaceId,
    folders,
    folderLoadError,
    onRetryFolders: () => {
      if (selectedSpaceId) void loadFolders(selectedSpaceId)
    },
    selectedFolderId,
    writable,
    collapsedFolders,
    onSelectSpace: selectSpaceFromSidebar,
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
    onSelectFolder: selectFolderFromSidebar,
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

  const currentTabs = useMemo(() => getSpaceTabsState(tabs, selectedSpaceId ?? ''), [tabs, selectedSpaceId])
  const tabInfos = useMemo(() => {
    return currentTabs.ids.map((noteId) => ({
      noteId,
      title: spaceNotes.find((n) => n.noteId === noteId)?.name ?? selectedNote?.name ?? 'Untitled'
    }))
  }, [currentTabs, spaceNotes, selectedNote])

  const handleCloseTab = useCallback(
    (noteId: string) => {
      const spaceId = spaceIdRef.current
      if (!spaceId) return
      void changeTabs((prev) => closeOneTab(prev, spaceId, noteId).snapshot)
    },
    [changeTabs]
  )

  const handleTabContextMenu = useCallback(
    (action: 'close' | 'closeOthers' | 'closeRight', noteId: string) => {
      const spaceId = spaceIdRef.current
      if (!spaceId) return
      if (action === 'close') {
        void changeTabs((prev) => closeOneTab(prev, spaceId, noteId).snapshot)
      } else if (action === 'closeOthers') {
        void changeTabs((prev) => closeTabsOthers(prev, spaceId, noteId))
      } else {
        void changeTabs((prev) => closeTabsRight(prev, spaceId, noteId))
      }
    },
    [changeTabs]
  )

  const handleTabReorder = useCallback((fromIndex: number, toIndex: number) => {
    const spaceId = spaceIdRef.current
    if (!spaceId) return
    setTabs((prev) => reorderTabs(prev, spaceId, fromIndex, toIndex))
  }, [])

  const noteListProps = {
    space: selectedSpace,
    folder: selectedFolder,
    notes: sortedNotes,
    sort: noteSort,
    selectedNoteId,
    openNote: selectedNote,
    writable,
    onSelectSort: setNoteSort,
    onSelectNote: (noteId: string) => openNoteInTabs(noteId),
    onOpenNoteInNewTab: (noteId: string) => openNoteInTabs(noteId, { newTab: true }),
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
      <div className="app-main">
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
                  showExpand={hasLeft && !sidebarOpen}
                  hasSpace={!!selectedSpace}
                  canShare={!!selectedSpace && selectedSpace.kind !== 'personal'}
                  navBack={commandContext.navBack}
                  navForward={commandContext.navForward}
                  tabs={tabInfos}
                  activeTabId={currentTabs.active}
                  previewId={currentTabs.preview}
                  onTabClick={(noteId) => openNoteInTabs(noteId)}
                  onTabPin={(noteId) => pinPreviewIfActive(noteId)}
                  onTabClose={handleCloseTab}
                  onTabContextMenu={handleTabContextMenu}
                  onTabReorder={handleTabReorder}
                  onNewTab={() => run('tab.new')}
                />

                <Group
                  orientation="horizontal"
                  className="app-panels app-inner-panels"
                  defaultLayout={currentLayout.inner}
                  onLayoutChanged={handleInnerLayout}
                >
                  <Panel id="editor" defaultSize={currentLayout.inner.editor} minSize="60%" className="panel-editor">
                    <EditorPane
                      note={selectedNote}
                      title={title}
                      titleInputRef={titleInputRef}
                      focusTitle={focusNewNoteTitle}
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
                      pinned={selectedNote?.pinned ?? false}
                      errorMsg={errorMsg}
                      showBack={narrow && selectedNoteId !== null}
                      onBack={backToNoteList}
                      hasSpace={!!selectedSpace}
                      hasFolder={!!selectedFolder}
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
                      onInsertImage={insertImageFromToolbar}
                      showToolbar={showToolbar !== false}
                      context={editorContext}
                      displayName={
                        account?.displayName && account.deviceName
                          ? `${account.displayName} (${account.deviceName})`
                          : account?.displayName || account?.deviceName
                      }
                      personId={account?.personId}
                    />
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
                          note={selectedNote}
                          folderPath={folderPath}
                          editorRef={editorRef}
                          writable={writable}
                          pinned={selectedNote?.pinned ?? false}
                          onOpenWikilink={openWikilink}
                          onOpenHistory={() => {
                            if (selectedNote) void flush().then(() => setHistoryOpen(true))
                          }}
                          onOpenSharing={() => run('space.share')}
                          onMoveNote={() => {
                            if (selectedNote) requestMoveNote(selectedNote)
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
                  saveStatus={saveStatus}
                  spaceId={selectedSpaceId}
                  devices={devices}
                  note={selectedNote}
                  mode={editorMode}
                  writingStats={
                    writingStats &&
                    writingStats.noteId === selectedNote?.noteId &&
                    writingStats.spaceId === selectedSpaceId
                      ? writingStats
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
                        note={selectedNote}
                        folderPath={folderPath}
                        editorRef={editorRef}
                        writable={writable}
                        pinned={selectedNote?.pinned ?? false}
                        onOpenWikilink={openWikilink}
                        onOpenHistory={() => {
                          if (selectedNote) void flush().then(() => setHistoryOpen(true))
                        }}
                        onOpenSharing={() => run('space.share')}
                        onMoveNote={() => {
                          if (selectedNote) requestMoveNote(selectedNote)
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
      </div>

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

      <BackupNotifier />
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={(o) => {
          setSettingsOpen(o)
          if (!o) {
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
            if (spaceIdRef.current === exportTarget.spaceId && noteIdRef.current === exportTarget.noteId) await flush()
            return (
              !(titleNoteIdRef.current === exportTarget.noteId && titleDirtyRef.current) &&
              !saveQueue.hasUnsent(exportTarget.noteId)
            )
          }}
          onClose={() => setExportTarget(null)}
        />
      ) : null}

      {historyOpen && selectedNote && selectedSpaceId ? (
        <HistoryDialog
          spaceId={selectedSpaceId}
          noteId={selectedNote.noteId}
          noteName={selectedNote.name}
          canWrite={writable}
          onClose={() => setHistoryOpen(false)}
          onRestored={async () => {
            const sid = selectedSpaceId
            const nid = selectedNote.noteId
            const note = await call<Note>('notes.get', { spaceId: sid, noteId: nid })
            if (note.ydoc && noteIdRef.current === nid) {
              lastRemoteBodyRef.current = note.body
              editorRef.current?.applyRemoteUpdate(note.ydoc)
            }
            await loadNote(sid, nid)
            if (selectedFolderId) await loadNotes(sid, selectedFolderId)
          }}
          onOpenNote={async (noteId, folderId) => {
            await selectFolder(folderId)
            await openNoteInTabs(noteId)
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
