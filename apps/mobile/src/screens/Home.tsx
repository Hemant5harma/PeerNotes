import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { call, onEvent } from '../api'
import { canWrite } from '../canWrite'
import { spaceAccessMessage } from '@peernotes/shared/space-access'
import { useAccountStatus } from '../account'
import { noteUndoForSpace, requestNoteDelete } from '../confirm'
import { PhraseReminder } from '../account/Reminder'
import UpdateCard from '../updates/UpdateCard'
import UpdateRequired from '../updates/UpdateRequired'
import { syncLabel, syncText, userMessage } from '../labels'
import { useNav, useBackHandler, type Route } from '../nav'
import { PENDING_REMOVAL_MESSAGE } from '../spaceActions'
import { Drawer, sharedSpaceActions, showSharedSpaceActions } from '../components/Drawer'
import { DeleteSpaceModal } from '../components/DeleteSpaceModal'
import { MoveNotePicker, NoteActionsSheet } from '../components/NoteActionsSheet'
import { NoteRow } from '../components/NoteRow'
import { ResumeCard, useResumePlace } from '../components/ResumeCard'
import { SelectionBar, SelectionHeader, useNoteSelection } from '../components/SelectionBar'
import { SpaceSwitcher } from '../components/SpaceSwitcher'
import { buildFolderPaths, buildHomeList, type HomeListItem } from '../homeList'
import { resolveCurrentSpace } from '../currentSpace'
import { getSelectedSpace, isSelectedSpaceLoaded, loadSelectedSpace, setSelectedSpace } from '../selectedSpace'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { useLiveRefresh } from '../hooks/useLiveRefresh'
import { useTheme } from '../theme'
import { ListLoadError } from '../components/ListLoadError'
import { listScroll } from '../listScroll'
import {
  getListSpaces,
  getNoteList,
  getWriterNames,
  refreshListSpaces,
  rememberNoteList,
  rememberWriterRoster
} from '../screenMemory'
import type { Folder, NoteSummary, Space, SyncStateName } from '../types'
import {
  CheckCheck,
  ChevronDown,
  CircleAlert,
  EllipsisVertical,
  FolderPlus,
  FolderTree,
  ListChecks,
  LogOut,
  Menu,
  Pause,
  RefreshCw,
  Smartphone,
  Trash2,
  UsersRound,
  WifiOff,
  X
} from 'lucide-react-native'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'

const HEADER_HEIGHT = 56
const NO_NOTES: NoteSummary[] = []
const NO_FOLDERS: Folder[] = []

function personalFirst(a: Space, b: Space): number {
  if (a.kind === 'personal' && b.kind !== 'personal') return -1
  if (b.kind === 'personal' && a.kind !== 'personal') return 1
  return a.name.localeCompare(b.name)
}

const syncIcons: Record<SyncStateName, typeof CheckCheck> = {
  paused: Pause,
  offline: WifiOff,
  solo: Smartphone,
  searching: RefreshCw,
  'no-peers': WifiOff,
  syncing: RefreshCw,
  'up-to-date': CheckCheck,
  'update-required': CircleAlert,
  error: CircleAlert
}

// Share the existing update-required polling with the Home header.
function useHomeSyncStatus(spaceId: string | null) {
  type SyncStatus = Parameters<typeof syncText>[0] & { spaceId: string }
  const [status, setStatus] = useState<SyncStatus | null>(null)
  useEffect(() => {
    if (spaceId === null) return
    let live = true
    let busy = false
    const refresh = async () => {
      if (busy || AppState.currentState !== 'active') return
      busy = true
      try {
        const statuses = await call<SyncStatus[]>('sync.status', {})
        if (live) {
          const next = statuses.find((entry) => entry.spaceId === spaceId) ?? null
          setStatus((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next))
        }
      } catch {
        // Retain the last known state while the backend is unavailable.
      } finally {
        busy = false
      }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), 5000)
    const off = onEvent((name) => {
      if (name === 'space.changed' || name === 'spaces.changed') void refresh()
    })
    return () => {
      live = false
      clearInterval(timer)
      off()
    }
  }, [spaceId])

  return status?.spaceId === spaceId ? status : null
}

type HomeProps = {
  scrollRequest: number
  onCurrentSpaceChange: (space: Space | null) => void
  bottomBar?: React.ReactNode
  undoBar?: React.ReactNode
}

