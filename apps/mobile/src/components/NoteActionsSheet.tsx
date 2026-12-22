import React, { useEffect, useState, type ReactNode } from 'react'
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  Bookmark,
  BookmarkMinus,
  Check,
  Copy,
  FileDown,
  FileText,
  FolderInput,
  History,
  Keyboard,
  PanelRight,
  Pin,
  PinOff,
  Plus,
  Share2,
  Sparkles,
  SquarePen,
  Trash2,
  UsersRound,
  X,
  type LucideIcon
} from 'lucide-react-native'

import { call } from '../api'
import { requestNoteDelete } from '../confirm'
import { folderTrail, indexFolderTree } from '../folderTree'
import { userMessage } from '../labels'
import { useBackHandler, useNav } from '../nav'
import { exportNoteFile, setNotePinned, shareNoteMessage } from '../noteActions'
import type { NoteExportFormat } from './NoteExporter'
import { useTheme } from '../theme'
import { radii, space, type, weight } from '../theme/tokens'
import type { Folder, Note, NoteSummary, Space } from '../types'
import { NoteSheet } from './NoteSheet'

export type NoteActionChanges = Partial<Pick<NoteSummary, 'pinned' | 'folderId' | 'name'>>

export interface NoteActionsSheetProps {
  spaceId: string
  note: NoteSummary | null | undefined
  writable: boolean
  onClose: () => void
  onDeleted: (note: NoteSummary) => void
  onChanged?: (note: NoteSummary, changes: NoteActionChanges) => void
  onDetails?: () => void
  onRename?: () => void
  onInsert?: () => void
  onAiWriting?: () => void
  onKeyboardShortcuts?: () => void
  kept?: boolean
  onToggleKeep?: () => void
  beforeRead?: () => Promise<boolean>
  beforeDelete?: () => Promise<boolean>
  onDeleteFailed?: () => void
}

export function NoteActionsSheet({ note, ...props }: NoteActionsSheetProps) {
  const [details, setDetails] = useState<{ spaceId: string; noteId: string } | null>(null)
  return (
    <>
      {note && (
        <OpenNoteActions
          key={`${props.spaceId}:${note.noteId}`}
          note={note}
          {...props}
          onDetails={props.onDetails ?? (() => setDetails({ spaceId: props.spaceId, noteId: note.noteId }))}
        />
      )}
      {details?.spaceId === props.spaceId && <NoteSheet open {...details} onClose={() => setDetails(null)} />}
    </>
  )
}

function OpenNoteActions({
  spaceId,
  note,
  writable,
  onClose,
  onChanged,
  onDeleted,
  onDetails,
  onRename,
  onInsert,
  onAiWriting,
  onKeyboardShortcuts,
  kept,
  onToggleKeep,
  beforeRead,
  beforeDelete,
  onDeleteFailed
}: Omit<NoteActionsSheetProps, 'note'> & { note: NoteSummary }) {
  const { push } = useNav()
  const [moving, setMoving] = useState(false)
  const [exportAction, setExportAction] = useState<'share' | 'save' | null>(null)
  const { noteId } = note
  const run = (action: () => void) => () => {
    onClose()
    action()
  }
  const perform = (error: string, action: () => Promise<void>) =>
    run(() => {
      void action().catch((e) => Alert.alert(error, userMessage(e)))
    })
  if (exportAction) {
    const sharing = exportAction === 'share'
    const select = (format: NoteExportFormat | 'message') =>
      perform(sharing ? 'Couldn’t share note' : 'Couldn’t save note', async () => {
        if (beforeRead && !(await beforeRead())) return
        if (format === 'message') await shareNoteMessage(spaceId, noteId)
        else await exportNoteFile(spaceId, noteId, format, exportAction)
      })
    return (
      <ActionPanel
        title={sharing ? 'Share as' : 'Save as'}
        closeLabel="Close format picker"
        onClose={onClose}
        onBack={() => setExportAction(null)}
      >
        <ActionRow label="PDF" icon={FileText} onPress={select('pdf')} />
        <ActionRow label="Markdown" icon={FileText} onPress={select('md')} />
        <ActionRow label="Plain text" icon={FileText} onPress={select('txt')} />
        {sharing && <ActionRow label="Message text" icon={FileText} onPress={select('message')} />}
      </ActionPanel>
    )
  }

  if (moving && writable) {
    return (
      <MoveNotePicker
        spaceId={spaceId}
        currentFolder={note.folderId}
        onClose={onClose}
        onMove={(folderId) =>
          perform('Couldn’t move the note', async () => {
            await call('notes.move', { spaceId, noteId, folderId })
            onChanged?.(note, { folderId })
          })()
        }
      />
    )
  }

  return (
    <ActionPanel title={note.name || 'Untitled'} onClose={onClose} closeLabel="Close note actions">
      <View style={styles.tiles}>
        {writable && (
          <>
            <ActionRow tile label="Move" icon={FolderInput} onPress={() => setMoving(true)} />
            <ActionRow
              tile
              label={note.pinned ? 'Unpin' : 'Pin'}
              icon={note.pinned ? PinOff : Pin}
              onPress={perform('Couldn’t update the note', async () => {
                await setNotePinned(spaceId, note)
                onChanged?.(note, { pinned: !note.pinned })
              })}
            />
          </>
        )}
        <ActionRow tile label="Share" icon={Share2} onPress={() => setExportAction('share')} />
      </View>
      {onToggleKeep && (
        <ActionRow
          label={kept ? 'Forget kept place' : 'Keep my place'}
          icon={kept ? BookmarkMinus : Bookmark}
          onPress={run(onToggleKeep)}
        />
      )}
      <ActionRow
        label="Version history"
        icon={History}
        onPress={run(() => void push('history', { spaceId, noteId }))}
      />
      {onInsert && <ActionRow label="Insert" icon={Plus} onPress={run(onInsert)} />}
      {onAiWriting && <ActionRow label="AI writing" icon={Sparkles} onPress={run(onAiWriting)} />}
      {onKeyboardShortcuts && (
        <ActionRow label="Keyboard shortcuts" icon={Keyboard} onPress={run(onKeyboardShortcuts)} />
      )}
      {onDetails && <ActionRow label="Details" icon={PanelRight} onPress={run(onDetails)} />}
      {writable && (
        <>
          {onRename && <ActionRow label="Rename" icon={SquarePen} onPress={run(onRename)} />}
          <ActionRow
            label="Duplicate"
            icon={Copy}
            onPress={perform('Couldn’t duplicate note', async () => {
              if (beforeRead && !(await beforeRead())) return
              const latest = await call<Note>('notes.get', { spaceId, noteId })
              await call('notes.createText', {
                spaceId,
                folderId: latest.folderId,
                name: `${latest.name} copy`,
                text: latest.body
              })
              onChanged?.(note, {})
              Alert.alert('Duplicated', 'A copy was created in the same folder.')
            })}
          />
        </>
      )}
      <ActionRow label="Save to device" icon={FileDown} onPress={() => setExportAction('save')} />
      {writable && (
        <ActionRow
          label="Delete"
          icon={Trash2}
          danger
          onPress={run(() =>
            requestNoteDelete({ spaceId, note, beforeDelete, onDeleted: () => onDeleted(note), onDeleteFailed })
          )}
        />
      )}
    </ActionPanel>
  )
}

