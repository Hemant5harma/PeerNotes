import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { FolderInput, ListChecks, Pin, PinOff, Trash2, X } from 'lucide-react-native'

import { call } from '../api'
import { confirmDeleteNote, deleteNoteAndClearPlace } from '../confirm'
import { userMessage } from '../labels'
import { getSetting } from '../settings'
import { useTheme } from '../theme'
import { space, type, weight } from '../theme/tokens'
import type { NoteSummary } from '../types'

type SelectionOptions = {
  spaceId: string | null
  writable: boolean
  notes: NoteSummary[]
  refresh: () => Promise<void>
  onDeleted: (notes: NoteSummary[], spaceId: string) => void
}

export async function applyToNotes(
  notes: NoteSummary[],
  update: (note: NoteSummary) => Promise<unknown>,
  errorTitle: string
): Promise<NoteSummary[]> {
  const results = await Promise.allSettled(notes.map(update))
  const firstFailure = results.find((result) => result.status === 'rejected')
  if (firstFailure) Alert.alert(errorTitle, userMessage(firstFailure.reason))
  return notes.filter((_, index) => results[index].status === 'fulfilled')
}

export function useNoteSelection({ spaceId, writable, notes, refresh, onDeleted }: SelectionOptions) {
  const [selection, setSelection] = useState<{ spaceId: string; ids: Set<string> } | null>(null)
  const [busy, setBusy] = useState(false)
  const [moving, setMoving] = useState(false)
  const pending = useRef(false)
  const latest = useRef({ selection, spaceId, writable })
  latest.current = { selection, spaceId, writable }
  const ids = writable && selection?.spaceId === spaceId ? selection.ids : null
  const selected = ids === null ? [] : notes.filter((note) => ids.has(note.noteId))
  const cancel = useCallback(() => {
    setMoving(false)
    setSelection(null)
  }, [])
  useEffect(() => {
    if (ids === null && selection !== null) cancel()
  }, [ids, selection, cancel])

  const toggle = useCallback((note: NoteSummary) => {
    setSelection((previous) => {
      if (previous === null) return null
      const ids = new Set(previous.ids)
      if (ids.has(note.noteId)) ids.delete(note.noteId)
      else ids.add(note.noteId)
      return { ...previous, ids }
    })
  }, [])

  const run = async (action: (id: string) => Promise<void>) => {
    const current = latest.current
    if (
      spaceId === null ||
      selected.length === 0 ||
      pending.current ||
      !current.writable ||
      current.spaceId !== spaceId ||
      current.selection !== selection
    )
      return
    pending.current = true
    setBusy(true)
    try {
      await action(spaceId)
      await refresh()
    } finally {
      pending.current = false
      setBusy(false)
      cancel()
    }
  }

  const unpin = selected.length > 0 && selected.every((note) => note.pinned)
  const pin = () =>
    void run(async (id) => {
      await applyToNotes(
        selected.filter((note) => note.pinned !== !unpin),
        ({ noteId }) => call('notes.pin', { spaceId: id, noteId, pinned: !unpin }),
        'Couldn’t update the selected notes'
      )
    })
  const move = (folderId: string) => {
    setMoving(false)
    void run(async (id) => {
      await applyToNotes(
        selected.filter((note) => note.folderId !== folderId),
        ({ noteId }) => call('notes.move', { spaceId: id, noteId, folderId }),
        'Couldn’t move the selected notes'
      )
    })
  }
  const remove = () => {
    if (busy || selected.length === 0) return
    const deleteSelected = () =>
      void run(async (id) => {
        const deleted = await applyToNotes(
          selected,
          ({ noteId }) => deleteNoteAndClearPlace(id, noteId),
          'Couldn’t delete the selected notes'
        )
        if (deleted.length > 0) onDeleted(deleted, id)
      })
    if (selected.length === 1) confirmDeleteNote(selected[0].name || 'Untitled', deleteSelected)
    else if (getSetting<boolean>('notes.confirmDelete') === false) deleteSelected()
    else
      Alert.alert('Delete notes', `Delete ${selected.length} notes?`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: deleteSelected }
      ])
  }

  return {
    ids,
    count: selected.length,
    unpin,
    busy,
    canSelectAll: selected.length < notes.length,
    start: () => {
      if (spaceId !== null && writable && !pending.current) setSelection({ spaceId, ids: new Set() })
    },
    cancel,
    toggle,
    selectAll: () => {
      if (spaceId !== null) setSelection({ spaceId, ids: new Set(notes.map((note) => note.noteId)) })
    },
    pin,
    movePicker:
      moving && ids !== null && spaceId !== null && selected.length > 0
        ? {
            spaceId,
            currentFolder: selected.every((note) => note.folderId === selected[0].folderId)
              ? selected[0].folderId
              : undefined,
            multiple: selected.length > 1,
            onClose: () => setMoving(false),
            onMove: move
          }
        : null,
    startMove: () => setMoving(true),
    remove
  }
}

type Selection = ReturnType<typeof useNoteSelection>

export function SelectionHeader({ selection }: { selection: Selection }) {
  const { colors } = useTheme()
  return (
    <View style={[styles.row, { borderBottomColor: colors.border, borderBottomWidth: 1 }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel selection"
        onPress={selection.cancel}
        style={styles.control}
      >
        <X size={20} strokeWidth={1.75} color={colors.text} />
      </Pressable>
      <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={[styles.title, { color: colors.text }]}>
        {selection.count} selected
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Select all"
        accessibilityState={{ disabled: !selection.canSelectAll }}
        disabled={!selection.canSelectAll}
        onPress={selection.selectAll}
        style={styles.control}
      >
        <ListChecks size={20} strokeWidth={1.75} color={selection.canSelectAll ? colors.text : colors.textHint} />
      </Pressable>
    </View>
  )
}

export function SelectionBar({ selection }: { selection: Selection }) {
  const { colors } = useTheme()
  const disabled = selection.count === 0 || selection.busy
  const actions = [
    { label: selection.unpin ? 'Unpin' : 'Pin', Icon: selection.unpin ? PinOff : Pin, onPress: selection.pin },
    { label: 'Move', Icon: FolderInput, onPress: selection.startMove },
    { label: 'Delete', Icon: Trash2, onPress: selection.remove }
  ]
  return (
    <SafeAreaView edges={['bottom', 'left', 'right']} style={{ backgroundColor: colors.paper }}>
      <View style={[styles.row, { borderTopWidth: 1, borderTopColor: colors.border }]}>
        {actions.map(({ label, Icon, onPress }) => {
          const color = disabled ? colors.textHint : label === 'Delete' ? colors.danger : colors.textMuted
          return (
            <Pressable
              key={label}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ disabled }}
              disabled={disabled}
              onPress={onPress}
              style={styles.action}
            >
              <Icon size={20} strokeWidth={1.75} color={color} />
              <Text style={[styles.label, { color }]}>{label}</Text>
            </Pressable>
          )
        })}
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  row: { minHeight: 56, paddingHorizontal: space.xs, flexDirection: 'row', alignItems: 'center' },
  control: { minWidth: space.xxxl, minHeight: space.xxxl, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, paddingHorizontal: space.xs, fontSize: type.title, fontWeight: weight.semibold },
  action: {
    flex: 1,
    minWidth: space.xxxl,
    minHeight: space.xxxl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm
  },
  label: { flexShrink: 1, fontSize: type.ui }
})
