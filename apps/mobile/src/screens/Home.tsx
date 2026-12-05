import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, FlatList, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { call } from '../api'
import { useAccountStatus } from '../account'
import { confirmDeleteNote } from '../confirm'
import { PhraseReminder } from '../account/Reminder'
import UpdateCard from '../updates/UpdateCard'
import UpdateRequired from '../updates/UpdateRequired'
import { useSpaceUpdateRequired } from '../updates/useSpaceUpdateRequired'
import FabMenu from './FabMenu'
import type { FabAction } from './FabMenu'
import { userMessage } from '../labels'
import { useNav, useBackHandler } from '../nav'
import { PENDING_REMOVAL_MESSAGE } from '../spaceActions'
import { Drawer } from '../components/Drawer'
import { NoteRow } from '../components/NoteRow'
import { buildHomeList, type HomeListItem } from '../homeList'
import { resolveCurrentSpace } from '../currentSpace'
import { getSelectedSpace, isSelectedSpaceLoaded, loadSelectedSpace, setSelectedSpace } from '../selectedSpace'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { useLiveRefresh } from '../hooks/useLiveRefresh'
import { useTheme } from '../theme'
import type { Folder, NoteSummary, Space } from '../types'
import { Folder as FolderIcon, Menu, Plus, Search } from 'lucide-react-native'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
function personalFirst(a: Space, b: Space): number {
  if (a.kind === 'personal' && b.kind !== 'personal') return -1
  if (b.kind === 'personal' && a.kind !== 'personal') return 1
  return a.name.localeCompare(b.name)
}

