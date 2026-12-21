import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  Folder as FolderIcon,
  ListFilter,
  X
} from 'lucide-react-native'

import { call } from '../api'
import { canWrite } from '../canWrite'
import { spaceAccessMessage } from '@peernotes/shared/space-access'
import { noteUndoForSpace, requestNoteDelete } from '../confirm'
import { userMessage } from '../labels'
import { useNav, useBackHandler } from '../nav'
import { MoveNotePicker, NoteActionsSheet, type NoteActionChanges } from '../components/NoteActionsSheet'
import { NoteRow } from '../components/NoteRow'
import { SelectionBar, SelectionHeader, useNoteSelection } from '../components/SelectionBar'
import { folderTrail, indexFolderTree } from '../folderTree'
import { setNotePinned } from '../noteActions'
import { useLiveRefresh } from '../hooks/useLiveRefresh'
import { useTheme, type Theme } from '../theme'
import { ListLoadError } from '../components/ListLoadError'
import { listScroll } from '../listScroll'
import {
  forgetNoteList,
  getListSpaces,
  getNoteList,
  getWriterNames,
  refreshListSpaces,
  rememberNoteList,
  rememberWriterRoster
} from '../screenMemory'
import type { Folder, NoteSummary, Space } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type FolderNotesParams = {
  spaceId?: string
  spaceName?: string
  folderId?: string | null
  folderName?: string | null
}

// The core already includes createdAt in notes.list. Older summaries can fall back to updatedAt.
type FolderNote = NoteSummary & { createdAt?: number }

const SORT_OPTIONS = ['Last edited', 'Title A–Z', 'Created'] as const
const listPreferences: { sort: (typeof SORT_OPTIONS)[number]; compact: boolean } = {
  sort: 'Last edited',
  compact: false
}
const PATH_SEPARATOR = ' › '
const NO_NOTES: FolderNote[] = []
const NO_FOLDERS: Folder[] = []

export default function FolderNotes({
  bottomBar,
  undoBar
}: {
  bottomBar?: React.ReactNode
  undoBar?: React.ReactNode
}) {
  const { current } = useNav()
  const { spaceId = '', spaceName = '', folderId, folderName = null } = (current.params ?? {}) as FolderNotesParams
  const id = typeof folderId === 'string' && folderId !== '' ? folderId : null
  // The navigator can replace one FolderNotes element with another of the same type.
  return (
    <FolderNotesList
      key={JSON.stringify([spaceId, id])}
      spaceId={spaceId}
      spaceName={spaceName}
      folderId={id}
      folderName={folderName}
      undoBar={undoBar}
      bottomBar={bottomBar}
    />
  )
}