// A pushed screen unmounts Home, but the original route can still be revisited.
const openedLibraryRoutes = new WeakSet<Route>()

export default function Home({ scrollRequest, onCurrentSpaceChange, bottomBar, undoBar }: HomeProps) {
  const nav = useNav()
  const { current, pop, push } = nav
  const theme = useTheme()
  const styles = useStyles()
  const listRef = useRef<FlatList<HomeListItem<NoteSummary>>>(null)
  const handledScrollRequest = useRef(scrollRequest)
  const [headerHeight, setHeaderHeight] = useState(HEADER_HEIGHT)
  const opensLibrary = current.params?.openLibrary === true && !openedLibraryRoutes.has(current)
  const [overlay, setOverlay] = useState<'library' | 'switcher' | 'options' | null>(() =>
    opensLibrary ? 'library' : null
  )
  const returnToNote = useRef(opensLibrary && current.params?.returnToNote === true)

  const [spaces, setSpaces] = useState(() => getListSpaces()?.slice().sort(personalFirst) ?? null)
  // Remembered space (change mobile-remember-space): start from the id kept by
  // selectedSpace.ts, wait for its file to be read before the first fetch,
  // and save the id whenever the selection changes.
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(getSelectedSpace())
  const [spaceReady, setSpaceReady] = useState(isSelectedSpaceLoaded())
  // A left or removed space falls back to the personal space, then the first one.
  const currentSpace = useMemo(() => spaces && resolveCurrentSpace(spaces, selectedSpaceId), [spaces, selectedSpaceId])
  const currentSpaceId = currentSpace?.spaceId ?? null
  const status = useHomeSyncStatus(currentSpaceId)
  const syncState = status?.state ?? null
  const sync = syncState === null ? null : syncLabel(syncState, currentSpace?.kind)
  const SyncIcon = syncState === null ? null : syncIcons[syncState]
  const rows = currentSpaceId === null ? undefined : getNoteList(currentSpaceId)
  const notes = rows?.notes ?? NO_NOTES
  const folders = rows?.folders ?? NO_FOLDERS
  const [, setListRevision] = useState(0)
  const [catalogueError, setCatalogueError] = useState(false)
  const [notesError, setNotesError] = useState<string | null>(null)
  const { scrollToTop, ...scrollProps } = useMemo(
    () => listScroll(currentSpaceId ?? '', undefined, (options) => listRef.current?.scrollToOffset(options)),
    [currentSpaceId]
  )
  const [deletingSpace, setDeletingSpace] = useState<Space | null>(null)
  const [actionNote, setActionNote] = useState<{ spaceId: string; noteId: string } | null>(null)
  const { status: accountStatus } = useAccountStatus(60000)
  const keptPlace = useResumePlace()

  // Requests can finish out of order or after the screen or space changes.
  const catalogueRequest = useRef<{ seq: number } | null>(null)
  const notesRequest = useRef<{ spaceId: string; seq: number } | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const fetchSpaces = useCallback(async () => {
    const request = catalogueRequest.current
    if (request === null) return
    const seq = ++request.seq
    try {
      const list = await refreshListSpaces(() => call<Space[]>('spaces.list', {}))
      if (request !== catalogueRequest.current || seq !== request.seq) return
      setSpaces([...list].sort(personalFirst))
      setCatalogueError(false)
    } catch {
      if (request === catalogueRequest.current && seq === request.seq) setCatalogueError(true)
    }
  }, [])

  const fetchNotes = useCallback(async () => {
    const request = notesRequest.current
    if (request === null) return
    const { spaceId } = request
    const seq = ++request.seq
    try {
      const [spaceNotes, spaceFolders] = await Promise.all([
        call<NoteSummary[]>('notes.list', { spaceId }),
        call<Folder[]>('folders.list', { spaceId })
      ])
      if (request !== notesRequest.current || seq !== request.seq) return
      rememberNoteList(spaceId, undefined, {
        notes: spaceNotes.filter((note) => !note.deleted),
        folders: spaceFolders.filter((folder) => !folder.deleted)
      })
      setNotesError(null)
      setListRevision((revision) => revision + 1)
    } catch {
      if (request === notesRequest.current && seq === request.seq) setNotesError(spaceId)
    }
  }, [])

  const onRefresh = useCallback(() => {
    const request = catalogueRequest.current
    setRefreshing(true)
    void Promise.all([fetchSpaces(), fetchNotes()]).finally(() => {
      if (request === catalogueRequest.current) setRefreshing(false)
    })
  }, [fetchSpaces, fetchNotes])

  const isCurrent = current.name === 'home'

  useEffect(() => {
    onCurrentSpaceChange(currentSpace)
    return () => onCurrentSpaceChange(null)
  }, [currentSpace, onCurrentSpaceChange])

  useEffect(() => {
    if (handledScrollRequest.current === scrollRequest) return
    handledScrollRequest.current = scrollRequest
    scrollToTop()
  }, [scrollRequest, scrollToTop])

  useEffect(() => {
    if (!isCurrent || current.params?.openLibrary !== true || openedLibraryRoutes.has(current)) return
    openedLibraryRoutes.add(current)
    returnToNote.current = current.params?.returnToNote === true
    setOverlay('library')
  }, [current, isCurrent])

  // If the remembered-space file was not read yet (Home mounted before startup
  // finished — Starting preloads it), wait for it so the first fetch already
  // uses the right space instead of the fallback.
  useEffect(() => {
    if (spaceReady) return
    let cancelled = false
    void loadSelectedSpace().then(() => {
      if (cancelled) return
      setSelectedSpaceId(getSelectedSpace())
      setSpaceReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [spaceReady])

  useEffect(() => {
    if (!isCurrent || !spaceReady) return
    catalogueRequest.current = { seq: 0 }
    void fetchSpaces()
    return () => {
      catalogueRequest.current = null
    }
  }, [isCurrent, spaceReady, fetchSpaces])
  useBackendEvent('spaces.changed', fetchSpaces)

  useEffect(() => {
    if (!isCurrent || currentSpaceId === null) return
    notesRequest.current = { spaceId: currentSpaceId, seq: 0 }
    void fetchNotes()
    return () => {
      notesRequest.current = null
    }
  }, [isCurrent, currentSpaceId, fetchNotes])
  // A rename or role change of the current space arrives as space.changed too.
  useLiveRefresh(
    () => {
      void fetchNotes()
      void fetchSpaces()
    },
    {
      spaceId: currentSpaceId ?? undefined,
      enabled: isCurrent && currentSpaceId !== null,
      includeCollection: false
    }
  )

  // Persist the selection whenever it changes: explicit picks and the fallback
  // after the space was left or removed both land here.
  const catalogueReady = spaces !== null
  useEffect(() => {
    if (!spaceReady || !catalogueReady) return
    setSelectedSpaceId(currentSpaceId)
    setSelectedSpace(currentSpaceId)
  }, [catalogueReady, currentSpaceId, spaceReady])

  useEffect(() => {
    if (currentSpaceId === null) return
    let active = true
    void call<Parameters<typeof rememberWriterRoster>[1]>('members.list', { spaceId: currentSpaceId })
      .then((roster) => {
        if (!active) return
        rememberWriterRoster(currentSpaceId, roster)
        setListRevision((revision) => revision + 1)
      })
      .catch(() => {
        // Attribution is optional when the roster is unavailable.
      })
    return () => {
      active = false
    }
  }, [currentSpaceId])

  const closeOverlay = useCallback(() => {
    setOverlay(null)
    setDeletingSpace(null)
  }, [])

  const closeLibrary = useCallback(() => {
    closeOverlay()
    if (!returnToNote.current) return
    returnToNote.current = false
    void pop()
  }, [closeOverlay, pop])

  const folderPaths = useMemo(() => buildFolderPaths(folders), [folders])
  const writerNames = currentSpaceId === null ? undefined : getWriterNames(currentSpaceId)
  const interactive = canWrite(currentSpace)
  const selectedNote =
    interactive && actionNote?.spaceId === currentSpaceId
      ? notes.find((note) => note.noteId === actionNote.noteId)
      : undefined

  const updateNotes = useCallback((spaceId: string, update: (notes: NoteSummary[]) => NoteSummary[]) => {
    const rows = getNoteList(spaceId)
    if (!rows) return
    rememberNoteList(spaceId, undefined, { ...rows, notes: update(rows.notes) })
    setListRevision((revision) => revision + 1)
  }, [])

  const afterDelete = useCallback(
    (note: NoteSummary, spaceId: string) =>
      updateNotes(spaceId, (notes) => notes.filter((n) => n.noteId !== note.noteId)),
    [updateNotes]
  )

  const togglePin = useCallback(
    async (note: NoteSummary) => {
      if (currentSpaceId === null) return
      try {
        await call('notes.pin', { spaceId: currentSpaceId, noteId: note.noteId, pinned: !note.pinned })
        updateNotes(currentSpaceId, (notes) =>
          notes.map((n) => (n.noteId === note.noteId ? { ...n, pinned: !n.pinned } : n))
        )
      } catch (e) {
        Alert.alert('Couldn’t update the note', userMessage(e))
      }
    },
    [currentSpaceId, updateNotes]
  )

  const offerUndo = noteUndoForSpace(currentSpaceId ?? '')
  const selection = useNoteSelection({
    spaceId: currentSpaceId,
    writable: interactive && isCurrent,
    notes,
    refresh: fetchNotes,
    onDeleted: (deleted, spaceId) => {
      offerUndo(deleted)
      if (notesRequest.current === null) return
      const ids = new Set(deleted.map((note) => note.noteId))
      updateNotes(spaceId, (items) => items.filter((note) => !ids.has(note.noteId)))
    }
  })
  const { ids: selectedIds, toggle: toggleSelection, cancel: cancelSelection } = selection
  const selecting = selectedIds !== null
  const keptNoteId = !selecting && keptPlace?.spaceId === currentSpaceId ? keptPlace.noteId : undefined
  const items = useMemo(() => buildHomeList(notes.filter((note) => note.noteId !== keptNoteId)), [notes, keptNoteId])

  useBackHandler(() => {
    if (overlay !== null) {
      if (overlay === 'library') closeLibrary()
      else closeOverlay()
      return true
    }
    if (!selecting) return false
    cancelSelection()
    return true
  })

  // The Library and Home overlays share the same space operations.
  const doLeave = useCallback(async (space: Space) => {
    try {
      const res = await call<{ pending: boolean }>('spaces.leave', { spaceId: space.spaceId })
      if (res.pending) Alert.alert('Space removed', PENDING_REMOVAL_MESSAGE)
    } catch (e) {
      Alert.alert('Couldn’t leave the space', userMessage(e))
    }
  }, [])

  const doDelete = useCallback(async (space: Space) => {
    try {
      const res = await call<{ pending: boolean }>('spaces.delete', { spaceId: space.spaceId })
      if (res.pending) Alert.alert('Space removed', PENDING_REMOVAL_MESSAGE)
    } catch (e) {
      Alert.alert('Couldn’t delete the space', userMessage(e))
    }
  }, [])

  const actionsForSpace = (space: Space) =>
    sharedSpaceActions({
      space,
      account: accountStatus,
      onShare: () => {
        closeOverlay()
        void push('members', { spaceId: space.spaceId, spaceName: space.name })
      },
      onLeave: () => {
        closeOverlay()
        void doLeave(space)
      },
      onDelete: () => setDeletingSpace(space)
    })

  const openFolders = () => {
    if (!currentSpace) return
    closeOverlay()
    void push('folders', { spaceId: currentSpace.spaceId, spaceName: currentSpace.name })
  }

  const confirmDelete = useCallback(
    (note: NoteSummary) => {
      if (currentSpaceId !== null) {
        requestNoteDelete({ spaceId: currentSpaceId, note, onDeleted: () => afterDelete(note, currentSpaceId) })
      }
    },
    [currentSpaceId, afterDelete]
  )

  const longPressNote = useCallback(
    (note: NoteSummary) => {
      if (currentSpaceId !== null) setActionNote({ spaceId: currentSpaceId, noteId: note.noteId })
    },
    [currentSpaceId]
  )

  const openNote = useCallback(
    (note: NoteSummary) => {
      if (currentSpaceId === null) return
      void push('editor', { spaceId: currentSpaceId, noteId: note.noteId })
    },
    [push, currentSpaceId]
  )

  const keyExtractor = useCallback((item: HomeListItem<NoteSummary>) => item.key, [])

  const renderItem = useCallback(
    ({ item }: { item: HomeListItem<NoteSummary> }) => {
      if (item.kind === 'section') {
        return (
          <View
            style={styles.section}
            accessible
            accessibilityRole="header"
            accessibilityLabel={`${item.title}, ${item.count} ${item.count === 1 ? 'note' : 'notes'}`}
          >
            <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>{item.title}</Text>
            <Text style={[styles.sectionCount, { color: theme.colors.textHint }]}>{item.count}</Text>
          </View>
        )
      }
      const note = item.note
      return (
        <NoteRow
          note={note}
          interactive={interactive}
          checked={selectedIds?.has(note.noteId)}
          folderName={folderPaths.get(note.folderId) ?? null}
          writerName={writerNames?.get(note.updatedBy) ?? null}
          theme={theme}
          onOpen={selecting ? toggleSelection : openNote}
          onTogglePin={togglePin}
          onDelete={confirmDelete}
          onLongPress={longPressNote}
        />
      )
    },
    [
      interactive,
      selectedIds,
      selecting,
      toggleSelection,
      folderPaths,
      writerNames,
      theme,
      styles,
      openNote,
      togglePin,
      confirmDelete,
      longPressNote
    ]
  )

  const loadError = catalogueError || (currentSpaceId !== null && notesError === currentSpaceId)
  const loading = !loadError && (spaces === null || (currentSpace !== null && rows === undefined))
  const empty = !loadError && rows !== undefined && notes.length === 0

  const listHeader = (
    <View>
      <UpdateCard />
      {syncState === 'update-required' ? <UpdateRequired /> : null}
      {accountStatus?.phraseSaved === false ? (
        <View style={styles.reminder}>
          <PhraseReminder
            onSave={() => {
              nav.push('phrase')
            }}
            dismissible
          />
        </View>
      ) : null}
      <View style={styles.intro}>
        <Text accessibilityRole="header" style={[styles.pageTitle, { color: theme.colors.text }]}>
          All notes
        </Text>
        {currentSpace && !selecting ? (
          <TouchableOpacity
            onPress={openFolders}
            style={styles.browseButton}
            accessibilityRole="button"
            accessibilityLabel="Browse folders"
          >
            <FolderTree size={20} color={theme.colors.accent} strokeWidth={1.75} />
            <Text style={[styles.browseLabel, { color: theme.colors.accent }]}>Browse folders</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      {currentSpace && !interactive ? (
        <Text style={[styles.accessMessage, { color: theme.colors.textMuted }]} accessibilityLiveRegion="polite">
          {spaceAccessMessage(currentSpace.access)}
        </Text>
      ) : null}
      {keptPlace && !selecting && spaces?.some(({ spaceId }) => spaceId === keptPlace.spaceId) ? (
        <ResumeCard
          place={keptPlace}
          onResume={() => {
            const { spaceId, noteId, line, keptAt } = keptPlace
            void push('editor', { spaceId, noteId, scrollTo: line, resume: keptAt })
          }}
        />
      ) : null}
    </View>
  )

  const deleteConfirmation = deletingSpace ? (
    <DeleteSpaceModal
      visible
      spaceName={deletingSpace.name}
      onCancel={() => setDeletingSpace(null)}
      onConfirm={() => {
        setDeletingSpace(null)
        void doDelete(deletingSpace)
      }}
    />
  ) : null

  const content = (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.paper }]}>
      {selecting ? (
        <SelectionHeader selection={selection} />
      ) : (
        <View
          style={[styles.header, { borderBottomColor: theme.colors.border }]}
          onLayout={({ nativeEvent }) => setHeaderHeight(nativeEvent.layout.height)}
        >
          <TouchableOpacity
            style={styles.headerButton}
            onPress={() => setOverlay('library')}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Open Library"
          >
            <Menu size={24} color={theme.colors.text} strokeWidth={1.75} />
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.spaceSwitch}
            onPress={() => setOverlay('switcher')}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={currentSpace ? `Switch space, ${currentSpace.name}` : 'Switch space'}
            accessibilityState={{ expanded: overlay === 'switcher' }}
          >
            <Text style={[styles.headerTitle, { color: theme.colors.text }]} numberOfLines={1}>
              {currentSpace?.name ?? 'Spaces'}
            </Text>
            <ChevronDown size={20} color={theme.colors.textMuted} strokeWidth={1.75} />
          </TouchableOpacity>
          {sync && SyncIcon && status ? (
            <TouchableOpacity
              style={styles.syncStatus}
              accessibilityRole="button"
              accessibilityLabel={`Devices and sync. ${syncText(status)}`}
              onPress={() => void push('devices')}
            >
              <SyncIcon size={20} color={theme.sync[sync.color]} strokeWidth={1.75} />
              <Text style={[styles.syncLabel, { color: theme.colors.textMuted }]} numberOfLines={1}>
                {sync.short}
              </Text>
            </TouchableOpacity>
          ) : null}
          {currentSpace ? (
            <TouchableOpacity
              style={styles.headerButton}
              onPress={() => setOverlay('options')}
              accessibilityRole="button"
              accessibilityLabel="Space options"
            >
              <EllipsisVertical size={20} color={theme.colors.text} strokeWidth={1.75} />
            </TouchableOpacity>
          ) : null}
        </View>
      )}

      {loadError ? <ListLoadError onRetry={onRefresh} /> : null}
      <FlatList
        key={currentSpaceId}
        ref={listRef}
        {...scrollProps}
        data={items}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        refreshing={refreshing}
        onRefresh={onRefresh}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          loading ? (
            <ActivityIndicator style={styles.spinner} color={theme.colors.primary} />
          ) : empty ? (
            <Text style={[styles.emptyText, { color: theme.colors.textMuted }]}>
              No notes yet. Tap New note to write one.
            </Text>
          ) : undefined
        }
      />

      {overlay === 'options' && currentSpace ? (
        <SpaceOptions
          space={currentSpace}
          actions={actionsForSpace(currentSpace)}
          onClose={closeOverlay}
          onNewFolder={() => {
            closeOverlay()
            void push('createFolder', { spaceId: currentSpace.spaceId })
          }}
          onManageFolders={openFolders}
          onSelectNotes={() => {
            closeOverlay()
            selection.start()
          }}
        >
          {deleteConfirmation}
        </SpaceOptions>
      ) : null}
      <SpaceSwitcher
        open={overlay === 'switcher'}
        headerHeight={headerHeight}
        spaces={spaces ?? []}
        currentSpaceId={currentSpaceId}
        onClose={closeOverlay}
        onSelectSpace={setSelectedSpaceId}
        onLongPressSpace={(space) => showSharedSpaceActions(space, actionsForSpace(space))}
      >
        {overlay === 'switcher' ? deleteConfirmation : null}
      </SpaceSwitcher>
      <Drawer
        open={overlay === 'library'}
        spaces={spaces ?? []}
        currentSpaceId={currentSpaceId}
        folders={folders}
        account={accountStatus}
        onClose={closeLibrary}
        onSelectSpace={(spaceId) => {
          returnToNote.current = false
          setSelectedSpaceId(spaceId)
        }}
        onOpenFolder={(folderId, folderName) => {
          if (currentSpace) {
            returnToNote.current = false
            nav.push('folderNotes', {
              spaceId: currentSpace.spaceId,
              spaceName: currentSpace.name,
              folderId,
              folderName
            })
          }
        }}
        onLeaveSpace={(space) => {
          void doLeave(space)
        }}
        onDeleteSpace={(space) => {
          void doDelete(space)
        }}
      />
    </SafeAreaView>
  )
  return (
    <>
      {content}
      {undoBar}
      {selecting ? <SelectionBar selection={selection} /> : bottomBar}
      <NoteActionsSheet
        spaceId={currentSpaceId ?? ''}
        note={selectedNote}
        writable={interactive}
        onClose={() => setActionNote(null)}
        onChanged={() => void fetchNotes()}
        onDeleted={(note) => {
          if (currentSpaceId !== null) afterDelete(note, currentSpaceId)
        }}
      />
      {selection.movePicker && <MoveNotePicker {...selection.movePicker} />}
    </>
  )
}

