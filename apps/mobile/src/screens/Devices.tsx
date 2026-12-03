// Your devices. Lists the devices attached to your
// account, lets you rename them and stop one from syncing.
import React, { useCallback, useMemo, useState } from 'react'
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { ChevronLeft, UserPlus } from 'lucide-react-native'
import { DeviceKindIcon } from '../components/DeviceKindIcon'

import { call } from '../api'
import { lastSeenText, unnamedLabel, useAccountStatus, type AccountDevice } from '../account'
import { userMessage } from '../labels'
import { stopSyncingParams } from '@peernotes/shared/logout'
import { useNav } from '../nav'
import { useTheme, type Theme } from '../theme'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useDeviceVersions, type DeviceVersion } from '../updates/useDeviceVersions'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type DeviceRowProps = {
  device: AccountDevice
  theme: Theme
  onRename: (device: AccountDevice, name: string) => void
  onStop: (device: AccountDevice) => void
  version?: DeviceVersion
}

function DeviceRow({ device, theme, onRename, onStop, version }: DeviceRowProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(device.name)
  const styles = useRowStyles(theme)

  const save = () => {
    const trimmed = draft.trim()
    if (trimmed !== '' && trimmed !== device.name) onRename(device, trimmed)
    setEditing(false)
  }

  const name = device.name.trim() || unnamedLabel(device.deviceId)

  return (
    <View style={[styles.row, { borderBottomColor: theme.colors.border }]}>
      <DeviceKindIcon kind={device.kind} color={theme.colors.textMuted} />
      <View style={styles.main}>
        {editing ? (
          <TextInput
            style={[
              styles.input,
              {
                backgroundColor: theme.colors.inputBg,
                borderColor: theme.colors.borderStrong,
                color: theme.colors.text
              }
            ]}
            value={draft}
            onChangeText={setDraft}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={save}
            onBlur={save}
            maxLength={60}
            accessibilityLabel="Device name"
          />
        ) : (
          <TouchableOpacity
            onPress={() => {
              setDraft(device.name)
              setEditing(true)
            }}
            accessibilityRole="button"
            accessibilityLabel={`Rename ${name}`}
          >
            <Text
              style={[styles.name, { color: device.name.trim() ? theme.colors.text : theme.colors.textMuted }]}
              numberOfLines={1}
            >
              {name}
            </Text>
          </TouchableOpacity>
        )}
        <Text style={[styles.meta, { color: theme.colors.textMuted }]}>{lastSeenText(device)}</Text>
        {version?.app ? (
          <Text style={[styles.meta, { color: theme.colors.textMuted }]}>Version {version.app}</Text>
        ) : null}
        {version?.outdated ? (
          <View style={[styles.tag, { backgroundColor: theme.colors.selected, alignSelf: 'flex-start' }]}>
            <Text style={[styles.tagText, { color: theme.colors.primary }]}>Update needed</Text>
          </View>
        ) : null}
      </View>
      {device.thisDevice ? (
        <View style={[styles.tag, { backgroundColor: theme.colors.selected }]}>
          <Text style={[styles.tagText, { color: theme.colors.primary }]}>This device</Text>
        </View>
      ) : (
        <TouchableOpacity
          onPress={() => {
            onStop(device)
          }}
          hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={`Remove device ${name}`}
        >
          <Text style={[styles.stop, { color: theme.colors.danger }]}>Remove device</Text>
        </TouchableOpacity>
      )}
    </View>
  )
}

function useRowStyles(theme: Theme) {
  return useMemo(
    () =>
      StyleSheet.create({
        row: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        main: { flex: 1, gap: 2 },
        input: {
          height: 40,
          borderWidth: 1,
          borderRadius: corner.card,
          paddingHorizontal: spacing.md,
          fontSize: textSize.body
        },
        name: { fontSize: textSize.body, fontWeight: textWeight.semibold },
        meta: { fontSize: textSize.small },
        tag: {
          borderRadius: corner.card,
          paddingHorizontal: 8,
          paddingVertical: 2
        },
        tagText: { fontSize: textSize.small, fontWeight: textWeight.semibold },
        stop: { fontSize: textSize.ui, fontWeight: textWeight.semibold }
      }),
    [theme]
  )
}

export default function Devices() {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles(theme)
  const { status, refresh, error } = useAccountStatus(5000)
  const versions = useDeviceVersions()
  const [busy, setBusy] = useState(false)

  const rename = useCallback(
    async (device: AccountDevice, name: string) => {
      setBusy(true)
      try {
        await call('account.device.rename', { deviceId: device.deviceId, name })
        await refresh()
      } catch (e) {
        Alert.alert('Couldn\u2019t rename device', userMessage(e))
      } finally {
        setBusy(false)
      }
    },
    [refresh]
  )

  const stop = useCallback(
    (device: AccountDevice) => {
      const name = device.name.trim() || unnamedLabel(device.deviceId)
      const remove = (erase: boolean) => {
        void (async () => {
          setBusy(true)
          try {
            await call('account.stopSyncing', stopSyncingParams(device.deviceId, erase))
            await refresh()
          } catch (e) {
            Alert.alert('Couldn’t stop syncing', userMessage(e))
          } finally {
            setBusy(false)
          }
        })()
      }
      Alert.alert(
        'Remove device',
        `${name} will stop receiving new changes and can't send you edits. "Remove and erase" also erases its notes the next time it connects; that works only if it comes online with PeerNotes running. If it was lost or stolen, treat your notes as exposed.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Remove only',
            onPress: () => {
              remove(false)
            }
          },
          {
            text: 'Remove and erase',
            style: 'destructive',
            onPress: () => {
              remove(true)
            }
          }
        ]
      )
    },
    [refresh]
  )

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
        <Text style={[styles.headerTitle, { color: theme.colors.text }]}>Your account &amp; devices</Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {error !== null ? (
          <Text style={[styles.error, { color: theme.colors.danger }]}>{userMessage(error)}</Text>
        ) : null}

        {devices.length === 0 && !error ? (
          <ActivityIndicator color={theme.colors.primary} style={styles.spinner} />
        ) : (
          devices.map((d) => (
            <DeviceRow
              key={d.deviceId}
              device={d}
              theme={theme}
              onRename={rename}
              onStop={stop}
              version={versions.find((version) => version.deviceId === d.deviceId)}
            />
          ))
        )}

        <TouchableOpacity
          style={[styles.addButton, { borderColor: theme.colors.border }]}
          onPress={() => {
            nav.push('linkDevice')
          }}
          accessibilityRole="button"
          accessibilityLabel="Add a device"
          disabled={busy}
        >
          <UserPlus size={20} color={theme.colors.primary} strokeWidth={1.75} />
          <Text style={[styles.addText, { color: theme.colors.primary }]}>Add a device</Text>
        </TouchableOpacity>

        <Text style={[styles.hint, { color: theme.colors.textMuted }]}>
          Devices sync only when they are open and online at the same time.
        </Text>
      </ScrollView>
    </SafeAreaView>
  )
}

function useStyles(theme: Theme) {
  return useMemo(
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
        addButton: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          marginHorizontal: 16,
          marginTop: 16,
          paddingHorizontal: 12,
          paddingVertical: 12,
          borderWidth: 1,
          borderRadius: corner.card
        },
        addText: { fontSize: textSize.body, fontWeight: textWeight.semibold },
        hint: { paddingHorizontal: 16, marginTop: 12, fontSize: textSize.small, lineHeight: 17 }
      }),
    [theme]
  )
}
