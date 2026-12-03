import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View
} from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'

import { call } from '../api'
import { useNav } from '../nav'
import { formatRelativeTime } from '../format'
import { userMessage } from '../labels'
import { useTheme } from '../theme'
import type { NoteVersion, Space } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type HistoryParams = {
  spaceId?: string
  noteId?: string
}

function kindLabel(v: NoteVersion): string {
  if (v.kind === 'named') return v.label !== null && v.label !== '' ? v.label : 'Saved version'
  if (v.kind === 'restore') return 'Restore'
  if (v.kind === 'ai') return v.label !== null && v.label !== '' ? v.label : 'AI'
  return 'Auto'
}

export default function History() {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles()
  const insets = useSafeAreaInsets()

  // Params are captured once at mount.
  const [params] = useState(() => (nav.current.params ?? {}) as HistoryParams)
  const spaceId = params.spaceId ?? ''
  const noteId = params.noteId ?? ''

  const [versions, setVersions] = useState<NoteVersion[]>([])
  const [loading, setLoading] = useState(true)
  const [writable, setWritable] = useState(false)
  const [naming, setNaming] = useState(false)
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const list = await call<NoteVersion[]>('notes.history', { spaceId, noteId })
      setVersions([...list].sort((a, b) => b.createdAt - a.createdAt))
    } catch (e) {
      Alert.alert('Couldn’t load history', userMessage(e))
    } finally {
      setLoading(false)
    }
  }, [spaceId, noteId])

  useEffect(() => {
    void load()
  }, [load])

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

  const saveVersion = useCallback(async () => {
    setBusy(true)
    try {
      await call('notes.saveVersion', { spaceId, noteId, label: label.trim() })
      setNaming(false)
      setLabel('')
      await load()
    } catch (e) {
      Alert.alert('Couldn’t save version', userMessage(e))
    } finally {
      setBusy(false)
    }
  }, [spaceId, noteId, label, load])

  const renderItem = useCallback(
    ({ item }: { item: NoteVersion }) => (
      <TouchableOpacity
        style={[styles.item, { borderColor: theme.colors.border }]}
        onPress={() => {
          nav.push('revision', { spaceId, noteId, versionId: item.versionId })
        }}
        activeOpacity={0.7}
        accessibilityRole="button"
      >
        <Text style={[styles.itemTitle, { color: theme.colors.text }]} numberOfLines={1}>
          {kindLabel(item)}
        </Text>
        <Text style={[styles.meta, { color: theme.colors.textMuted }]}>
          {formatRelativeTime(item.createdAt)}
          {item.deviceName !== '' ? ` · ${item.deviceName}` : ''}
        </Text>
      </TouchableOpacity>
    ),
    [nav, spaceId, noteId, styles, theme]
  )

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        <TouchableOpacity
          onPress={() => {
            nav.pop()
          }}
          hitSlop={{ top: 10, bottom: 10, left: 4, right: 12 }}
        >
          <Text style={[styles.back, { color: theme.colors.primary }]}>‹ Back</Text>
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
          History
        </Text>
        {writable ? (
          <TouchableOpacity
            onPress={() => {
              setLabel('')
              setNaming(true)
            }}
            accessibilityRole="button"
          >
            <Text style={[styles.back, { color: theme.colors.primary }]}>Save version</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {loading && versions.length === 0 ? (
        <View style={styles.loading}>
          <ActivityIndicator size="small" color={theme.colors.primary} />
        </View>
      ) : (
        <FlatList
          data={versions}
          renderItem={renderItem}
          keyExtractor={(v) => v.versionId}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <Text style={[styles.emptyState, { color: theme.colors.textMuted }]}>
              No earlier versions yet. PeerNotes saves one automatically when you pause for 10 minutes.
            </Text>
          }
        />
      )}

      <Modal
        visible={naming}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setNaming(false)
        }}
      >
        <KeyboardAvoidingView
          style={[
            styles.backdrop,
            {
              backgroundColor: theme.colors.scrim,
              paddingTop: insets.top,
              paddingBottom: insets.bottom
            }
          ]}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={[styles.dialog, { backgroundColor: theme.colors.bgElevated, borderColor: theme.colors.border }]}>
            <Text style={[styles.itemTitle, { color: theme.colors.text }]}>Save version</Text>
            <TextInput
              style={[
                styles.input,
                { color: theme.colors.text, borderColor: theme.colors.border, backgroundColor: theme.colors.inputBg }
              ]}
              value={label}
              onChangeText={setLabel}
              placeholder="Name (optional)"
              placeholderTextColor={theme.colors.textMuted}
              maxLength={80}
              autoFocus
            />
            <View style={styles.dialogButtons}>
              <TouchableOpacity
                onPress={() => {
                  setNaming(false)
                }}
                disabled={busy}
              >
                <Text style={[styles.back, { color: theme.colors.textMuted }]}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => {
                  void saveVersion()
                }}
                disabled={busy}
              >
                <Text style={[styles.back, { color: theme.colors.primary }]}>Save</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  )
}

function useStyles() {
  return useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1 },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingHorizontal: 16,
          paddingVertical: spacing.md,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        back: { fontSize: textSize.body, fontWeight: textWeight.semibold },
        headerTitle: { flex: 1, minWidth: 0, fontSize: textSize.body, fontWeight: textWeight.semibold },
        loading: { padding: 24, alignItems: 'center' },
        listContent: { padding: 16, gap: 8 },
        item: { borderWidth: 1, borderRadius: corner.card, padding: 12, gap: 4, minHeight: 48 },
        itemTitle: { fontSize: textSize.body, fontWeight: textWeight.semibold },
        meta: { fontSize: textSize.ui },
        emptyState: { paddingVertical: 32, textAlign: 'center', fontSize: textSize.ui },
        backdrop: { flex: 1, justifyContent: 'center', padding: 24 },
        dialog: { borderWidth: 1, borderRadius: corner.card, padding: 16, gap: 12 },
        input: {
          borderWidth: 1,
          borderRadius: corner.card,
          paddingHorizontal: 12,
          paddingVertical: spacing.md,
          fontSize: textSize.body
        },
        dialogButtons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 24 }
      }),
    []
  )
}
