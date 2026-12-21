import React, { useCallback, useEffect, useRef, useState } from 'react'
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
import { ArrowLeft } from 'lucide-react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'

import { call } from '../api'
import { canWrite } from '../canWrite'
import { useLiveRefresh } from '../hooks/useLiveRefresh'
import { spaceAccessMessage } from '@peernotes/shared/space-access'
import { formatTime } from '../format'
import { userMessage } from '../labels'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import { radii, space, type, weight } from '../theme/tokens'
import type { NoteVersion, Space } from '../types'

type HistoryParams = { spaceId?: string; noteId?: string }

export function versionLabel(version: NoteVersion): string {
  if (version.kind === 'named') return version.label || 'Saved version'
  if (version.kind === 'restore') return 'Restored'
  if (version.kind === 'ai') return version.label || 'AI edit'
  return 'Saved'
}

function DeviceDot({ version }: { version: NoteVersion }) {
  const { colors } = useTheme()
  const palette = Object.values(colors.devices)
  const hash = Array.from(version.deviceId).reduce((value, letter) => (value * 31 + letter.charCodeAt(0)) >>> 0, 0)
  return <View style={[styles.dot, { backgroundColor: palette[hash % palette.length] ?? colors.accent }]} />
}

export function VersionDevice({ version }: { version: NoteVersion }) {
  const { colors } = useTheme()
  return (
    <View style={styles.device}>
      <DeviceDot version={version} />
      <Text style={[styles.meta, { color: colors.textMuted }]}>{version.deviceName || 'Unknown device'}</Text>
    </View>
  )
}

function VersionRowContent({ version, open }: { version: NoteVersion; open: (versionId: string) => void }) {
  const { colors } = useTheme()
  const label = versionLabel(version)
  const time = formatTime(version.createdAt)
  const device = version.deviceName || 'Unknown device'
  return (
    <TouchableOpacity
      style={[styles.item, { borderColor: colors.border }]}
      onPress={() => open(version.versionId)}
      accessibilityRole="button"
      accessibilityLabel={[label, device, time].join(', ')}
    >
      <DeviceDot version={version} />
      <View style={styles.itemCopy}>
        <Text style={[styles.itemTitle, { color: colors.text }]} numberOfLines={2}>
          {label}
        </Text>
        <Text style={[styles.meta, { color: colors.textMuted }]} numberOfLines={1}>
          {device}
        </Text>
      </View>
      <Text style={[styles.time, { color: colors.textMuted }]}>{time}</Text>
    </TouchableOpacity>
  )
}

const VersionRow = React.memo?.(VersionRowContent) ?? VersionRowContent