function SpaceOptions({
  space,
  actions,
  onClose,
  onNewFolder,
  onManageFolders,
  onSelectNotes,
  children
}: {
  space: Space
  actions: ReturnType<typeof sharedSpaceActions>
  onClose: () => void
  onNewFolder: () => void
  onManageFolders: () => void
  onSelectNotes: () => void
  children: React.ReactNode
}) {
  const { colors } = useTheme()
  const [share, membership] = actions
  const row = (Icon: typeof FolderPlus, label: string, onPress: () => void, destructive = false) => {
    const color = destructive ? colors.danger : colors.text
    return (
      <TouchableOpacity
        style={actionStyles.option}
        accessibilityRole="menuitem"
        accessibilityLabel={label}
        onPress={onPress}
      >
        <Icon size={20} color={color} strokeWidth={1.75} />
        <Text style={[actionStyles.label, { color }]}>{label}</Text>
      </TouchableOpacity>
    )
  }
  return (
    <HomeActionSheet title={space.name} label="space options" onClose={onClose}>
      <ScrollView accessibilityRole="menu" accessibilityLabel="Space options" style={actionStyles.options}>
        {share ? row(UsersRound, share.text, share.onPress) : null}
        {canWrite(space) ? row(FolderPlus, 'New folder', onNewFolder) : null}
        {row(FolderTree, 'Manage folders', onManageFolders)}
        {canWrite(space) ? row(ListChecks, 'Select notes', onSelectNotes) : null}
        {membership ? row(membership.style ? Trash2 : LogOut, membership.text, membership.onPress, true) : null}
      </ScrollView>
      {children}
    </HomeActionSheet>
  )
}