// Mobile redesign 8b: Home is a clean list of the current space's notes —
// pinned on top, then recent. Spaces,
// folders and space management live in the Drawer.
export default function Home() {
  const nav = useNav()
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
  const updateRequired = useSpaceUpdateRequired(currentSpaceId)
  const [notes, setNotes] = useState<NoteSummary[]>([])
  const [folders, setFolders] = useState<Folder[]>([])
  const [listSpaceId, setListSpaceId] = useState<string | null>(null)
  const [catalogueLoading, setCatalogueLoading] = useState(true)
  const [notesLoading, setNotesLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [selfId, setSelfId] = useState<string | null>(null)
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

  const isCurrent = nav.current.name === 'home'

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

  // This device's writer id in the current space (note.updatedBy is the writing
  // device's writer key, which differs per space).
  useEffect(() => {
    if (currentSpaceId === null) {
      setSelfId(null)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const res = await call<{ devices: Array<{ writer: string; thisDevice: boolean }> }>('members.list', {
          spaceId: currentSpaceId
        })
        const me = res.devices.find((d) => d.thisDevice)
        if (!cancelled) setSelfId(me?.writer ?? null)
      } catch {
        // ignore — the device dot just won't appear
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
      setDrawerOpen(false)
      return true
    }
    if (moving !== null) {
      setMoving(null)
      return true
    }
    if (menuOpen) {
      setMenuOpen(false)
      return true
    }
    return false
  })

  // The FlatList data: Pinned section (when present), then Recent with every
  // other note of the space, both newest first.
  const listIsCurrent = listSpaceId === currentSpaceId
  const items = useMemo(() => buildHomeList(listIsCurrent ? notes : []), [listIsCurrent, notes])
  const folderNames = useMemo(() => new Map(folders.map((f) => [f.folderId, f.name] as const)), [folders])

  const resolveFolder = useCallback(async (spaceId: string): Promise<string> => {
    const folders = await call<Folder[]>('folders.list', { spaceId })
    const first = folders.find((f) => !f.deleted)
    if (first !== undefined) return first.folderId
    const created = await call<{ folderId: string }>('folders.create', { spaceId, name: 'Notes' })
    return created.folderId
  }, [])

  const createNote = useCallback(
    async (kind: 'note' | 'checklist') => {
      const space = currentSpace
      if (creating || space === null) return
      setCreating(true)
      try {
        const folderId = await resolveFolder(space.spaceId)
        const checklist = kind === 'checklist'
        const created = await call<{ noteId: string }>('notes.createText', {
          spaceId: space.spaceId,
          folderId,
          name: checklist ? 'Checklist' : 'Untitled',
          text: checklist ? '- [ ] ' : ''
        })
        nav.push('editor', { spaceId: space.spaceId, noteId: created.noteId })
      } catch (e) {
        Alert.alert('Couldn’t create note', userMessage(e))
      } finally {
        setCreating(false)
      }
    },
    [creating, currentSpace, resolveFolder, nav]
  )

  const onFabPick = useCallback(
    (action: FabAction) => {
      setMenuOpen(false)
      if (action === 'note') void createNote('note')
      else if (action === 'checklist') void createNote('checklist')
    },
    [createNote]
  )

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

  const longPressNote = useCallback(
    (note: NoteSummary) => {
      Alert.alert(note.name || 'Untitled', undefined, [
        {
          text: note.pinned ? 'Unpin' : 'Pin',
          onPress: () => {
            void togglePin(note)
          }
        },
        {
          text: 'Move',
          onPress: () => {
            void startMove(note)
          }
        },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            confirmDeleteNote(note.name || 'Untitled', () => {
              void deleteNote(note)
            })
          }
        }
      ])
    },
    [togglePin, startMove, deleteNote]
  )

  const openNote = useCallback(
    (note: NoteSummary) => {
      if (currentSpaceId === null) return
      nav.push('editor', { spaceId: currentSpaceId, noteId: note.noteId })
    },
    [nav, currentSpaceId]
  )

  const keyExtractor = useCallback((item: HomeListItem<NoteSummary>) => item.key, [])

  const renderItem = useCallback(
    ({ item }: { item: HomeListItem<NoteSummary> }) => {
      if (item.kind === 'section') {
        return <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>{item.title}</Text>
      }
      const note = item.note
      return (
        <NoteRow
          note={note}
          interactive={currentSpace?.writable ?? false}
          selfId={selfId}
          folderName={folderNames.get(note.folderId) ?? null}
          theme={theme}
          onOpen={() => {
            openNote(note)
          }}
          onTogglePin={() => {
            void togglePin(note)
          }}
          onDelete={() => {
            confirmDeleteNote(note.name || 'Untitled', () => {
              void deleteNote(note)
            })
          }}
          onLongPress={() => {
            longPressNote(note)
          }}
        />
      )
    },
    [currentSpace, selfId, folderNames, theme, styles, openNote, togglePin, deleteNote, longPressNote]
  )

  const loading = catalogueLoading || (currentSpace !== null && (!listIsCurrent || notesLoading))
  const empty = !loading && items.length === 0 && currentSpace !== null

  const listHeader = (
    <View>
      <UpdateCard />
      {updateRequired ? <UpdateRequired /> : null}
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
    </View>
  )

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.headerButton}
          onPress={() => {
            setDrawerOpen(true)
          }}
          hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Open menu"
        >
          <Menu size={24} color={theme.colors.text} strokeWidth={1.75} />
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.headerTitleWrap}
          onPress={() => {
            setDrawerOpen(true)
          }}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Open menu"
        >
          <Text style={[styles.headerTitle, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
            {currentSpace?.name ?? 'Spaces'}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.headerButton}
          onPress={() => {
            nav.push('search')
          }}
          hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Search"
        >
          <Search size={22} color={theme.colors.text} strokeWidth={1.75} />
        </TouchableOpacity>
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
            <Text style={[styles.emptyText, { color: theme.colors.textMuted }]}>No notes yet. Tap + to write one.</Text>
          ) : undefined
        }
      />

      <TouchableOpacity
        style={[
          styles.fab,
          theme.elevation.raised,
          { backgroundColor: creating ? theme.colors.border : theme.colors.primary }
        ]}
        onPress={() => {
          void createNote('note')
        }}
        onLongPress={() => {
          setMenuOpen(true)
        }}
        disabled={creating || currentSpace === null}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel="New note"
        accessibilityHint="Long-press for more options"
      >
        <Plus size={28} color={theme.colors.onPrimary} strokeWidth={2} />
      </TouchableOpacity>
      <FabMenu
        visible={menuOpen}
        onPick={onFabPick}
        onClose={() => {
          setMenuOpen(false)
        }}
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
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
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
              onPress={() => {
                setMoving(null)
              }}
            >
              <Text style={[styles.moveCancelText, { color: theme.colors.primary }]}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      <Drawer
        open={drawerOpen}
        spaces={spaces ?? []}
        currentSpaceId={currentSpaceId}
        folders={listIsCurrent ? folders : []}
        account={accountStatus}
        onClose={() => {
          setDrawerOpen(false)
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
          paddingHorizontal: 16,
          paddingTop: spacing.md,
          paddingBottom: 4
        },
        headerButton: {
          minWidth: 48,
          minHeight: 48,
          alignItems: 'center',
          justifyContent: 'center'
        },
        headerTitleWrap: {
          flex: 1,
          minWidth: 0,
          minHeight: 48,
          justifyContent: 'center'
        },
        headerTitle: {
          fontSize: textSize.title,
          fontWeight: textWeight.semibold
        },
        reminder: {
          paddingHorizontal: 16,
          paddingVertical: 8
        },
        listContent: {
          flexGrow: 1,
          // clear the 56 dp action button and its margin
          paddingBottom: spacing.xxxl * 2
        },
        sectionTitle: {
          fontSize: textSize.small,
          fontWeight: textWeight.semibold,

          marginTop: 16,
          marginBottom: 2,
          paddingHorizontal: 16
        },
        spinner: {
          marginTop: 16
        },
        emptyText: {
          fontSize: textSize.body,
          textAlign: 'center',
          padding: 24
        },
        fab: {
          position: 'absolute',
          right: 20,
          bottom: 24,
          width: 56,
          height: 56,
          borderRadius: corner.pill,
          alignItems: 'center',
          justifyContent: 'center'
        },
        snackbar: {
          position: 'absolute',
          left: 16,
          right: 16,
          bottom: 96,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingHorizontal: 16,
          paddingVertical: spacing.md,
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