export type NoteDestination = { spaceId: string; folderId: string; label: string }

export function DraftDestinationPicker({
  spaces,
  error,
  onClose,
  onPick
}: {
  spaces: Space[] | null
  error: string | null
  onClose: () => void
  onPick: (destination: NoteDestination) => void
}) {
  const { colors } = useTheme()
  const [targetId, setTargetId] = useState<string | null>(null)

  const target = spaces?.find((space) => space.spaceId === targetId)
  if (target && !error) {
    return (
      <MoveNotePicker
        key={target.spaceId}
        spaceId={target.spaceId}
        destination
        onClose={onClose}
        onBack={() => setTargetId(null)}
        onMove={(folderId, path) => onPick({ spaceId: target.spaceId, folderId, label: `${target.name} › ${path}` })}
      />
    )
  }
  return (
    <ActionPanel title="Choose a space" closeLabel="Close destination picker" onClose={onClose}>
      {error ? (
        <Text accessibilityRole="alert" style={[styles.message, { color: colors.danger }]}>
          {error}
        </Text>
      ) : spaces === null ? (
        <ActivityIndicator accessibilityLabel="Loading spaces" style={styles.message} color={colors.accent} />
      ) : (
        spaces.map((space) => (
          <ActionRow
            key={space.spaceId}
            icon={UsersRound}
            label={space.name}
            onPress={() => setTargetId(space.spaceId)}
          />
        ))
      )}
      <ActionRow label="Cancel" icon={X} onPress={onClose} />
    </ActionPanel>
  )
}