function HomeActionSheet({
  title,
  label,
  onClose,
  children
}: {
  title: string
  label: string
  onClose: () => void
  children: React.ReactNode
}) {
  const { colors } = useTheme()
  return (
    <Modal transparent statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View style={actionStyles.backdrop}>
        <TouchableOpacity
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
          onPress={onClose}
          activeOpacity={1}
          accessibilityRole="button"
          accessibilityLabel={`Dismiss ${label}`}
        />
        <SafeAreaView
          edges={['bottom', 'left', 'right']}
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          style={[actionStyles.sheet, { backgroundColor: colors.paper }]}
        >
          <View style={[actionStyles.handle, { backgroundColor: colors.borderStrong }]} />
          <View style={[actionStyles.header, { borderBottomColor: colors.border }]}>
            <Text style={[actionStyles.title, { color: colors.text }]} accessibilityRole="header">
              {title}
            </Text>
            <TouchableOpacity
              style={actionStyles.close}
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={`Close ${label}`}
            >
              <X size={20} color={colors.text} strokeWidth={1.75} />
            </TouchableOpacity>
          </View>
          {children}
        </SafeAreaView>
      </View>
    </Modal>
  )
}

const actionStyles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: corner.dialog, borderTopRightRadius: corner.dialog, maxHeight: '90%' },
  handle: { width: 32, height: 4, borderRadius: corner.pill, alignSelf: 'center', marginTop: spacing.xs },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.lg,
    borderBottomWidth: 1
  },
  title: { flex: 1, fontSize: textSize.title, lineHeight: 28, fontWeight: textWeight.semibold },
  close: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: textSize.ui, lineHeight: 20 },
  options: { flexGrow: 0, flexShrink: 1 },
  option: { minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.lg, gap: spacing.md }
})

