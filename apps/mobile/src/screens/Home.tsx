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
import { confirmDeleteNote, confirmLeaveSpace } from '../confirm'
import { PhraseReminder } from '../account/Reminder'
import UpdateCard from '../updates/UpdateCard'
import UpdateRequired from '../updates/UpdateRequired'
import { syncLabels, userMessage } from '../labels'
import { useNav, useBackHandler, type Route } from '../nav'
import { PENDING_REMOVAL_MESSAGE } from '../spaceActions'
import { Drawer } from '../components/Drawer'
import { DeleteSpaceModal } from '../components/DeleteSpaceModal'
import { NoteRow } from '../components/NoteRow'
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
  Folder as FolderIcon,
  FolderInput,
  FolderTree,
  Menu,
  Pause,
  Pin,
  PinOff,
  RefreshCw,
  Smartphone,
  Trash2,
  WifiOff,
  X
} from 'lucide-react-native'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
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
  drawerOpen: boolean
  onDrawerOpenChange: (open: boolean) => void
  onCurrentSpaceChange: (space: Space | null) => void
}

// A pushed screen unmounts Home, but the original route can still be revisited.
const openedLibraryRoutes = new WeakSet<Route>()

export default function Home({ drawerOpen, onDrawerOpenChange, onCurrentSpaceChange }: HomeProps) {
  const nav = useNav()
  const { current, push } = nav
  const theme = useTheme()
  const styles = useStyles()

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

  // The last deleted note, shown in the undo bar until restored or dismissed.
  // The spaceId is captured at delete time so Undo still targets the right
  // space if the user switches spaces inside the 5-second window.
  const [undoable, setUndoable] = useState<(NoteSummary & { spaceId: string }) | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // The note being moved (long-press → Move) and the folders it can move to.
  const [moving, setMoving] = useState<NoteSummary | null>(null)
  const [moveFolders, setMoveFolders] = useState<Folder[]>([])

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

  useEffect(() => () => onDrawerOpenChange(false), [onDrawerOpenChange])

  useEffect(() => {
    if (!isCurrent || current.params?.openLibrary !== true || openedLibraryRoutes.has(current)) return
    openedLibraryRoutes.add(current)
    onDrawerOpenChange(true)
  }, [current, isCurrent, onDrawerOpenChange])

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

  // Persist the selection whenever it changes: drawer picks and the fallback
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

  useBackHandler(() => {
    if (drawerOpen) {
      onDrawerOpenChange(false)
      return true
    }
    if (moving !== null) {
      setMoving(null)
      return true
    }
    return false
  })

  // The FlatList data: Pinned section (when present), then Recent with every
  // other note of the space, both newest first.
  const listIsCurrent = listSpaceId === currentSpaceId
  const items = useMemo(() => buildHomeList(listIsCurrent ? notes : []), [listIsCurrent, notes])
  const folderPaths = useMemo(() => buildFolderPaths(folders), [folders])
  const writerNames = writers?.spaceId === currentSpaceId ? writers.names : null
  const interactive = currentSpace?.writable ?? false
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

  const showUndoBar = useCallback((note: NoteSummary, spaceId: string) => {
    setUndoable({ ...note, spaceId })
    if (undoTimer.current !== null) clearTimeout(undoTimer.current)
    undoTimer.current = setTimeout(() => {
      setUndoable(null)
      undoTimer.current = null
    }, 5000)
  }, [])

  const deleteNote = useCallback(
    async (note: NoteSummary) => {
      if (currentSpaceId === null) return
      if (undoable !== null) setUndoable(null)
      try {
        await call('notes.delete', { spaceId: currentSpaceId, noteId: note.noteId })
        setNotes((prev) => prev.filter((n) => n.noteId !== note.noteId))
        showUndoBar(note, currentSpaceId)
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
    const note = undoable
    setUndoable(null)
    if (note === null) return
    try {
      await call('notes.restore', { spaceId: note.spaceId, noteId: note.noteId })
    } catch (e) {
      Alert.alert('Couldn’t restore the note', userMessage(e))
    }
    await fetchNotes()
  }, [undoable, fetchNotes])

  const startMove = useCallback(
    async (note: NoteSummary) => {
      if (currentSpaceId === null) return
      try {
        const list = await call<Folder[]>('folders.list', { spaceId: currentSpaceId })
        setMoveFolders(list.filter((f) => !f.deleted && f.folderId !== note.folderId))
        setMoving(note)
      } catch (e) {
        Alert.alert('Couldn’t move the note', userMessage(e))
      }
    },
    [currentSpaceId]
  )

  const doMove = useCallback(
    async (folderId: string) => {
      const note = moving
      setMoving(null)
      if (note === null || currentSpaceId === null) return
      try {
        await call('notes.move', { spaceId: currentSpaceId, noteId: note.noteId, folderId })
        await fetchNotes()
      } catch (e) {
        Alert.alert('Couldn’t move the note', userMessage(e))
      }
    },
    [moving, currentSpaceId, fetchNotes]
  )

  // Space management (long-press in the drawer). The drawer owns the UI flow
  // (Members action, Leave confirmation, typed-name DeleteSpaceModal); these
  // callbacks make the core calls and resettle the current space.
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

  const spaceOptions = () => {
    const space = currentSpace
    if (!space || space.kind === 'personal') return
    Alert.alert(
      space.name,
      undefined,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Share & members',
          onPress: () => void nav.push('members', { spaceId: space.spaceId, spaceName: space.name })
        },
        ...(accountStatus
          ? space.person === accountStatus.personId
            ? [{ text: 'Delete space', style: 'destructive' as const, onPress: () => setDeletingSpace(space) }]
            : [{ text: 'Leave space', onPress: () => confirmLeaveSpace(space.name, () => void doLeave(space)) }]
          : [])
      ],
      { cancelable: true }
    )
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

  const openLibrary = () => onDrawerOpenChange(true)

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
          folderName={folderPaths.get(note.folderId) ?? null}
          writerName={writerNames?.get(note.updatedBy) ?? null}
          theme={theme}
          onOpen={openNote}
          onTogglePin={togglePin}
          onDelete={confirmDelete}
          onLongPress={longPressNote}
        />
      )
    },
    [interactive, folderPaths, writerNames, theme, styles, openNote, togglePin, confirmDelete, longPressNote]
  )

  const loading = catalogueLoading || (currentSpace !== null && (!listIsCurrent || notesLoading))
  const empty = !loading && items.length === 0 && currentSpace !== null

  const listHeader = (
    <View>
      <UpdateCard />
      {syncState === 'update-required' ? <UpdateRequired /> : null}
      {accountStatus?.phraseSaved === false ? (
        <View style={styles.reminder}>
          <PhraseReminder
            onSave={() => {
              nav.push('settings')
            }}
            dismissible
          />
        </View>
      ) : null}
      <View style={styles.intro}>
        <Text accessibilityRole="header" style={[styles.pageTitle, { color: theme.colors.text }]}>
          All notes
        </Text>
        <TouchableOpacity
          onPress={openLibrary}
          style={styles.browseButton}
          accessibilityRole="button"
          accessibilityLabel="Browse folders"
        >
          <FolderTree size={20} color={theme.colors.accent} strokeWidth={1.75} />
          <Text style={[styles.browseLabel, { color: theme.colors.accent }]}>Browse folders</Text>
        </TouchableOpacity>
      </View>
    </View>
  )

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.paper }]}>
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        <TouchableOpacity
          style={styles.spaceSwitch}
          onPress={openLibrary}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={currentSpace ? `Open Library, ${currentSpace.name}` : 'Open Library'}
        >
          <Menu size={24} color={theme.colors.text} strokeWidth={1.75} />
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
        {currentSpace && currentSpace.kind !== 'personal' ? (
          <TouchableOpacity
            style={styles.headerButton}
            onPress={spaceOptions}
            accessibilityRole="button"
            accessibilityLabel="Space options"
          >
            <EllipsisVertical size={20} color={theme.colors.text} strokeWidth={1.75} />
          </TouchableOpacity>
        ) : null}
      </View>

      <FlatList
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
            “{undoable.name || 'Untitled'}” deleted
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

      {moving !== null ? (
        <View style={[styles.modalBackdrop, { backgroundColor: theme.colors.scrim }]}>
          <TouchableOpacity
            style={StyleSheet.absoluteFill}
            activeOpacity={1}
            accessibilityRole="button"
            accessibilityLabel="Close move picker"
            onPress={() => {
              setMoving(null)
            }}
          />
          <View
            style={[
              styles.moveCard,
              theme.elevation.overlay,
              { backgroundColor: theme.colors.bgElevated, borderColor: theme.colors.border }
            ]}
          >
            <Text style={[styles.moveTitle, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
              Move “{moving.name || 'Untitled'}”
            </Text>
            {moveFolders.length === 0 ? (
              <Text style={[styles.moveEmpty, { color: theme.colors.textMuted }]}>No other folder in this space.</Text>
            ) : (
              <ScrollView style={styles.moveList}>
                {moveFolders.map((folder) => (
                  <TouchableOpacity
                    key={folder.folderId}
                    style={[styles.moveRow, { borderBottomColor: theme.colors.border }]}
                    onPress={() => {
                      void doMove(folder.folderId)
                    }}
                    activeOpacity={0.7}
                    accessibilityRole="button"
                    accessibilityLabel={folder.name}
                  >
                    <FolderIcon size={16} color={theme.colors.textMuted} strokeWidth={1.75} />
                    <Text
                      style={[styles.moveRowText, { color: theme.colors.text }]}
                      numberOfLines={1}
                      ellipsizeMode="tail"
                    >
                      {folder.name}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            )}
            <TouchableOpacity
              style={styles.moveCancel}
              accessibilityRole="button"
              accessibilityLabel="Cancel"
              onPress={() => {
                setMoving(null)
              }}
            >
              <Text style={[styles.moveCancelText, { color: theme.colors.primary }]}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      {selectedNote ? (
        <NoteActions
          note={selectedNote}
          onClose={() => setActionNote(null)}
          onMove={() => void startMove(selectedNote)}
          onPin={() => void togglePin(selectedNote)}
          onDelete={() => confirmDelete(selectedNote)}
        />
      ) : null}
      {deletingSpace ? (
        <DeleteSpaceModal
          visible
          spaceName={deletingSpace.name}
          onCancel={() => setDeletingSpace(null)}
          onConfirm={() => {
            setDeletingSpace(null)
            void doDelete(deletingSpace)
          }}
        />
      ) : null}
      <Drawer
        open={drawerOpen}
        spaces={spaces ?? []}
        currentSpaceId={currentSpaceId}
        folders={listIsCurrent ? folders : []}
        account={accountStatus}
        onClose={() => {
          onDrawerOpenChange(false)
        }}
        onSelectSpace={(spaceId) => {
          setSelectedSpaceId(spaceId)
        }}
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
}

function NoteActions({
  note,
  onClose,
  onMove,
  onPin,
  onDelete
}: {
  note: NoteSummary
  onClose: () => void
  onMove: () => void
  onPin: () => void
  onDelete: () => void
}) {
  const { colors } = useTheme()
  const PinIcon = note.pinned ? PinOff : Pin
  const pinLabel = note.pinned ? 'Unpin' : 'Pin'
  const run = (action: () => void) => {
    onClose()
    action()
  }
  return (
    <Modal transparent statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View style={actionStyles.backdrop}>
        <TouchableOpacity
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
          onPress={onClose}
          activeOpacity={1}
          accessibilityRole="button"
          accessibilityLabel="Dismiss note actions"
        />
        <SafeAreaView
          edges={['bottom', 'left', 'right']}
          accessibilityViewIsModal
          style={[actionStyles.sheet, { backgroundColor: colors.paper }]}
        >
          <View style={[actionStyles.handle, { backgroundColor: colors.borderStrong }]} />
          <View style={[actionStyles.header, { borderBottomColor: colors.border }]}>
            <Text style={[actionStyles.title, { color: colors.text }]} accessibilityRole="header">
              {note.name || 'Untitled'}
            </Text>
            <TouchableOpacity
              style={actionStyles.close}
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Close note actions"
            >
              <X size={20} color={colors.text} strokeWidth={1.75} />
            </TouchableOpacity>
          </View>
          <View style={actionStyles.shortcuts}>
            {[
              { Icon: FolderInput, label: 'Move', action: onMove },
              { Icon: PinIcon, label: pinLabel, action: onPin }
            ].map(({ Icon, label, action }) => (
              <TouchableOpacity
                key={label}
                style={[actionStyles.shortcut, { backgroundColor: colors.paper2 }]}
                onPress={() => run(action)}
                accessibilityRole="button"
                accessibilityLabel={label}
              >
                <Icon size={24} color={colors.text} strokeWidth={1.75} />
                <Text style={[actionStyles.label, { color: colors.text }]}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <TouchableOpacity
            style={[actionStyles.delete, { borderTopColor: colors.border }]}
            onPress={() => run(onDelete)}
            accessibilityRole="button"
            accessibilityLabel="Delete"
          >
            <Trash2 size={20} color={colors.danger} strokeWidth={1.75} />
            <Text style={[actionStyles.label, { color: colors.danger }]}>Delete</Text>
          </TouchableOpacity>
        </SafeAreaView>
      </View>
    </Modal>
  )
}

const actionStyles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: corner.dialog, borderTopRightRadius: corner.dialog },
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
  shortcuts: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  shortcut: {
    flex: 1,
    minHeight: 64,
    gap: spacing.xs,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.sm,
    borderRadius: corner.control
  },
  label: { fontSize: textSize.ui, lineHeight: 20 },
  delete: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    gap: spacing.md,
    borderTopWidth: 1
  }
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
          minHeight: 56,
          paddingLeft: spacing.lg,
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
        undoButton: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
        modalBackdrop: {
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          justifyContent: 'center',
          alignItems: 'center',
          padding: 24,
          elevation: 6
        },
        moveCard: {
          alignSelf: 'stretch',
          maxHeight: 400,
          borderRadius: corner.card,
          borderWidth: StyleSheet.hairlineWidth
        },
        moveTitle: {
          fontSize: textSize.body,
          fontWeight: textWeight.semibold,
          padding: 16,
          paddingBottom: 8
        },
        moveEmpty: {
          fontSize: textSize.ui,
          padding: 16,
          paddingTop: 0
        },
        moveList: {
          maxHeight: 320,
          flexGrow: 0
        },
        moveRow: {
          flexDirection: 'row',
          alignItems: 'center',
          minHeight: 48,
          gap: 12,
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        moveRowText: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.body
        },
        moveCancel: {
          alignItems: 'center',
          minHeight: 48,
          padding: spacing.lg
        },
        moveCancelText: {
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        }
      }),
    []
  )
}
