import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, FlatList, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { call } from '../api'
import { confirmDeleteNote } from '../confirm'
import FabMenu from './FabMenu'
import type { FabAction } from './FabMenu'
import { userMessage } from '../labels'
import { useNav, useBackHandler } from '../nav'
import { NoteRow } from '../components/NoteRow'
import { useLiveRefresh } from '../hooks/useLiveRefresh'
import { useTheme } from '../theme'
import type { Folder, NoteSummary, Space } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type FolderNotesProps = Record<string, unknown>

type FolderNotesParams = {
  spaceId?: string
  spaceName?: string
  folderId?: string | null
  folderName?: string | null
}

// Swipe actions live in the shared NoteRow (components/NoteRow.tsx);
// the undo bar below keeps this screen's snackbar timing.
const UNDO_MS = 5000

// Notes list for a space + folder. folderId null means "all notes in the
// space" (the All option on the Folders screen). Supports swipe actions
// (pin/delete), a delete undo bar, long-press actions (pin/delete/move) and
// the long-press FAB menu for new note types.
export default function FolderNotes(_props: FolderNotesProps) {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles()

  // Params are captured once at mount: while another screen sits on top of the
  // stack, `nav.current` points at that screen, not this one.
  const [params] = useState(() => (nav.current.params ?? {}) as FolderNotesParams)
  const spaceId = params.spaceId ?? ''
  const spaceName = params.spaceName ?? ''
  const folderId = typeof params.folderId === 'string' && params.folderId !== '' ? params.folderId : null
  const folderName = typeof params.folderName === 'string' ? params.folderName : null

  const [notes, setNotes] = useState<NoteSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [writable, setWritable] = useState(true)
  const [menuOpen, setMenuOpen] = useState(false)

  // The last deleted note, shown in the undo bar until restored or dismissed.
  const [undoable, setUndoable] = useState<NoteSummary | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // The note being moved (long-press → Move) and the folders it can move to.
  const [moving, setMoving] = useState<NoteSummary | null>(null)
  const [moveFolders, setMoveFolders] = useState<Folder[]>([])

  useBackHandler(() => {
    if (menuOpen) {
      setMenuOpen(false)
      return true
    }
    if (moving !== null) {
      setMoving(null)
      return true
    }
    if (undoable !== null) {
      setUndoable(null)
      if (undoTimer.current !== null) {
        clearTimeout(undoTimer.current)
        undoTimer.current = null
      }
      return true
    }
    return false
  })

  const fetchNotes = useCallback(async () => {
    if (!spaceId) return
    try {
      const listParams: { spaceId: string; folderId?: string } = { spaceId }
      if (folderId !== null) listParams.folderId = folderId
      const list = await call<NoteSummary[]>('notes.list', listParams)
      setNotes(list.filter((n) => !n.deleted))
    } catch {
      // notes.list failing can mean the space was deleted on another device:
      // when spaces.list no longer knows it, go Home instead of showing a
      // stale note list where every action would fail.
      try {
        const spaces = await call<Space[]>('spaces.list', {})
        if (!spaces.some((s) => s.spaceId === spaceId)) {
          void nav.reset('home')
          return
        }
      } catch {
        // spaces.list failed too — keep the stale list
      }
    } finally {
      setLoading(false)
    }
  }, [spaceId, folderId, nav])

  // Refresh on mount and whenever the list is shown again: the screen
  // unmounts when another is pushed (App.tsx renders only the top route) and
  // remounts on the way back, so changes made in the editor would otherwise
  // be invisible here. While mounted the screen is always the top route, so
  // isCurrent is always true at this point.
  const isCurrent = nav.current.name === 'folderNotes'
  useEffect(() => {
    if (isCurrent) void fetchNotes()
  }, [isCurrent, fetchNotes])
  useLiveRefresh(
    () => {
      void fetchNotes()
    },
    { spaceId, enabled: isCurrent }
  )

  // Let the undo bar's timer die with the screen.
  useEffect(() => {
    return () => {
      if (undoTimer.current !== null) clearTimeout(undoTimer.current)
    }
  }, [])

  // Read-only spaces hide the create affordances (same rule as the desktop v2 shell).
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const list = await call<Space[]>('spaces.list', {})
        const space = list.find((s) => s.spaceId === spaceId)
        if (!cancelled) setWritable(space?.writable ?? false)
      } catch {
        if (!cancelled) setWritable(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [spaceId])

  // New notes need a folder (notes.createText requires folderId). From the
  // All view, target the first folder — creating a "Notes" folder if the space
  // has none yet — so "New note" always works.
  const resolveTargetFolder = useCallback(async (): Promise<string> => {
    if (folderId !== null) return folderId
    const folders = await call<Folder[]>('folders.list', { spaceId })
    const first = folders.find((f) => !f.deleted)
    if (first !== undefined) return first.folderId
    const created = await call<{ folderId: string }>('folders.create', { spaceId, name: 'Notes' })
    return created.folderId
  }, [folderId, spaceId])

  const createNote = useCallback(async () => {
    if (creating || spaceId === '' || !writable) return
    setCreating(true)
    try {
      const target = await resolveTargetFolder()
      const { noteId } = await call<{ noteId: string }>('notes.createText', {
        spaceId,
        folderId: target,
        name: 'Untitled',
        text: ''
      })
      nav.push('editor', { spaceId, noteId })
    } catch (e) {
      Alert.alert('Couldn\u2019t create note', userMessage(e))
    } finally {
      setCreating(false)
    }
  }, [creating, spaceId, writable, resolveTargetFolder, nav])

  // Quick checklist: a new note seeded with an empty todo item.
  const createChecklist = useCallback(async () => {
    if (creating || spaceId === '' || !writable) return
    setCreating(true)
    try {
      const target = await resolveTargetFolder()
      const { noteId } = await call<{ noteId: string }>('notes.createText', {
        spaceId,
        folderId: target,
        name: 'Checklist',
        text: '- [ ] '
      })
      nav.push('editor', { spaceId, noteId })
    } catch (e) {
      Alert.alert('Couldn\u2019t create checklist', userMessage(e))
    } finally {
      setCreating(false)
    }
  }, [creating, spaceId, writable, resolveTargetFolder, nav])

  const onFabPick = useCallback(
    (action: FabAction) => {
      setMenuOpen(false)
      if (action === 'note') void createNote()
      else if (action === 'checklist') void createChecklist()
    },
    [createNote, createChecklist]
  )

  const togglePin = useCallback(
    async (note: NoteSummary) => {
      try {
        await call('notes.pin', { spaceId, noteId: note.noteId, pinned: !note.pinned })
        setNotes((prev) => prev.map((n) => (n.noteId === note.noteId ? { ...n, pinned: !note.pinned } : n)))
      } catch (e) {
        Alert.alert('Couldn\u2019t update the note', userMessage(e))
      }
    },
    [spaceId]
  )

  const showUndoBar = useCallback((note: NoteSummary) => {
    setUndoable(note)
    if (undoTimer.current !== null) clearTimeout(undoTimer.current)
    undoTimer.current = setTimeout(() => {
      setUndoable(null)
      undoTimer.current = null
    }, UNDO_MS)
  }, [])

  const deleteNote = useCallback(
    async (note: NoteSummary) => {
      if (undoable !== null) {
        // Only one deleted note is undoable at a time — drop the old bar.
        setUndoable(null)
      }
      try {
        await call('notes.delete', { spaceId, noteId: note.noteId })
        setNotes((prev) => prev.filter((n) => n.noteId !== note.noteId))
        showUndoBar(note)
      } catch (e) {
        Alert.alert('Couldn\u2019t delete the note', userMessage(e))
      }
    },
    [spaceId, undoable, showUndoBar]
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
      await call('notes.restore', { spaceId, noteId: note.noteId })
    } catch (e) {
      Alert.alert('Couldn\u2019t restore the note', userMessage(e))
    }
    await fetchNotes()
  }, [undoable, spaceId, fetchNotes])

  const startMove = useCallback(
    async (note: NoteSummary) => {
      try {
        const folders = await call<Folder[]>('folders.list', { spaceId })
        setMoveFolders(folders.filter((f) => !f.deleted && f.folderId !== note.folderId))
        setMoving(note)
      } catch (e) {
        Alert.alert('Couldn\u2019t move the note', userMessage(e))
      }
    },
    [spaceId]
  )

  const doMove = useCallback(
    async (folderId: string) => {
      const note = moving
      setMoving(null)
      if (note === null) return
      try {
        await call('notes.move', { spaceId, noteId: note.noteId, folderId })
        await fetchNotes()
      } catch (e) {
        Alert.alert('Couldn\u2019t move the note', userMessage(e))
      }
    },
    [moving, spaceId, fetchNotes]
  )

  // Full multi-select is parked; long-press offers the same actions as
  // an Android three-button alert (backdrop/outside tap dismisses it).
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

  const visible = useMemo(() => {
    const alive = notes.filter((n) => !n.deleted)
    alive.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return b.updatedAt - a.updatedAt
    })
    return alive
  }, [notes])

  const renderItem = useCallback(
    ({ item }: { item: NoteSummary }) => (
      <NoteRow
        note={item}
        spaceId={spaceId}
        interactive={writable}
        theme={theme}
        onOpen={() => {
          nav.push('editor', { spaceId, noteId: item.noteId })
        }}
        onTogglePin={() => {
          void togglePin(item)
        }}
        onDelete={() => {
          confirmDeleteNote(item.name || 'Untitled', () => {
            void deleteNote(item)
          })
        }}
        onLongPress={() => {
          longPressNote(item)
        }}
      />
    ),
    [nav, spaceId, theme, writable, togglePin, deleteNote, longPressNote]
  )

  const keyExtractor = useCallback((item: NoteSummary) => item.noteId, [])

  const title = folderName ?? 'All notes'
  const emptyText = folderName !== null ? 'No notes in this folder yet.' : 'No notes in this space yet.'

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => {
            nav.pop()
          }}
          hitSlop={{ top: 10, bottom: 10, left: 4, right: 12 }}
        >
          <Text style={[styles.back, { color: theme.colors.primary }]}>‹ Back</Text>
        </TouchableOpacity>
        <View style={[styles.titleWrap, { flexShrink: 1, minWidth: 0 }]}>
          <Text style={[styles.title, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
            {title}
          </Text>
          {spaceName !== '' ? (
            <Text style={[styles.titleMeta, { color: theme.colors.textMuted }]} numberOfLines={1} ellipsizeMode="tail">
              in {spaceName}
            </Text>
          ) : null}
        </View>
      </View>

      <FlatList
        data={visible}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        refreshing={loading}
        onRefresh={fetchNotes}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={[styles.emptyText, { color: theme.colors.textMuted }]}>{emptyText}</Text>
            {writable ? (
              <TouchableOpacity
                style={[styles.emptyButton, { backgroundColor: theme.colors.primary }]}
                onPress={() => {
                  void createNote()
                }}
                disabled={creating}
              >
                <Text style={styles.emptyButtonText}>+ New note</Text>
              </TouchableOpacity>
            ) : null}
          </View>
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
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Text style={[styles.snackbarAction, { color: theme.colors.primary }]}>Undo</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {writable ? (
        <TouchableOpacity
          style={[
            styles.fab,
            theme.elevation.raised,
            { backgroundColor: creating ? theme.colors.border : theme.colors.primary }
          ]}
          onPress={() => {
            void createNote()
          }}
          onLongPress={() => {
            setMenuOpen(true)
          }}
          disabled={creating}
          activeOpacity={0.85}
        >
          <Text style={styles.fabText}>+</Text>
        </TouchableOpacity>
      ) : null}
      {writable ? (
        <FabMenu
          visible={menuOpen}
          onPick={onFabPick}
          onClose={() => {
            setMenuOpen(false)
          }}
        />
      ) : null}

      {moving !== null ? (
        <View style={styles.modalBackdrop}>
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
                    <Text style={styles.moveRowIcon}>📁</Text>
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
          gap: 12,
          paddingHorizontal: 16,
          paddingTop: spacing.md,
          paddingBottom: 4
        },
        back: {
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        },
        titleWrap: {
          flex: 1,
          gap: 2
        },
        title: {
          fontSize: textSize.title,
          fontWeight: textWeight.semibold
        },
        titleMeta: {
          fontSize: textSize.ui
        },
        listContent: {
          flexGrow: 1,
          // clear the 56 dp action button and its margin
          paddingBottom: spacing.xxxl * 2
        },
        empty: {
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center',
          padding: 24,
          gap: 16
        },
        emptyText: {
          fontSize: textSize.body,
          textAlign: 'center'
        },
        emptyButton: {
          paddingVertical: spacing.md,
          paddingHorizontal: spacing.lg,
          borderRadius: corner.card
        },
        emptyButtonText: {
          color: 'white',
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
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
          backgroundColor: 'rgba(0,0,0,0.5)',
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
        moveRowIcon: {
          fontSize: textSize.body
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
        fabText: {
          color: 'white',
          fontSize: textSize.display,
          fontWeight: textWeight.semibold,
          lineHeight: 30
        }
      }),
    []
  )
}