function FolderNotesList({
  spaceId,
  spaceName,
  folderId,
  folderName,
  undoBar,
  bottomBar
}: Required<FolderNotesParams> & {
  undoBar?: React.ReactNode
  bottomBar?: React.ReactNode
}) {
  const { push, pop, reset } = useNav()
  const theme = useTheme()
  const styles = useStyles(theme)
  const rows = getNoteList(spaceId, folderId)
  const notes: FolderNote[] = rows?.notes ?? NO_NOTES
  const folders = rows?.folders ?? NO_FOLDERS
  const writerNames = getWriterNames(spaceId)
  const [, setListRevision] = useState(0)
  const [space, setSpace] = useState(() => getListSpaces()?.find((item) => item.spaceId === spaceId) ?? null)
  const [loadError, setLoadError] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const listRef = useRef<FlatList<FolderNote>>(null)
  const scroll = useMemo(
    () => listScroll(spaceId, folderId, (options) => listRef.current?.scrollToOffset(options)),
    [spaceId, folderId]
  )
  const writable = canWrite(space)
  const [sort, setSort] = useState(() => listPreferences.sort)
  const [compact, setCompact] = useState(() => listPreferences.compact)
  const [sortOpen, setSortOpen] = useState(false)
  const refresh = useRef({ id: 0, active: false })

  const [actionNoteId, setActionNoteId] = useState<string | null>(null)
  const actionNote = writable ? notes.find((note) => note.noteId === actionNoteId) : undefined

  const fetchList = useCallback(async () => {
    const request = refresh.current
    if (!spaceId || !request.active) return
    const id = ++request.id
    const [noteList, folderList, spaceList] = await Promise.allSettled([
      call<FolderNote[]>('notes.list', folderId === null ? { spaceId } : { spaceId, folderId }),
      call<Folder[]>('folders.list', { spaceId }),
      refreshListSpaces(() => call<Space[]>('spaces.list', {})).then((spaces) => {
        if (request.active && id === request.id && !spaces.some((space) => space.spaceId === spaceId)) {
          setSpace(null)
          setListRevision((revision) => revision + 1)
          void reset('home')
        }
        return spaces
      })
    ])
    if (!request.active || id !== request.id) return
    setRefreshing(false)
    const currentSpace = spaceList.status === 'fulfilled' ? spaceList.value.find((s) => s.spaceId === spaceId) : null
    const folderMissing =
      folderId !== null &&
      folderList.status === 'fulfilled' &&
      !folderList.value.some((folder) => folder.folderId === folderId && !folder.deleted)
    if (currentSpace === undefined) return
    if (currentSpace && folderMissing) {
      forgetNoteList(spaceId, folderId)
      setSpace(null)
      void reset('home')
      return
    }
    if (currentSpace && noteList.status === 'fulfilled' && folderList.status === 'fulfilled') {
      rememberNoteList(spaceId, folderId, {
        notes: noteList.value.filter((note) => !note.deleted),
        folders: folderList.value.filter((folder) => !folder.deleted)
      })
      setListRevision((revision) => revision + 1)
      setLoadError(false)
    } else {
      setLoadError(true)
    }
    setSpace(currentSpace)
  }, [spaceId, folderId, reset])

  useEffect(() => {
    const request = refresh.current
    request.active = true
    void fetchList().then(async () => {
      if (!request.active || !spaceId) return
      try {
        const roster = await call<Parameters<typeof rememberWriterRoster>[1]>('members.list', { spaceId })
        if (!request.active) return
        rememberWriterRoster(spaceId, roster)
        setListRevision((revision) => revision + 1)
      } catch {
        // Attribution is optional when the roster is unavailable.
      }
    })
    return () => {
      request.active = false
      request.id++
    }
  }, [fetchList, spaceId])
  useLiveRefresh(fetchList, { spaceId, enabled: spaceId !== '' })

  const onRefresh = useCallback(() => {
    if (!spaceId) return
    setRefreshing(true)
    void fetchList()
  }, [spaceId, fetchList])

  const updateNotes = useCallback(
    (update: (notes: FolderNote[]) => FolderNote[]) => {
      const rows = getNoteList(spaceId, folderId)
      if (!rows) return
      rememberNoteList(spaceId, folderId, { ...rows, notes: update(rows.notes) })
      setListRevision((revision) => revision + 1)
    },
    [spaceId, folderId]
  )

  const togglePin = useCallback(
    async (note: NoteSummary) => {
      try {
        await setNotePinned(spaceId, note)
        updateNotes((notes) => notes.map((n) => (n.noteId === note.noteId ? { ...n, pinned: !note.pinned } : n)))
      } catch (e) {
        Alert.alert('Couldn\u2019t update the note', userMessage(e))
      }
    },
    [spaceId, updateNotes]
  )

  const offerUndo = noteUndoForSpace(spaceId)
  const selection = useNoteSelection({
    spaceId,
    writable,
    notes,
    refresh: fetchList,
    onDeleted: (deleted) => {
      offerUndo(deleted)
      if (!refresh.current.active) return
      const ids = new Set(deleted.map((note) => note.noteId))
      updateNotes((items) => items.filter((note) => !ids.has(note.noteId)))
    }
  })
  const { ids: selectedIds, toggle: toggleSelection, cancel: cancelSelection } = selection
  const selecting = selectedIds !== null

  useBackHandler(() => {
    if (!selecting) return false
    cancelSelection()
    return true
  })

  const afterDelete = useCallback(
    (note: NoteSummary) => {
      updateNotes((notes) => notes.filter((n) => n.noteId !== note.noteId))
      void fetchList()
    },
    [fetchList, updateNotes]
  )

  const deleteNote = useCallback(
    (note: NoteSummary) => requestNoteDelete({ spaceId, note, onDeleted: () => afterDelete(note) }),
    [spaceId, afterDelete]
  )

  const afterChange = useCallback(
    (note: NoteSummary, changes: NoteActionChanges) => {
      if (changes.pinned !== undefined) {
        updateNotes((notes) => notes.map((item) => (item.noteId === note.noteId ? { ...item, ...changes } : item)))
      }
      void fetchList()
    },
    [fetchList, updateNotes]
  )

  const visible = useMemo(
    () =>
      [...notes].sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1
        if (sort === 'Title A–Z') return (a.name || 'Untitled').localeCompare(b.name || 'Untitled')
        if (sort === 'Created') return (b.createdAt ?? b.updatedAt) - (a.createdAt ?? a.updatedAt)
        return b.updatedAt - a.updatedAt
      }),
    [notes, sort]
  )

  const { byId, children } = useMemo(() => indexFolderTree(folders), [folders])
  const getFolderPath = useMemo(() => {
    const paths = new Map<string, string[]>()
    return (id: string) => {
      const cached = paths.get(id)
      if (cached !== undefined) return cached
      const parts = folderTrail(byId, id).map((folder) => folder.name)
      if (parts.length === 0 && id === folderId && folderName) parts.push(folderName)
      paths.set(id, parts)
      return parts
    }
  }, [byId, folderId, folderName])
  const subfolders = children.get(folderId) ?? []
  const path = folderId === null ? [] : getFolderPath(folderId)
  const displayedSpace = space?.name || spaceName || 'Space'
  const breadcrumb = [displayedSpace, ...path.slice(0, -1)].join(PATH_SEPARATOR)
  const title = folderId === null ? 'All notes' : (path.at(-1) ?? 'Folder')
  const emptyText = folderId === null ? 'No notes in this space yet.' : 'No notes in this folder yet.'
  const noteCount = `${visible.length} ${visible.length === 1 ? 'note' : 'notes'}`
  const folderCount = `${subfolders.length} ${subfolders.length === 1 ? 'folder' : 'folders'}`
  const densityLabel = compact ? 'Compact' : 'Comfortable'

  const closeSort = () => setSortOpen(false)

  // Cache rendered rows lazily so changing order or opening the sort sheet keeps
  // existing NoteRows and their swipe callbacks stable.
  const renderItem = useMemo(() => {
    const rows = new WeakMap<NoteSummary, React.ReactElement>()
    return ({ item }: { item: FolderNote }) => {
      const cached = rows.get(item)
      if (cached !== undefined) return cached
      const row = (
        <NoteRow
          note={item}
          compact={compact}
          folderName={getFolderPath(item.folderId).join(PATH_SEPARATOR) || null}
          writerName={writerNames?.get(item.updatedBy)}
          interactive={writable}
          checked={selectedIds?.has(item.noteId)}
          theme={theme}
          onOpen={selecting ? toggleSelection : () => void push('editor', { spaceId, noteId: item.noteId })}
          onTogglePin={() => {
            if (writable) void togglePin(item)
          }}
          onDelete={() => {
            if (writable) deleteNote(item)
          }}
          onLongPress={() => {
            if (writable) setActionNoteId(item.noteId)
          }}
        />
      )
      rows.set(item, row)
      return row
    }
  }, [
    compact,
    getFolderPath,
    writerNames,
    writable,
    theme,
    push,
    spaceId,
    togglePin,
    deleteNote,
    selectedIds,
    selecting,
    toggleSelection
  ])

  const listHeader = (
    <View>
      <View style={styles.intro}>
        <Text accessibilityRole="header" style={styles.title}>
          {title}
        </Text>
        {rows ? (
          <Text style={styles.secondary}>{subfolders.length > 0 ? `${noteCount} · ${folderCount}` : noteCount}</Text>
        ) : null}
        {space && !writable ? (
          <Text style={styles.secondary} accessibilityLiveRegion="polite">
            {spaceAccessMessage(space.access)}
          </Text>
        ) : null}
      </View>
      {subfolders.map((folder) => (
        <TouchableOpacity
          key={folder.folderId}
          style={styles.folderRow}
          accessibilityRole="button"
          accessibilityLabel={`Open folder ${folder.name}`}
          onPress={() => {
            void push('folderNotes', {
              spaceId,
              spaceName: displayedSpace,
              folderId: folder.folderId,
              folderName: folder.name
            })
          }}
        >
          <FolderIcon size={20} strokeWidth={1.75} color={theme.colors.textMuted} />
          <Text style={styles.rowText} numberOfLines={1}>
            {folder.name}
          </Text>
          <ChevronRight size={20} strokeWidth={1.75} color={theme.colors.textMuted} />
        </TouchableOpacity>
      ))}
      <View style={styles.sortBar}>
        <TouchableOpacity
          style={styles.sortControl}
          accessibilityRole="button"
          accessibilityLabel={`Sort by ${sort}`}
          accessibilityState={{ expanded: sortOpen }}
          onPress={() => setSortOpen(true)}
        >
          <ArrowDownWideNarrow size={20} strokeWidth={1.75} color={theme.colors.textMuted} />
          <Text style={styles.controlText}>{sort}</Text>
          <ChevronDown size={20} strokeWidth={1.75} color={theme.colors.textMuted} />
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.sortControl, styles.densityControl]}
          accessibilityRole="togglebutton"
          accessibilityLabel={`List density: ${densityLabel}`}
          accessibilityState={{ checked: compact }}
          onPress={() => {
            listPreferences.compact = !compact
            setCompact(listPreferences.compact)
          }}
        >
          <ListFilter size={20} strokeWidth={1.75} color={theme.colors.textMuted} />
          <Text style={styles.controlText}>{densityLabel}</Text>
        </TouchableOpacity>
      </View>
    </View>
  )

  const keyExtractor = useCallback((item: NoteSummary) => item.noteId, [])

  const content = (
    <SafeAreaView edges={['top', 'left', 'right']} style={styles.container}>
      {selecting ? (
        <SelectionHeader selection={selection} />
      ) : (
        <View style={styles.header}>
          <TouchableOpacity
            style={styles.iconButton}
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={pop}
          >
            <ArrowLeft size={20} strokeWidth={1.75} color={theme.colors.text} />
          </TouchableOpacity>
          <Text style={styles.breadcrumb} numberOfLines={1} ellipsizeMode="middle">
            {breadcrumb}
          </Text>
          {writable ? (
            <TouchableOpacity
              style={styles.sortControl}
              accessibilityRole="button"
              accessibilityLabel="Select"
              onPress={selection.start}
            >
              <Text style={[styles.controlText, { color: theme.colors.accent }]}>Select</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      )}

      {loadError ? <ListLoadError onRetry={onRefresh} /> : null}
      <FlatList
        ref={listRef}
        contentOffset={scroll.contentOffset}
        onLayout={scroll.onLayout}
        onContentSizeChange={scroll.onContentSizeChange}
        onScroll={scroll.onScroll}
        onScrollBeginDrag={scroll.onScrollBeginDrag}
        scrollEventThrottle={scroll.scrollEventThrottle}
        data={visible}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        refreshing={refreshing}
        onRefresh={onRefresh}
        keyboardShouldPersistTaps="handled"
        importantForAccessibility={actionNote ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={!!actionNote}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          loadError ? undefined : rows ? (
            <Text style={styles.empty}>{emptyText}</Text>
          ) : spaceId ? (
            <ActivityIndicator style={styles.spinner} color={theme.colors.primary} />
          ) : undefined
        }
      />

      {sortOpen ? (
        <Modal transparent onRequestClose={closeSort}>
          <View style={styles.sortBackdrop}>
            <TouchableOpacity style={StyleSheet.absoluteFill} accessible={false} onPress={closeSort} />
            <SafeAreaView
              edges={['bottom', 'left', 'right']}
              style={[styles.sortSheet, theme.elevation.overlay]}
              accessibilityViewIsModal
            >
              <View style={styles.sheetHeader}>
                <Text accessibilityRole="header" style={styles.sheetTitle}>
                  Sort notes
                </Text>
                <TouchableOpacity
                  style={styles.iconButton}
                  accessibilityRole="button"
                  accessibilityLabel="Close sort options"
                  onPress={closeSort}
                >
                  <X size={20} strokeWidth={1.75} color={theme.colors.text} />
                </TouchableOpacity>
              </View>
              <ScrollView>
                {SORT_OPTIONS.map((option) => {
                  const checked = sort === option
                  const SelectionIcon = checked ? CircleCheck : Circle
                  return (
                    <TouchableOpacity
                      key={option}
                      style={styles.sheetRow}
                      accessibilityRole="radio"
                      accessibilityLabel={option}
                      accessibilityState={{ checked }}
                      onPress={() => {
                        listPreferences.sort = option
                        setSort(option)
                        closeSort()
                      }}
                    >
                      <SelectionIcon
                        size={20}
                        strokeWidth={1.75}
                        color={checked ? theme.colors.accent : theme.colors.textMuted}
                      />
                      <Text style={styles.rowText}>{option}</Text>
                    </TouchableOpacity>
                  )
                })}
              </ScrollView>
            </SafeAreaView>
          </View>
        </Modal>
      ) : null}
    </SafeAreaView>
  )
  return (
    <>
      {content}
      {undoBar}
      {selecting ? <SelectionBar selection={selection} /> : bottomBar}
      <NoteActionsSheet
        spaceId={spaceId}
        note={actionNote}
        writable={writable}
        onClose={() => setActionNoteId(null)}
        onChanged={afterChange}
        onDeleted={afterDelete}
      />
      {selection.movePicker && <MoveNotePicker {...selection.movePicker} />}
    </>
  )
}

function useStyles({ colors }: Theme) {
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1,
          backgroundColor: colors.paper
        },
        header: {
          minHeight: 56,
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          paddingLeft: spacing.xs,
          paddingRight: spacing.lg,
          borderBottomWidth: 1,
          borderBottomColor: colors.border
        },
        iconButton: {
          width: spacing.xxxl,
          height: spacing.xxxl,
          alignItems: 'center',
          justifyContent: 'center'
        },
        breadcrumb: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.body,
          fontWeight: textWeight.semibold,
          color: colors.text
        },
        intro: {
          gap: spacing.tight,
          paddingTop: spacing.xl,
          paddingHorizontal: spacing.lg,
          paddingBottom: spacing.md
        },
        title: {
          fontSize: textSize.display,
          lineHeight: 36,
          includeFontPadding: false,
          fontWeight: textWeight.semibold,
          color: colors.text
        },
        secondary: {
          fontSize: textSize.ui,
          lineHeight: 20,
          includeFontPadding: false,
          color: colors.textMuted
        },
        folderRow: {
          minHeight: 56,
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.sm
        },
        rowText: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.body,
          color: colors.text
        },
        sortBar: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: spacing.sm,
          borderTopWidth: 1,
          borderBottomWidth: 1,
          borderColor: colors.border
        },
        sortControl: {
          minHeight: spacing.xxxl,
          minWidth: spacing.xxxl,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: spacing.sm,
          paddingHorizontal: spacing.sm,
          paddingVertical: spacing.xs
        },
        densityControl: {
          marginLeft: 'auto'
        },
        controlText: {
          flexShrink: 1,
          fontSize: textSize.ui,
          color: colors.textMuted
        },
        listContent: {
          flexGrow: 1,
          paddingBottom: spacing.lg
        },
        empty: {
          padding: spacing.xl,
          fontSize: textSize.body,
          textAlign: 'center',
          color: colors.textMuted
        },
        spinner: { padding: spacing.xl },
        sortBackdrop: {
          flex: 1,
          justifyContent: 'flex-end',
          backgroundColor: colors.scrim
        },
        sortSheet: {
          maxHeight: '90%',
          backgroundColor: colors.paper2,
          borderTopLeftRadius: corner.dialog,
          borderTopRightRadius: corner.dialog,
          borderWidth: 1,
          borderColor: colors.borderStrong
        },
        sheetHeader: {
          flexDirection: 'row',
          alignItems: 'center',
          paddingLeft: spacing.lg,
          paddingRight: spacing.xs,
          paddingVertical: spacing.xs
        },
        sheetTitle: {
          flex: 1,
          fontSize: textSize.title,
          fontWeight: textWeight.semibold,
          color: colors.text
        },
        sheetRow: {
          minHeight: spacing.xxxl,
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.sm,
          borderTopWidth: 1,
          borderColor: colors.border
        }
      }),
    [colors]
  )
}
