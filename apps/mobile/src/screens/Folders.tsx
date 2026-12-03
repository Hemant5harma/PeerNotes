import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, FlatList, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { call } from '../api'
import { userMessage } from '../labels'
import { useLiveRefresh } from '../hooks/useLiveRefresh'
import { flattenFolders } from '../folderTree'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import type { Folder, Space } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
const UNDO_MS = 5000

type FoldersProps = Record<string, unknown>

type FoldersParams = {
  spaceId?: string
  spaceName?: string
}

type Row = { kind: 'all' } | { kind: 'folder'; folder: Folder; depth: number }

// True when `candidateId` is `folderId` itself or nested anywhere under it
// (walking parentId chains upward): moving a folder into one of those would
// create a cycle. The core enforces the rule too; this keeps the picker clean.
function isSelfOrDescendant(folders: Folder[], folderId: string, candidateId: string): boolean {
  const byId = new Map(folders.map((f) => [f.folderId, f]))
  let current: string | undefined = candidateId
  while (current !== undefined) {
    if (current === folderId) return true
    current = byId.get(current)?.parentId ?? undefined
  }
  return false
}

export default function Folders(_props: FoldersProps) {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles(theme)

  // Params are captured once at mount: while another screen sits on top of the
  // stack, `nav.current` points at that screen, not this one.
  const [params] = useState(() => (nav.current.params ?? {}) as FoldersParams)
  const spaceId = params.spaceId ?? ''
  const spaceName = params.spaceName ?? ''

  const [folders, setFolders] = useState<Folder[]>([])
  const [loading, setLoading] = useState(true)
  const [writable, setWritable] = useState(false)

  // The folder being moved (long-press → Move) and the folders it may move
  // under (every other non-deleted folder except its own descendants).
  const [moving, setMoving] = useState<Folder | null>(null)
  const [moveFolders, setMoveFolders] = useState<Folder[]>([])

  // The last deleted folder, shown in the undo bar until restored or dismissed.
  const [undoable, setUndoable] = useState<Folder | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (undoTimer.current !== null) clearTimeout(undoTimer.current)
    },
    []
  )

  const fetchFolders = useCallback(async () => {
    if (!spaceId) return
    try {
      const [list, spaces] = await Promise.all([
        call<Folder[]>('folders.list', { spaceId }),
        call<Space[]>('spaces.list', {})
      ])
      const space = spaces.find((s) => s.spaceId === spaceId)
      setWritable(space?.writable === true && space.role !== 'viewer')
      setFolders(list)
    } catch {
      setWritable(false)
      // folders.list failing can mean the space was deleted on another
      // device: when spaces.list no longer knows it, go Home instead of
      // showing a stale folder list where every action would fail.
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
  }, [spaceId, nav])

  useEffect(() => {
    void fetchFolders()
  }, [fetchFolders])
  useLiveRefresh(
    () => {
      void fetchFolders()
    },
    { spaceId }
  )

  const rows = useMemo<Row[]>(() => flattenFolders(folders).map((r) => ({ kind: 'folder', ...r })), [folders])

  const openNotes = useCallback(
    (folderId: string | null, folderName: string | null) => {
      nav.push('folderNotes', { spaceId, spaceName, folderId, folderName })
    },
    [nav, spaceId, spaceName]
  )

  const startFolderMove = useCallback(
    (folder: Folder) => {
      if (!writable) return
      const alive = folders.filter((f) => !f.deleted)
      setMoveFolders(alive.filter((f) => !isSelfOrDescendant(folders, folder.folderId, f.folderId)))
      setMoving(folder)
    },
    [folders, writable]
  )

  const doFolderMove = useCallback(
    async (parentId: string | null) => {
      const folder = moving
      setMoving(null)
      if (folder === null || !writable) return
      try {
        await call('folders.update', { spaceId, folderId: folder.folderId, parentId })
        await fetchFolders()
      } catch (e) {
        Alert.alert('Couldn\u2019t move the folder', userMessage(e))
      }
    },
    [moving, spaceId, fetchFolders, writable]
  )

  const deleteFolder = useCallback(
    async (folder: Folder) => {
      if (!writable) return
      try {
        await call('folders.delete', { spaceId, folderId: folder.folderId })
        await fetchFolders()
        // Only one deleted folder is undoable at a time.
        setUndoable(folder)
        if (undoTimer.current !== null) clearTimeout(undoTimer.current)
        undoTimer.current = setTimeout(() => {
          setUndoable(null)
          undoTimer.current = null
        }, UNDO_MS)
      } catch (e) {
        Alert.alert('Couldn\u2019t delete the folder', userMessage(e))
      }
    },
    [spaceId, fetchFolders, writable]
  )

  const undoDelete = useCallback(async () => {
    if (undoTimer.current !== null) {
      clearTimeout(undoTimer.current)
      undoTimer.current = null
    }
    const folder = undoable
    setUndoable(null)
    if (folder === null || !writable) return
    try {
      await call('folders.restore', { spaceId, folderId: folder.folderId })
    } catch (e) {
      Alert.alert('Couldn\u2019t restore the folder', userMessage(e))
    }
    await fetchFolders()
  }, [undoable, spaceId, fetchFolders, writable])

  // Long-press actions, mirroring the note list: rename, move or delete.
  const longPressFolder = useCallback(
    (folder: Folder) => {
      if (!writable) return
      Alert.alert(folder.name, undefined, [
        {
          text: 'Rename',
          onPress: () => {
            nav.push('createFolder', { spaceId, folderId: folder.folderId, name: folder.name })
          }
        },
        {
          text: 'Move',
          onPress: () => {
            startFolderMove(folder)
          }
        },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            Alert.alert(
              'Delete folder',
              'Delete “' + folder.name + '” with its subfolders and notes? You can undo this.',
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Delete',
                  style: 'destructive',
                  onPress: () => {
                    void deleteFolder(folder)
                  }
                }
              ]
            )
          }
        }
      ])
    },
    [nav, spaceId, startFolderMove, deleteFolder, writable]
  )

  const renderItem = useCallback(
    ({ item }: { item: Row }) => {
      if (item.kind === 'all') {
        return (
          <TouchableOpacity
            style={[styles.row, { borderBottomColor: theme.colors.border }]}
            onPress={() => {
              openNotes(null, null)
            }}
            activeOpacity={0.7}
          >
            <Text style={[styles.rowIcon, { color: theme.colors.primary }]}>🗂</Text>
            <View style={styles.rowText}>
              <Text style={[styles.name, { color: theme.colors.text }]} numberOfLines={1}>
                All notes
              </Text>
              <Text style={[styles.meta, { color: theme.colors.textMuted }]} numberOfLines={1}>
                Every note in this space
              </Text>
            </View>
          </TouchableOpacity>
        )
      }
      const { folder, depth } = item
      return (
        <TouchableOpacity
          style={[styles.row, { borderBottomColor: theme.colors.border, paddingLeft: 16 + depth * 20 }]}
          onPress={() => {
            openNotes(folder.folderId, folder.name)
          }}
          onLongPress={
            writable
              ? () => {
                  longPressFolder(folder)
                }
              : undefined
          }
          accessibilityHint={!writable ? 'You can view this space but not change it' : undefined}
          activeOpacity={0.7}
        >
          <Text style={[styles.rowIcon, { color: theme.colors.primary }]}>📁</Text>
          <View style={styles.rowText}>
            <Text style={[styles.name, { color: theme.colors.text }]} numberOfLines={1}>
              {folder.name}
            </Text>
          </View>
          <Text style={[styles.chevron, { color: theme.colors.textMuted }]}>›</Text>
        </TouchableOpacity>
      )
    },
    [openNotes, styles, theme, writable, longPressFolder]
  )

  const keyExtractor = useCallback((item: Row) => {
    return item.kind === 'all' ? 'all' : item.folder.folderId
  }, [])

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
        <Text style={[styles.headerTitle, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
          {spaceName || 'Space'}
        </Text>
        {writable ? (
          <TouchableOpacity
            style={[styles.actionButton, { borderColor: theme.colors.border }]}
            onPress={() => nav.push('createFolder', { spaceId })}
            accessibilityLabel="New folder"
          >
            <Text style={[styles.actionText, { color: theme.colors.primary }]}>+</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      <FlatList
        data={rows}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        refreshing={loading}
        onRefresh={fetchFolders}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={[styles.emptyText, { color: theme.colors.textMuted }]}>No folders yet.</Text>
            {writable ? (
              <TouchableOpacity
                style={[styles.emptyButton, { backgroundColor: theme.colors.primary }]}
                onPress={() => nav.push('createFolder', { spaceId })}
              >
                <Text style={styles.emptyButtonText}>+ New folder</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        }
      />

      {writable && undoable !== null ? (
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

      {writable && moving !== null ? (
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
              Move “{moving.name}”
            </Text>
            <ScrollView style={styles.moveList}>
              <TouchableOpacity
                style={[styles.moveRow, { borderBottomColor: theme.colors.border }]}
                onPress={() => {
                  void doFolderMove(null)
                }}
                activeOpacity={0.7}
              >
                <Text style={styles.moveRowIcon}>🗂</Text>
                <Text style={[styles.moveRowText, { color: theme.colors.text }]}>Top level</Text>
              </TouchableOpacity>
              {moveFolders.map((folder) => (
                <TouchableOpacity
                  key={folder.folderId}
                  style={[styles.moveRow, { borderBottomColor: theme.colors.border }]}
                  onPress={() => {
                    void doFolderMove(folder.folderId)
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

function useStyles(theme: { colors: { text: string } }) {
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          paddingHorizontal: 16,
          paddingTop: spacing.md,
          paddingBottom: 4
        },
        back: {
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        },
        headerTitle: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.title,
          fontWeight: textWeight.semibold
        },
        actionButton: {
          paddingVertical: 4,
          paddingHorizontal: 12,
          borderRadius: corner.card,
          borderWidth: 1
        },
        actionText: {
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        },
        listContent: {
          flexGrow: 1
        },
        row: {
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: 16,
          paddingVertical: spacing.lg,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        rowIcon: {
          fontSize: textSize.title,
          marginRight: 12
        },
        rowText: {
          flex: 1,
          minWidth: 0,
          gap: 2
        },
        name: {
          fontSize: textSize.body,
          fontWeight: textWeight.regular
        },
        meta: {
          fontSize: textSize.ui
        },
        chevron: {
          fontSize: textSize.title,
          fontWeight: textWeight.semibold
        },
        empty: {
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center',
          padding: 24,
          gap: 16
        },
        emptyText: {
          fontSize: textSize.body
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
        }
      }),
    [theme.colors.text]
  )
}
