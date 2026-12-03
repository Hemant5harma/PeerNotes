import React, { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft, Monitor, Save, Smartphone } from 'lucide-react-native'

import { call } from '../api'
import { lastSeenText, unnamedLabel, useAccountStatus, type AccountDevice } from '../account'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { userMessage } from '../labels'
import { useNav, useBackHandler } from '../nav'
import { useTheme, type Theme } from '../theme'
import UpdateRequired from '../updates/UpdateRequired'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type SyncStatus = {
  spaceId: string
  name: string
  state: string
  activeOthers: number
}

function statusLabel(state: string): string {
  switch (state) {
    case 'solo':
      return 'No other device online'
    case 'syncing':
      return 'Syncing…'
    case 'offline':
      return 'Offline'
    case 'paused':
      return 'Paused'
    case 'error':
      return 'Error'
    case 'update-required':
      return 'Update required'
    default:
      return state
  }
}

function DeviceRow({ device }: { device: AccountDevice }) {
  const theme = useTheme()
  const Icon = device.platform === 'android' || device.platform === 'ios' ? Smartphone : Monitor
  const name = device.name.trim() || unnamedLabel(device.deviceId)
  return (
    <View style={[rowStyles.row, { borderBottomColor: theme.colors.border }]}>
      <Icon size={20} color={theme.colors.textMuted} strokeWidth={1.75} />
      <View style={rowStyles.main}>
        <Text
          style={[rowStyles.name, { color: device.name.trim() ? theme.colors.text : theme.colors.textMuted }]}
          numberOfLines={1}
        >
          {name}
        </Text>
        <Text style={[rowStyles.meta, { color: theme.colors.textMuted }]}>{lastSeenText(device)}</Text>
      </View>
      {device.thisDevice ? (
        <View style={[rowStyles.tag, { backgroundColor: theme.colors.selected }]}>
          <Text style={[rowStyles.tagText, { color: theme.colors.primary }]}>This device</Text>
        </View>
      ) : null}
    </View>
  )
}

const rowStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth
  },
  main: { flex: 1, gap: 2 },
  name: { fontSize: textSize.body, fontWeight: textWeight.semibold },
  meta: { fontSize: textSize.small },
  tag: {
    borderRadius: corner.card,
    paddingHorizontal: 8,
    paddingVertical: 2
  },
  tagText: { fontSize: textSize.small, fontWeight: textWeight.semibold }
})

