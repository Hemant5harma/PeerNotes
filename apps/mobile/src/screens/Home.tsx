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
import { useAccountStatus } from '../account'
import { confirmDeleteNote, deleteNoteAndClearPlace, NOTE_DELETE_UNDO_MS } from '../confirm'
import { PhraseReminder } from '../account/Reminder'
import UpdateCard from '../updates/UpdateCard'
import UpdateRequired from '../updates/UpdateRequired'
import { syncLabels, userMessage } from '../labels'
import { useNav, useBackHandler, type Route } from '../nav'
import { PENDING_REMOVAL_MESSAGE } from '../spaceActions'
import { Drawer, sharedSpaceActions, showSharedSpaceActions } from '../components/Drawer'
import { DeleteSpaceModal } from '../components/DeleteSpaceModal'
import { MoveNotePicker, NoteActionsSheet } from '../components/NoteActionsSheet'
import { NoteRow } from '../components/NoteRow'
import { ResumeCard, useResumePlace } from '../components/ResumeCard'
import { applyToNotes, SelectionBar, SelectionHeader, useNoteSelection } from '../components/SelectionBar'
import { SpaceSwitcher } from '../components/SpaceSwitcher'
import { buildFolderPaths, buildHomeList, type HomeListItem } from '../homeList'
import { resolveCurrentSpace } from '../currentSpace'
import { getSelectedSpace, isSelectedSpaceLoaded, loadSelectedSpace, setSelectedSpace } from '../selectedSpace'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { useLiveRefresh } from '../hooks/useLiveRefresh'
import { useTheme } from '../theme'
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
  const [status, setStatus] = useState<{ spaceId: string; state: SyncStateName } | null>(null)
  useEffect(() => {
    if (spaceId === null) return
    let live = true
    let busy = false
    const refresh = async () => {
      if (busy || AppState.currentState !== 'active') return
      busy = true
      try {
        const statuses = await call<{ spaceId: string; state: SyncStateName }[]>('sync.status', {})
        if (live) {
          const next = statuses.find((entry) => entry.spaceId === spaceId) ?? null
          setStatus((previous) =>
            previous?.spaceId === next?.spaceId && previous?.state === next?.state ? previous : next
          )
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

  return status?.spaceId === spaceId ? status.state : null
}

type HomeProps = {
  scrollRequest: number
  onCurrentSpaceChange: (space: Space | null) => void
  bottomBar?: React.ReactNode
}

// A pushed screen unmounts Home, but the original route can still be revisited.
const openedLibraryRoutes = new WeakSet<Route>()

export default function Home({ scrollRequest, onCurrentSpaceChange, bottomBar }: HomeProps) {
  const nav = useNav()
  const { current, push } = nav
  const theme = useTheme()
  const styles = useStyles()
  const listRef = useRef<FlatList<HomeListItem<NoteSummary>>>(null)
  const handledScrollRequest = useRef(scrollRequest)
  const [headerHeight, setHeaderHeight] = useState(HEADER_HEIGHT)
  const [overlay, setOverlay] = useState<'library' | 'switcher' | 'options' | null>(null)

  const [spaces, setSpaces] = useState<Space[] | null>(null)
  // Remembered space (change mobile-remember-space): start from the id kept by
  // selectedSpace.ts, wait for its file to be read before the first fetch,
  // and save the id whenever the selection changes.
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(getSelectedSpace())
  const [spaceReady, setSpaceReady] = useState(isSelectedSpaceLoaded())
  // A left or removed space falls back to the personal space, then the first one.
  const currentSpace = useMemo(() => spaces && resolveCurrentSpace(spaces, selectedSpaceId), [spaces, selectedSpaceId])
  const currentSpaceId = currentSpace?.spaceId ?? null
  const syncState = useHomeSyncStatus(currentSpaceId)
  const sync = syncState === null ? null : syncLabels[syncState]
  const SyncIcon = sync === null || syncState === null ? null : syncIcons[syncState]
  const [notes, setNotes] = useState<NoteSummary[]>([])
  const [folders, setFolders] = useState<Folder[]>([])
  const [listSpaceId, setListSpaceId] = useState<string | null>(null)
  const [catalogueLoading, setCatalogueLoading] = useState(true)
  const [notesLoading, setNotesLoading] = useState(false)
  const [writers, setWriters] = useState<{ spaceId: string; names: Map<string, string> } | null>(null)
  const [deletingSpace, setDeletingSpace] = useState<Space | null>(null)
  const [actionNote, setActionNote] = useState<{ spaceId: string; noteId: string } | null>(null)
  const { status: accountStatus } = useAccountStatus(60000)
  const keptPlace = useResumePlace()

  // Capture the space at delete time so Undo also works after switching spaces.
  const [undoable, setUndoable] = useState<{ notes: NoteSummary[]; spaceId: string } | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Requests can finish out of order or after the screen or space changes.
  const catalogueRequest = useRef<{ seq: number } | null>(null)
  const notesRequest = useRef<{ spaceId: string; seq: number } | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const fetchSpaces = useCallback(async () => {
    const request = catalogueRequest.current
    if (request === null) return
    const seq = ++request.seq
    try {
      const list = await call<Space[]>('spaces.list', {})
      if (request !== catalogueRequest.current || seq !== request.seq) return
      setSpaces([...list].sort(personalFirst))
    } catch {
      // Keep the last catalogue and remembered selection on failure.
    } finally {
      if (request === catalogueRequest.current && seq === request.seq) setCatalogueLoading(false)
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
      setNotes(spaceNotes.filter((n) => !n.deleted))
      setFolders(spaceFolders.filter((f) => !f.deleted))
    } catch {
      // Keep the last list for this space on failure.
    } finally {
      if (request === notesRequest.current && seq === request.seq) setNotesLoading(false)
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
    listRef.current?.scrollToOffset({ offset: 0, animated: true })
  }, [scrollRequest])

  useEffect(() => {
    if (!isCurrent || current.params?.openLibrary !== true || openedLibraryRoutes.has(current)) return
    openedLibraryRoutes.add(current)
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
    setListSpaceId(currentSpaceId)
    setNotes([])
    setFolders([])
    setNotesLoading(true)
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
    if (!catalogueReady) return
    setSelectedSpaceId(currentSpaceId)
    setSelectedSpace(currentSpaceId)
  }, [catalogueReady, currentSpaceId])

  // The roster is loaded once per selected space. A note's updatedBy is a writer key.
  useEffect(() => {
    if (currentSpaceId === null) return
    let cancelled = false
    void (async () => {
      try {
        const res = await call<{
          persons: { personId: string; displayName: string }[]
          devices: { writer: string; person: string; label: string; thisDevice: boolean }[]
        }>('members.list', {
          spaceId: currentSpaceId
        })
        if (cancelled) return
        const people = new Map(res.persons.map((person) => [person.personId, person.displayName]))
        const names = new Map<string, string>()
        for (const device of res.devices) {
          const name = device.thisDevice ? 'You' : people.get(device.person)?.trim() || device.label?.trim()
          if (name) names.set(device.writer, name)
        }
        setWriters({ spaceId: currentSpaceId, names })
      } catch {
        // Attribution is optional when the roster is unavailable.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [currentSpaceId])

  // Let the undo bar's timer die with the screen.
  useEffect(() => {
    return () => {
      if (undoTimer.current !== null) clearTimeout(undoTimer.current)
    }
  }, [])

  const closeOverlay = useCallback(() => {
    setOverlay(null)
    setDeletingSpace(null)
  }, [])

  const listIsCurrent = listSpaceId === currentSpaceId
  const folderPaths = useMemo(() => buildFolderPaths(folders), [folders])
  const writerNames = writers?.spaceId === currentSpaceId ? writers.names : null
  const interactive = currentSpace?.writable === true && currentSpace.role !== 'viewer'
  const selectedNote =
    interactive && listIsCurrent && actionNote?.spaceId === currentSpaceId
      ? notes.find((note) => note.noteId === actionNote.noteId)
      : undefined

  const togglePin = useCallback(
    async (note: NoteSummary) => {
      if (currentSpaceId === null) return
      try {
        await call('notes.pin', { spaceId: currentSpaceId, noteId: note.noteId, pinned: !note.pinned })
        setNotes((prev) => prev.map((n) => (n.noteId === note.noteId ? { ...n, pinned: !n.pinned } : n)))
      } catch (e) {
        Alert.alert('Couldn’t update the note', userMessage(e))
      }
    },
    [currentSpaceId]
  )

  const showUndoBar = useCallback((notes: NoteSummary[], spaceId: string) => {
    setUndoable({ notes, spaceId })
    if (undoTimer.current !== null) clearTimeout(undoTimer.current)
    undoTimer.current = setTimeout(() => {
      setUndoable(null)
      undoTimer.current = null
    }, NOTE_DELETE_UNDO_MS)
  }, [])

  const selection = useNoteSelection({
    spaceId: currentSpaceId,
    writable: interactive && isCurrent,
    notes: listIsCurrent ? notes : [],
    refresh: fetchNotes,
    onDeleted: (deleted, spaceId) => {
      const request = notesRequest.current
      if (request === null) return
      if (request.spaceId === spaceId) {
        const ids = new Set(deleted.map((note) => note.noteId))
        setNotes((items) => items.filter((note) => !ids.has(note.noteId)))
      }
      showUndoBar(deleted, spaceId)
    }
  })
  const { ids: selectedIds, toggle: toggleSelection, cancel: cancelSelection } = selection
  const selecting = selectedIds !== null
  const keptNoteId = !selecting && keptPlace?.spaceId === currentSpaceId ? keptPlace.noteId : undefined
  const items = useMemo(
    () => buildHomeList(listIsCurrent ? notes.filter((note) => note.noteId !== keptNoteId) : []),
    [listIsCurrent, notes, keptNoteId]
  )

  useBackHandler(() => {
    if (overlay !== null) {
      closeOverlay()
      return true
    }
    if (!selecting) return false
    cancelSelection()
    return true
  })

  const deleteNote = useCallback(
    async (note: NoteSummary) => {
      if (currentSpaceId === null) return
      if (undoable !== null) setUndoable(null)
      try {
        await deleteNoteAndClearPlace(currentSpaceId, note.noteId)
        setNotes((prev) => prev.filter((n) => n.noteId !== note.noteId))
        showUndoBar([note], currentSpaceId)
      } catch (e) {
        Alert.alert('Couldn’t delete the note', userMessage(e))
      }
    },
    [currentSpaceId, undoable, showUndoBar]
  )

  const undoDelete = useCallback(async () => {
    if (undoTimer.current !== null) {
      clearTimeout(undoTimer.current)
      undoTimer.current = null
    }
    setUndoable(null)
    if (undoable === null) return
    await applyToNotes(
      undoable.notes,
      ({ noteId }) => call('notes.restore', { spaceId: undoable.spaceId, noteId }),
      undoable.notes.length === 1 ? 'Couldn’t restore the note' : 'Couldn’t restore the selected notes'
    )
    await fetchNotes()
  }, [undoable, fetchNotes])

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
    (note: NoteSummary) => confirmDeleteNote(note.name || 'Untitled', () => void deleteNote(note)),
    [deleteNote]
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

  const loading = catalogueLoading || (currentSpace !== null && (!listIsCurrent || notesLoading))
  const empty = !loading && notes.length === 0 && currentSpace !== null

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
      {keptPlace && !selecting ? (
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
          {sync && SyncIcon ? (
            <View style={styles.syncStatus}>
              <SyncIcon size={20} color={theme.sync[sync.color]} strokeWidth={1.75} />
              <Text style={[styles.syncLabel, { color: theme.colors.textMuted }]}>
                {syncState === 'up-to-date' ? 'Synced' : sync.short}
              </Text>
            </View>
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

      <FlatList
        ref={listRef}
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

      {undoable !== null ? (
        <View
          style={[
            styles.snackbar,
            theme.elevation.raised,
            { backgroundColor: theme.colors.bgElevated, borderColor: theme.colors.border }
          ]}
        >
          <Text style={[styles.snackbarText, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
            {undoable.notes.length === 1
              ? `“${undoable.notes[0].name || 'Untitled'}” deleted`
              : `${undoable.notes.length} notes deleted`}
          </Text>
          <TouchableOpacity
            onPress={() => {
              void undoDelete()
            }}
            style={styles.undoButton}
            accessibilityRole="button"
            accessibilityLabel="Undo"
          >
            <Text style={[styles.snackbarAction, { color: theme.colors.primary }]}>Undo</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <NoteActionsSheet
        spaceId={currentSpaceId ?? ''}
        note={selectedNote}
        writable={interactive}
        onClose={() => setActionNote(null)}
        onChanged={() => void fetchNotes()}
        onDeleted={(note) => {
          setNotes((items) => items.filter((item) => item.noteId !== note.noteId))
          if (currentSpaceId !== null) showUndoBar([note], currentSpaceId)
        }}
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
        folders={listIsCurrent ? folders : []}
        account={accountStatus}
        onClose={closeOverlay}
        onSelectSpace={setSelectedSpaceId}
        onOpenFolder={(folderId, folderName) => {
          if (currentSpace) {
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
      {selecting ? <SelectionBar selection={selection} /> : bottomBar}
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
        {space.writable && space.role !== 'viewer' ? row(FolderPlus, 'New folder', onNewFolder) : null}
        {row(FolderTree, 'Manage folders', onManageFolders)}
        {space.writable && space.role !== 'viewer' ? row(ListChecks, 'Select notes', onSelectNotes) : null}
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
        },
        snackbar: {
          position: 'absolute',
          left: spacing.md,
          right: spacing.md,
          bottom: spacing.sm,
          minHeight: 64,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingHorizontal: 16,
          paddingVertical: spacing.sm,
          borderRadius: corner.card,
          borderWidth: StyleSheet.hairlineWidth
        },
        snackbarText: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.ui
        },
        snackbarAction: {
          fontSize: textSize.ui,
          fontWeight: textWeight.semibold
        },
        undoButton: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }
      }),
    []
  )
}