function useStyles() {
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          minHeight: HEADER_HEIGHT,
          borderBottomWidth: 1
        },
        headerButton: {
          minWidth: 48,
          minHeight: 48,
          alignItems: 'center',
          justifyContent: 'center'
        },
        spaceSwitch: {
          flex: 1,
          minWidth: 48,
          minHeight: 48,
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm
        },
        headerTitle: {
          flexShrink: 1,
          fontSize: textSize.title,
          lineHeight: 28,
          fontWeight: textWeight.semibold
        },
        syncStatus: {
          minWidth: spacing.xxxl,
          minHeight: spacing.xxxl,
          maxWidth: '44%',
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.xs,
          paddingHorizontal: spacing.xs
        },
        syncLabel: { flexShrink: 1, fontSize: textSize.small, lineHeight: 16 },
        intro: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          columnGap: spacing.sm,
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.lg
        },
        pageTitle: {
          fontSize: textSize.display,
          lineHeight: 36,
          fontWeight: textWeight.semibold
        },
        browseButton: {
          minWidth: 48,
          minHeight: 48,
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm
        },
        browseLabel: { flexShrink: 1, fontSize: textSize.ui, lineHeight: 20 },
        accessMessage: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md, fontSize: textSize.ui },
        reminder: {
          paddingHorizontal: 16,
          paddingVertical: 8
        },
        listContent: {
          flexGrow: 1,
          paddingBottom: spacing.sm
        },
        section: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          paddingTop: spacing.lg,
          paddingBottom: spacing.sm,
          paddingHorizontal: spacing.lg
        },
        sectionTitle: { fontSize: textSize.body, lineHeight: 22, fontWeight: textWeight.semibold },
        sectionCount: { fontSize: textSize.small, lineHeight: 16 },
        spinner: {
          marginTop: 16
        },
        emptyText: {
          fontSize: textSize.body,
          textAlign: 'center',
          padding: 24
        }
      }),
    []
  )
}