export default function Profile() {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles(theme)
  const { status, refresh, error } = useAccountStatus(5000)
  const [sync, setSync] = useState<SyncStatus[]>([])
  const [syncError, setSyncError] = useState<unknown>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState('')

  useBackHandler(() => {
    if (editing) {
      setEditing(false)
      return true
    }
    return false
  })

  const loadSync = useCallback(async () => {
    try {
      const list = await call<SyncStatus[]>('sync.status', {})
      setSync(list)
      setSyncError(null)
    } catch (e) {
      setSyncError(e)
    }
  }, [])

  useEffect(() => {
    void loadSync()
  }, [loadSync])
  // A space that was left or deleted disappears from the list.
  useBackendEvent('spaces.changed', loadSync)
  useBackendEvent('space.changed', loadSync)

  const saveName = async () => {
    const name = draft.trim()
    if (name === '' || busy || !status || name === status.displayName) {
      setEditing(false)
      return
    }
    setBusy(true)
    setSaveError('')
    try {
      await call('account.profile.set', { displayName: name })
      setEditing(false)
      await refresh()
    } catch (e) {
      setSaveError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const devices = status?.devices ?? []

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        <TouchableOpacity
          onPress={() => {
            nav.pop()
          }}
          hitSlop={{ top: 10, bottom: 10, left: 4, right: 12 }}
        >
          <ChevronLeft size={28} color={theme.colors.primary} strokeWidth={1.75} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.colors.text }]}>Profile</Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {error !== null ? (
          <Text style={[styles.error, { color: theme.colors.danger }]}>{userMessage(error)}</Text>
        ) : null}
        {saveError !== '' ? (
          <Text accessibilityRole="alert" style={[styles.error, { color: theme.colors.danger }]}>
            {saveError}
          </Text>
        ) : null}

        <View style={[styles.section, { borderBottomColor: theme.colors.border }]}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>Your name</Text>
          {editing ? (
            <View style={styles.edit}>
              <TextInput
                style={[
                  styles.input,
                  { color: theme.colors.text, backgroundColor: theme.colors.inputBg, borderColor: theme.colors.primary }
                ]}
                value={draft}
                onChangeText={setDraft}
                autoFocus
                autoCapitalize="words"
                maxLength={60}
                returnKeyType="done"
                onSubmitEditing={() => {
                  void saveName()
                }}
                accessibilityLabel="Your name"
              />
              <TouchableOpacity
                style={[
                  styles.saveButton,
                  { backgroundColor: theme.colors.primary, opacity: draft.trim() === '' || busy ? 0.5 : 1 }
                ]}
                onPress={() => {
                  void saveName()
                }}
                disabled={draft.trim() === '' || busy}
                activeOpacity={0.7}
              >
                <Save size={16} color={theme.colors.onPrimary} strokeWidth={1.75} />
                <Text style={[styles.saveButtonText, { color: theme.colors.onPrimary }]}>Save</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <TouchableOpacity
              style={styles.nameRow}
              onPress={() => {
                if (status) {
                  setDraft(status.displayName)
                  setEditing(true)
                }
              }}
              accessibilityRole="button"
              accessibilityLabel="Change your name"
            >
              <Text
                style={[styles.nameText, { color: status?.displayName ? theme.colors.text : theme.colors.textMuted }]}
              >
                {status?.displayName || 'Add your name'}
              </Text>
              <Text style={[styles.changeText, { color: theme.colors.primary }]}>Change</Text>
            </TouchableOpacity>
          )}
        </View>

        <View style={[styles.section, { borderBottomColor: theme.colors.border }]}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>Your devices</Text>
          {devices.length === 0 && !error ? (
            <ActivityIndicator color={theme.colors.primary} style={styles.spinner} />
          ) : (
            devices.map((d) => <DeviceRow key={d.deviceId} device={d} />)
          )}
        </View>

        <View style={[styles.section, { borderBottomColor: theme.colors.border }]}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>Sync</Text>
          {sync.length === 0 && !syncError ? (
            <ActivityIndicator color={theme.colors.primary} style={styles.spinner} />
          ) : (
            sync.map((s) => (
              <View
                key={s.spaceId}
                style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border }}
              >
                <View style={[styles.syncRow, { borderBottomWidth: 0 }]}>
                  <Text style={[styles.syncName, { color: theme.colors.text }]} numberOfLines={1}>
                    {s.name || 'Unnamed space'}
                  </Text>
                  <Text style={[styles.syncState, { color: theme.colors.textMuted }]}>{statusLabel(s.state)}</Text>
                </View>
                {s.state === 'update-required' ? <UpdateRequired /> : null}
              </View>
            ))
          )}
        </View>

        <View style={[styles.section, { borderBottomColor: theme.colors.border }]}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>Recovery phrase</Text>
          <View style={styles.phraseRow}>
            <Text style={[styles.phraseText, { color: theme.colors.text }]}>
              {status?.phraseSaved ? 'Saved' : 'Not saved'}
            </Text>
            {!status?.phraseSaved ? (
              <TouchableOpacity
                onPress={() => {
                  nav.push('settings')
                }}
                activeOpacity={0.7}
              >
                <Text style={[styles.phraseAction, { color: theme.colors.primary }]}>Save recovery phrase</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  )
}

function useStyles(theme: Theme) {
  return React.useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1 },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: spacing.md,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        headerTitle: { flex: 1, fontSize: textSize.body, fontWeight: textWeight.semibold },
        headerSpacer: { width: 36 },
        content: { paddingBottom: spacing.xxxl },
        error: { padding: 16, fontSize: textSize.ui },
        spinner: { marginTop: 24 },
        section: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
        sectionTitle: {
          fontSize: textSize.ui,
          fontWeight: textWeight.semibold,
          paddingHorizontal: 16,
          marginBottom: spacing.sm
        },
        nameRow: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          minHeight: 48,
          paddingHorizontal: 16
        },
        nameText: { fontSize: textSize.body, fontWeight: textWeight.regular },
        changeText: { fontSize: textSize.ui, fontWeight: textWeight.semibold },
        edit: { paddingHorizontal: 16, gap: 8 },
        input: {
          minHeight: 48,
          borderWidth: 2,
          borderRadius: corner.card,
          paddingHorizontal: 12,
          fontSize: textSize.body
        },
        saveButton: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          paddingHorizontal: 16,
          paddingVertical: spacing.md,
          borderRadius: corner.card
        },
        saveButtonText: { fontSize: textSize.body, fontWeight: textWeight.semibold },
        syncRow: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        syncName: { flex: 1, fontSize: textSize.body, fontWeight: textWeight.regular },
        syncState: { fontSize: textSize.ui, fontWeight: textWeight.regular },
        phraseRow: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 16,
          minHeight: 48
        },
        phraseText: { fontSize: textSize.body, fontWeight: textWeight.regular },
        phraseAction: { fontSize: textSize.ui, fontWeight: textWeight.semibold }
      }),
    [theme]
  )
}
