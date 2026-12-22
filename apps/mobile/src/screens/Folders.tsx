import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, FlatList, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  EllipsisVertical,
  Folder as FolderIcon,
  FolderOpen,
  Folders as FoldersIcon,
  Plus,
  X
} from 'lucide-react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { call } from '../api'
import { canWrite } from '../canWrite'
import { spaceAccessMessage } from '@peernotes/shared/space-access'
import { flattenFolders } from '../folderTree'
import { useLiveRefresh } from '../hooks/useLiveRefresh'
import { userMessage } from '../labels'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import { radii, space, type, weight } from '../theme/tokens'
import type { Folder, Space } from '../types'

const UNDO_MS = 5000
type FoldersParams = { spaceId?: string; spaceName?: string }
type FolderRow = ReturnType<typeof flattenFolders>[number]

function TreeRowContent({
  row,
  onOpen,
  onManage,
  selected
}: {
  row: FolderRow
  onOpen: (folder: Folder) => void
  onManage?: (folder: Folder) => void
  selected?: boolean
}) {
  const { colors } = useTheme()
  const { folder, depth } = row
  const picking = selected !== undefined
  const Icon = selected ? FolderOpen : FolderIcon
  const manage = onManage && (() => onManage(folder))
  return (
    <View style={[styles.treeRow, !picking && { borderBottomWidth: 1, borderColor: colors.border }]}>
      <TouchableOpacity
        style={[
          styles.row,
          styles.folderButton,
          { paddingLeft: space.lg + depth * space.lg },
          selected && { backgroundColor: colors.selected }
        ]}
        onPress={() => onOpen(folder)}
        onLongPress={manage}
        accessibilityRole="button"
        accessibilityLabel={folder.name}
        accessibilityHint={manage ? 'Long press for folder actions' : undefined}
        accessibilityState={picking ? { selected } : undefined}
        accessibilityActions={manage ? [{ name: 'longpress', label: 'Folder actions' }] : undefined}
        onAccessibilityAction={
          manage
            ? ({ nativeEvent }) => {
                if (nativeEvent.actionName === 'longpress') manage()
              }
            : undefined
        }
      >
        <Icon size={20} color={colors.textMuted} strokeWidth={1.75} />
        <Text style={[styles.rowText, { color: colors.text }]} numberOfLines={1}>
          {folder.name}
        </Text>
        {selected ? (
          <Check size={20} color={colors.accent} strokeWidth={1.75} />
        ) : !picking ? (
          <ChevronRight size={20} color={colors.textMuted} strokeWidth={1.75} />
        ) : null}
      </TouchableOpacity>
      {manage ? (
        <TouchableOpacity
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel={`Folder actions for ${folder.name}`}
          onPress={manage}
        >
          <EllipsisVertical size={20} color={colors.text} strokeWidth={1.75} />
        </TouchableOpacity>
      ) : null}
    </View>
  )
}

const TreeRow = React.memo?.(TreeRowContent) ?? TreeRowContent

function folderPath(id: string | null, byId: Map<string, Folder>) {
  const names: string[] = []
  const seen = new Set<string>()
  while (id && !seen.has(id)) {
    seen.add(id)
    const folder = byId.get(id)
    if (!folder) break
    names.unshift(folder.name)
    id = folder.parentId
  }
  return names
}