export function MoveNotePicker({
  spaceId,
  currentFolder,
  destination,
  multiple,
  onClose,
  onBack,
  onMove
}: {
  spaceId: string
  currentFolder?: string
  destination?: boolean
  multiple?: boolean
  onClose: () => void
  onBack?: () => void
  onMove: (id: string, path: string) => void
}) {
  const { colors } = useTheme()
  const [folders, setFolders] = useState<Folder[] | null>(null)
  const [target, setTarget] = useState<{ id: string; path: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    void call<Folder[]>('folders.list', { spaceId }).then(
      (items) => {
        if (active) setFolders(items.filter((folder) => !folder.deleted))
      },
      (e) => {
        if (active) setError(userMessage(e))
      }
    )
    return () => {
      active = false
    }
  }, [spaceId])
  const { byId } = indexFolderTree(folders ?? [])
  const choices = folders?.filter((folder) => folder.folderId !== currentFolder)
  return (
    <ActionPanel
      title={destination ? 'Choose a folder' : multiple ? 'Move notes' : 'Move note'}
      onClose={onClose}
      onBack={onBack}
      closeLabel="Close folder picker"
      footer={
        destination && (
          <ActionRow
            label="Use this folder"
            icon={Check}
            disabled={target === null}
            onPress={() => {
              if (target) onMove(target.id, target.path)
            }}
          />
        )
      }
    >
      {onBack && <ActionRow label="Choose another space" icon={UsersRound} onPress={onBack} />}
      {error !== null ? (
        <Text accessibilityRole="alert" style={[styles.message, { color: colors.danger }]}>
          {error}
        </Text>
      ) : choices === undefined ? (
        <ActivityIndicator accessibilityLabel="Loading folders" style={styles.message} color={colors.accent} />
      ) : choices.length === 0 ? (
        <Text style={[styles.message, { color: colors.textMuted }]}>
          {destination ? 'No folders.' : 'No other folders.'}
        </Text>
      ) : (
        choices.map((folder) => {
          const path =
            folderTrail(byId, folder.folderId)
              .map(({ name }) => name)
              .join(' › ') || folder.name
          return (
            <ActionRow
              key={folder.folderId}
              icon={FolderInput}
              label={path}
              accessibilityLabel={`${destination ? 'Select' : 'Move to'} ${path}`}
              selected={destination ? target?.id === folder.folderId : undefined}
              onPress={() => {
                if (destination) setTarget({ id: folder.folderId, path })
                else onMove(folder.folderId, path)
              }}
            />
          )
        })
      )}
      <ActionRow label="Cancel" icon={X} onPress={onClose} />
    </ActionPanel>
  )
}

export function ActionPanel({
  title,
  closeLabel,
  onClose,
  onBack = onClose,
  children,
  footer
}: {
  title: string
  closeLabel: string
  onClose: () => void
  onBack?: () => void
  children: ReactNode
  footer?: ReactNode
}) {
  const { colors, elevation } = useTheme()
  const insets = useSafeAreaInsets()
  useBackHandler(() => {
    onBack()
    return true
  }, 'overlay')
  return (
    <View style={styles.overlay} accessibilityViewIsModal onAccessibilityEscape={onClose}>
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
        accessibilityRole="button"
        accessibilityLabel={closeLabel}
        onPress={onClose}
      />
      <View
        style={[
          styles.panel,
          elevation.overlay,
          {
            backgroundColor: colors.paper,
            borderColor: colors.borderStrong,
            paddingBottom: insets.bottom
          }
        ]}
      >
        <View style={[styles.handle, { backgroundColor: colors.borderStrong }]} />
        <View style={[styles.header, { borderColor: colors.border }]}>
          <Text accessibilityRole="header" numberOfLines={2} style={[styles.title, { color: colors.text }]}>
            {title}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.close}>
            <X size={20} strokeWidth={1.75} color={colors.text} />
          </Pressable>
        </View>
        <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
        {footer}
      </View>
    </View>
  )
}

export function ActionRow({
  label,
  accessibilityLabel = label,
  icon: Icon,
  onPress,
  tile,
  danger,
  disabled,
  selected
}: {
  label: string
  accessibilityLabel?: string
  icon: LucideIcon
  onPress: () => void
  tile?: boolean
  danger?: boolean
  disabled?: boolean
  selected?: boolean
}) {
  const { colors } = useTheme()
  const color = disabled ? colors.textHint : danger ? colors.danger : colors.text
  return (
    <Pressable
      style={({ pressed }) => [
        styles.row,
        tile && [styles.tile, { backgroundColor: colors.paper2 }],
        danger && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
        (pressed || selected) && { backgroundColor: colors.selected }
      ]}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
    >
      <Icon size={tile ? 24 : 20} strokeWidth={1.75} color={disabled || danger ? color : colors.textMuted} />
      <Text style={[tile ? styles.tileLabel : styles.rowLabel, { color }]}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFill, justifyContent: 'flex-end', zIndex: 40, elevation: 40 },
  panel: {
    maxHeight: '90%',
    overflow: 'hidden',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: radii.dialog,
    borderTopRightRadius: radii.dialog
  },
  handle: {
    alignSelf: 'center',
    width: space.xxl,
    height: space.xs,
    borderRadius: radii.pill,
    marginTop: space.sm
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingLeft: space.lg,
    borderBottomWidth: StyleSheet.hairlineWidth
  },
  title: { flex: 1, fontSize: type.title, fontWeight: weight.semibold },
  close: { width: space.xxxl, minHeight: space.xxxl, alignItems: 'center', justifyContent: 'center' },
  scroll: { flexGrow: 0 },
  tiles: { flexDirection: 'row', padding: space.md, gap: space.sm },
  tile: {
    flex: 1,
    flexDirection: 'column',
    minHeight: 64,
    justifyContent: 'center',
    borderRadius: radii.control,
    paddingHorizontal: space.xs,
    gap: space.xs
  },
  tileLabel: { fontSize: type.ui, textAlign: 'center' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: space.xxxl,
    paddingHorizontal: space.lg,
    paddingVertical: space.xs,
    gap: space.md
  },
  rowLabel: { fontSize: type.body, flexShrink: 1 },
  message: { fontSize: type.ui, padding: space.lg }
})