export default function History() {
  const nav = useNav()
  const { colors } = useTheme()
  const insets = useSafeAreaInsets()
  const [params] = useState(() => (nav.current.params ?? {}) as HistoryParams)
  const { spaceId = '', noteId = '' } = params
  const [versions, setVersions] = useState<NoteVersion[]>([])
  const [loading, setLoading] = useState(true)
  const [currentSpace, setCurrentSpace] = useState<Space | null>(null)
  const [accessRefresh, setAccessRefresh] = useState(0)
  const writable = canWrite(currentSpace)
  const [naming, setNaming] = useState(false)
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)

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
        const item = list.find((entry) => entry.spaceId === spaceId)
        if (cancelled) return
        setCurrentSpace(item ?? null)
        if (!canWrite(item)) setNaming(false)
      } catch {
        if (!cancelled) setCurrentSpace(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [spaceId, accessRefresh])
  useLiveRefresh(() => setAccessRefresh((n) => n + 1), { spaceId })

  async function saveVersion() {
    if (!writable || saving.current) return
    saving.current = true
    setBusy(true)
    try {
      await call('notes.saveVersion', { spaceId, noteId, label: label.trim() })
      setNaming(false)
      setLabel('')
      await load()
    } catch (e) {
      Alert.alert('Couldn’t save version', userMessage(e))
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  const open = useCallback(
    (versionId: string) => {
      nav.push('revision', { spaceId, noteId, versionId })
    },
    [nav, noteId, spaceId]
  )
  const renderItem = useCallback(({ item }: { item: NoteVersion }) => <VersionRow version={item} open={open} />, [open])

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: colors.paper }]}>
      <View style={[styles.header, { borderColor: colors.border }]}>
        <TouchableOpacity
          style={styles.iconButton}
          onPress={nav.pop}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <ArrowLeft size={20} color={colors.text} strokeWidth={1.75} />
        </TouchableOpacity>
        <Text accessibilityRole="header" style={[styles.headerTitle, { color: colors.text }]}>
          History
        </Text>
        {writable ? (
          <TouchableOpacity
            style={styles.textButton}
            onPress={() => {
              setLabel('')
              setNaming(true)
            }}
            accessibilityRole="button"
            accessibilityLabel="Save version"
          >
            <Text style={[styles.action, { color: colors.accent }]}>Save version</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {currentSpace && !writable ? (
        <Text style={[styles.state, styles.meta, { color: colors.textMuted }]} accessibilityLiveRegion="polite">
          {spaceAccessMessage(currentSpace.access)}
        </Text>
      ) : null}
      {loading && versions.length === 0 ? (
        <ActivityIndicator accessibilityLabel="Loading history" style={styles.state} color={colors.accent} />
      ) : (
        <FlatList
          data={versions}
          renderItem={renderItem}
          keyExtractor={(version) => version.versionId}
          ListEmptyComponent={
            <Text style={[styles.state, styles.meta, { color: colors.textMuted }]}>
              No versions yet. PeerNotes saves one automatically when you pause for 10 minutes.
            </Text>
          }
        />
      )}

      <Modal visible={naming} transparent animationType="fade" onRequestClose={() => setNaming(false)}>
        <KeyboardAvoidingView
          style={[
            styles.backdrop,
            { backgroundColor: colors.scrim, paddingTop: insets.top, paddingBottom: insets.bottom }
          ]}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={[styles.dialog, { backgroundColor: colors.paper, borderColor: colors.border }]}>
            <Text accessibilityRole="header" style={[styles.headerTitle, { color: colors.text }]}>
              Save version
            </Text>
            <TextInput
              style={[
                styles.input,
                { color: colors.text, borderColor: colors.borderStrong, backgroundColor: colors.paper2 }
              ]}
              accessibilityLabel="Name (optional)"
              value={label}
              onChangeText={setLabel}
              placeholder="Name (optional)"
              placeholderTextColor={colors.textMuted}
              maxLength={80}
              autoFocus
            />
            <View style={styles.dialogButtons}>
              <TouchableOpacity
                style={styles.textButton}
                accessibilityRole="button"
                accessibilityLabel="Cancel"
                onPress={() => setNaming(false)}
                disabled={busy}
              >
                <Text style={[styles.action, { color: colors.textMuted }]}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.textButton, { backgroundColor: colors.accent }]}
                accessibilityRole="button"
                accessibilityLabel="Save"
                onPress={() => void saveVersion()}
                disabled={busy}
              >
                <Text style={[styles.action, { color: colors.onAccent }]}>Save</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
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
  iconButton: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { flexShrink: 1, fontSize: type.title, fontWeight: weight.semibold },
  textButton: {
    minHeight: 48,
    minWidth: 48,
    marginLeft: 'auto',
    paddingHorizontal: space.md,
    justifyContent: 'center',
    borderRadius: radii.control
  },
  action: { fontSize: type.ui, fontWeight: weight.semibold },
  state: { padding: space.xl, textAlign: 'center' },
  item: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    gap: space.lg,
    borderBottomWidth: 1
  },
  dot: { width: 8, height: 8, borderRadius: radii.pill },
  device: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  itemCopy: { flex: 1, gap: space.xs },
  itemTitle: { fontSize: type.body, fontWeight: weight.semibold },
  meta: { fontSize: type.ui, flexShrink: 1 },
  time: { alignSelf: 'flex-start', fontSize: type.small, paddingTop: space.xs, flexShrink: 1 },
  backdrop: { flex: 1, justifyContent: 'center', paddingHorizontal: space.xl },
  dialog: { borderWidth: 1, borderRadius: radii.dialog, padding: space.xl, gap: space.md },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: radii.control,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    fontSize: type.body
  },
  dialogButtons: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: space.sm }
})