export default function Folders() {
  const nav = useNav()
  const { colors } = useTheme()
  const [params] = useState(() => (nav.current.params ?? {}) as FoldersParams)
  const { spaceId = '', spaceName = 'Space' } = params

  const [folders, setFolders] = useState<Folder[]>([])
  const [loading, setLoading] = useState(true)
  const [currentSpace, setCurrentSpace] = useState<Space | null>(null)
  const writable = canWrite(currentSpace)
  const [moving, setMoving] = useState<Folder | null>(null)
  const [destination, setDestination] = useState<string | null>(null)
  const [undoable, setUndoable] = useState<Folder | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const movingInFlight = useRef(false)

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
      setCurrentSpace(spaces.find((entry) => entry.spaceId === spaceId) ?? null)
      setFolders(list)
    } catch {
      setCurrentSpace(null)
      // If another device removed the space, the directory is stale.
      try {
        const spaces = await call<Space[]>('spaces.list', {})
        if (!spaces.some((item) => item.spaceId === spaceId)) void nav.reset('home')
      } catch {
        // The stale list is still available to read.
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

  const rows = useMemo(() => flattenFolders(folders), [folders])
  const byId = useMemo(() => new Map(rows.map(({ folder }) => [folder.folderId, folder])), [rows])
  const destinations = useMemo(() => {
    if (!moving) return []
    const blocked = new Set([moving.folderId])
    return rows.filter(({ folder }) => {
      if (folder.parentId && blocked.has(folder.parentId)) blocked.add(folder.folderId)
      return !blocked.has(folder.folderId)
    })
  }, [moving, rows])
  const validDestination =
    Boolean(moving && byId.has(moving.folderId)) &&
    (destination === null || destinations.some(({ folder }) => folder.folderId === destination))

  const openNotes = useCallback(
    (folder: Folder) => {
      nav.push('folderNotes', { spaceId, spaceName, folderId: folder.folderId, folderName: folder.name })
    },
    [nav, spaceId, spaceName]
  )

  async function commitMove() {
    if (!moving || !writable || !validDestination || movingInFlight.current) return
    const folderId = moving.folderId
    setMoving(null)
    movingInFlight.current = true
    try {
      await call('folders.update', { spaceId, folderId, parentId: destination })
      await fetchFolders()
    } catch (e) {
      Alert.alert('Couldn’t move the folder', userMessage(e))
    } finally {
      movingInFlight.current = false
    }
  }

  const deleteFolder = useCallback(
    async (folder: Folder) => {
      if (!writable) return
      try {
        await call('folders.delete', { spaceId, folderId: folder.folderId })
        await fetchFolders()
        setUndoable(folder)
        if (undoTimer.current !== null) clearTimeout(undoTimer.current)
        undoTimer.current = setTimeout(() => {
          setUndoable(null)
          undoTimer.current = null
        }, UNDO_MS)
      } catch (e) {
        Alert.alert('Couldn’t delete the folder', userMessage(e))
      }
    },
    [spaceId, fetchFolders, writable]
  )

  async function undoDelete() {
    if (undoTimer.current !== null) {
      clearTimeout(undoTimer.current)
      undoTimer.current = null
    }
    const folder = undoable
    setUndoable(null)
    if (!folder || !writable) return
    try {
      await call('folders.restore', { spaceId, folderId: folder.folderId })
    } catch (e) {
      Alert.alert('Couldn’t restore the folder', userMessage(e))
    }
    await fetchFolders()
  }

  const manage = useCallback(
    (folder: Folder) => {
      if (!writable) return
      Alert.alert(
        folder.name,
        undefined,
        [
          {
            text: 'Rename',
            onPress: () => nav.push('createFolder', { spaceId, folderId: folder.folderId, name: folder.name })
          },
          {
            text: 'Move',
            onPress: () => {
              setDestination(folder.parentId)
              setMoving(folder)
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
                  { text: 'Delete', style: 'destructive', onPress: () => void deleteFolder(folder) }
                ]
              )
            }
          }
        ],
        { cancelable: true }
      )
    },
    [deleteFolder, nav, spaceId, writable]
  )

  const renderItem = useCallback(
    ({ item }: { item: FolderRow }) => (
      <TreeRow row={item} onOpen={openNotes} onManage={writable ? manage : undefined} />
    ),
    [manage, openNotes, writable]
  )
  const selectDestination = useCallback((folder: Folder) => setDestination(folder.folderId), [])
  const renderDestination = useCallback(
    ({ item }: { item: FolderRow }) => (
      <TreeRow row={item} selected={destination === item.folder.folderId} onOpen={selectDestination} />
    ),
    [destination, selectDestination]
  )
  const newFolder = () => nav.push('createFolder', { spaceId })
  const cancelMove = () => setMoving(null)

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: colors.paper }]}>
      <View style={[styles.header, { borderColor: colors.border }]}>
        <TouchableOpacity
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={nav.pop}
        >
          <ArrowLeft size={20} color={colors.text} strokeWidth={1.75} />
        </TouchableOpacity>
        <Text accessibilityRole="header" style={[styles.headerTitle, { color: colors.text }]} numberOfLines={1}>
          {spaceName || 'Space'}
        </Text>
        {writable ? (
          <TouchableOpacity
            style={[styles.iconButton, styles.newFolderButton]}
            accessibilityRole="button"
            accessibilityLabel="New folder"
            onPress={newFolder}
          >
            <Plus size={20} color={colors.accent} strokeWidth={1.75} />
            <Text style={[styles.buttonText, { color: colors.accent }]}>New folder</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      <FlatList
        data={rows}
        renderItem={renderItem}
        keyExtractor={(item) => item.folder.folderId}
        refreshing={loading}
        onRefresh={fetchFolders}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={
          currentSpace && !writable ? (
            <Text style={[styles.accessMessage, { color: colors.textMuted }]} accessibilityLiveRegion="polite">
              {spaceAccessMessage(currentSpace.access)}
            </Text>
          ) : undefined
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={[styles.rowText, { color: colors.textMuted }]}>No folders yet.</Text>
            {writable ? (
              <TouchableOpacity
                style={[styles.primary, { backgroundColor: colors.accent }]}
                accessibilityRole="button"
                accessibilityLabel="New folder"
                onPress={newFolder}
              >
                <Text style={[styles.buttonText, { color: colors.onAccent }]}>+ New folder</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        }
      />

      {writable && undoable ? (
        <View
          style={[styles.undo, { backgroundColor: colors.paper2, borderColor: colors.border }]}
          accessibilityLiveRegion="polite"
        >
          <Text style={[styles.undoText, { color: colors.text }]} numberOfLines={2}>
            “{undoable.name || 'Untitled'}” deleted
          </Text>
          <TouchableOpacity
            style={styles.iconButton}
            accessibilityRole="button"
            accessibilityLabel="Undo"
            onPress={() => void undoDelete()}
          >
            <Text style={[styles.buttonText, { color: colors.accent }]}>Undo</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {writable && moving ? (
        <Modal visible onRequestClose={cancelMove} animationType="slide">
          <SafeAreaView style={[styles.container, { backgroundColor: colors.paper }]}>
            <View style={[styles.header, { borderColor: colors.border }]}>
              <TouchableOpacity
                style={styles.iconButton}
                accessibilityRole="button"
                accessibilityLabel="Cancel move"
                onPress={cancelMove}
              >
                <X size={20} color={colors.text} strokeWidth={1.75} />
              </TouchableOpacity>
              <Text accessibilityRole="header" style={[styles.headerTitle, { color: colors.text }]}>
                Move to
              </Text>
            </View>
            <FlatList
              data={destinations}
              renderItem={renderDestination}
              keyExtractor={(item) => item.folder.folderId}
              ListHeaderComponent={
                <>
                  <View style={[styles.source, { backgroundColor: colors.paper2 }]}>
                    <Text style={[styles.meta, { color: colors.textMuted }]}>{moving.name}</Text>
                    <View style={styles.path}>
                      <FolderIcon size={20} color={colors.text} strokeWidth={1.75} />
                      <Text style={[styles.rowText, { color: colors.text }]}>
                        {[spaceName, ...folderPath(moving.folderId, byId)].join(' › ')}
                      </Text>
                    </View>
                  </View>
                  <Text accessibilityRole="header" style={[styles.section, { color: colors.text }]}>
                    Folders
                  </Text>
                  <TouchableOpacity
                    style={[styles.row, destination === null && { backgroundColor: colors.selected }]}
                    accessibilityRole="button"
                    accessibilityLabel="Top level"
                    accessibilityState={{ selected: destination === null }}
                    onPress={() => setDestination(null)}
                  >
                    <FoldersIcon size={20} color={colors.textMuted} strokeWidth={1.75} />
                    <Text style={[styles.rowText, { color: colors.text }]}>Top level</Text>
                    {destination === null ? <Check size={20} color={colors.accent} strokeWidth={1.75} /> : null}
                  </TouchableOpacity>
                </>
              }
            />
            <View style={[styles.footer, { borderColor: colors.border }]}>
              <Text style={[styles.meta, { color: colors.textMuted }]}>
                {validDestination ? [spaceName, ...folderPath(destination, byId)].join(' › ') : 'Choose a folder'}
              </Text>
              <TouchableOpacity
                style={[styles.primary, { backgroundColor: validDestination ? colors.accent : colors.paper2 }]}
                accessibilityRole="button"
                accessibilityLabel="Move here"
                disabled={!validDestination}
                onPress={() => void commitMove()}
              >
                <Text style={[styles.buttonText, { color: validDestination ? colors.onAccent : colors.textMuted }]}>
                  Move here
                </Text>
              </TouchableOpacity>
            </View>
          </SafeAreaView>
        </Modal>
      ) : null}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.xs,
    borderBottomWidth: 1
  },
  headerTitle: { flex: 1, fontSize: type.title, fontWeight: weight.semibold },
  iconButton: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: space.xs,
    alignItems: 'center',
    justifyContent: 'center'
  },
  listContent: { flexGrow: 1 },
  accessMessage: { paddingHorizontal: space.lg, paddingVertical: space.md, fontSize: type.ui },
  newFolderButton: { flexDirection: 'row', gap: space.xs, paddingHorizontal: space.sm },
  treeRow: { flexDirection: 'row' },
  folderButton: { flex: 1, minWidth: 48 },
  row: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm
  },
  rowText: { flexShrink: 1, flexGrow: 1, fontSize: type.body },
  empty: { minHeight: 144, justifyContent: 'center', alignItems: 'center', padding: space.xl, gap: space.md },
  primary: {
    minHeight: 48,
    minWidth: 48,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: radii.control,
    paddingHorizontal: space.md,
    paddingVertical: space.sm
  },
  buttonText: { fontSize: type.ui, fontWeight: weight.semibold, textAlign: 'center' },
  undo: {
    position: 'absolute',
    left: space.md,
    right: space.md,
    bottom: space.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.md,
    borderWidth: 1,
    borderRadius: radii.card
  },
  undoText: { flex: 1, fontSize: type.ui },
  source: { margin: space.lg, padding: space.lg, gap: space.sm, borderRadius: radii.card },
  path: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  section: {
    marginHorizontal: space.lg,
    marginTop: space.lg,
    marginBottom: space.sm,
    fontSize: type.body,
    fontWeight: weight.semibold
  },
  meta: { fontSize: type.ui },
  footer: { borderTopWidth: 1, paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.sm }
})
