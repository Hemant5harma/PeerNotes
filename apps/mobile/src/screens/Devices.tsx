// Your devices. Lists the devices attached to your
// account, lets you rename them and stop one from syncing.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View
} from 'react-native'
import {
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  EllipsisVertical,
  KeyRound,
  LogOut,
  Pencil,
  Plus,
  Trash2,
  X
} from 'lucide-react-native'
import { DeviceKindIcon } from '../components/DeviceKindIcon'

import { call } from '../api'
import { lastSeenText, unnamedLabel, useAccountStatus, type AccountDevice } from '../account'
import { userMessage } from '../labels'
import { stopSyncingParams } from '@peernotes/shared/logout'
import { useNav } from '../nav'
import { useTheme, type Theme } from '../theme'
import { Header, Screen } from '../account/ui'
import { isBackgroundSyncEnabled, onBackgroundSyncEnabledChanged } from '../foreground'
import { useSetting } from '../settings'
import { useDeviceVersions, type DeviceVersion } from '../updates/useDeviceVersions'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type DeviceRowProps = {
  device: AccountDevice
  theme: Theme
  onRename: (device: AccountDevice, name: string) => void
  onStop: (device: AccountDevice) => void
  version?: DeviceVersion
  busy: boolean
}

function DeviceRow({ device, theme, onRename, onStop, version, busy }: DeviceRowProps) {
  const [editing, setEditing] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [draft, setDraft] = useState(device.name)
  const editActive = useRef(false)
  const { colors } = theme

  const save = () => {
    if (!editActive.current) return
    editActive.current = false
    const trimmed = draft.trim()
    if (trimmed !== '' && trimmed !== device.name) onRename(device, trimmed)
    setEditing(false)
  }

  const name = device.name.trim() || unnamedLabel(device.deviceId)
  const connection = device.thisDevice ? 'This device' : lastSeenText(device)
  const appVersion = version?.app ? 'Version ' + version.app : null
  const updateNeeded = version?.outdated ? 'Update needed' : null
  const description = [connection, appVersion, updateNeeded].filter(Boolean).join('. ')
  const palette = Object.values(colors.devices)
  const identity = [...device.deviceId].reduce((hash, char) => (Math.imul(31, hash) + char.charCodeAt(0)) >>> 0, 0)
  const dotColor = palette[identity % palette.length] ?? colors.textMuted

  const beginRename = () => {
    editActive.current = true
    setDraft(device.name)
    setEditing(true)
  }

  return (
    <View style={styles.row}>
      <DeviceKindIcon kind={device.kind} color={colors.textMuted} />
      {editing ? (
        <View style={styles.copy}>
          <TextInput
            style={[
              styles.input,
              { backgroundColor: colors.paper, borderColor: colors.borderStrong, color: colors.text }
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
        </View>
      ) : (
        <TouchableOpacity
          style={styles.rename}
          onPress={beginRename}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={'Rename ' + name}
          accessibilityValue={{ text: description }}
        >
          <View style={styles.deviceName}>
            <View style={[styles.dot, { backgroundColor: dotColor }]} />
            <Text style={[styles.name, styles.deviceNameText, { color: colors.text }]}>{name}</Text>
          </View>
          {device.thisDevice ? (
            <View style={[styles.tag, { backgroundColor: colors.paper2 }]}>
              <Text style={[styles.meta, { color: colors.textMuted }]}>{connection}</Text>
            </View>
          ) : (
            <Text style={[styles.secondary, { color: colors.textMuted }]}>{connection}</Text>
          )}
          {appVersion || updateNeeded ? (
            <Text style={[styles.meta, { color: colors.textMuted }]}>
              {appVersion}
              {updateNeeded ? (
                <Text style={{ color: colors.danger }}>{appVersion ? ' · ' + updateNeeded : updateNeeded}</Text>
              ) : null}
            </Text>
          ) : null}
        </TouchableOpacity>
      )}
      <TouchableOpacity
        style={styles.iconButton}
        accessibilityRole="button"
        accessibilityLabel={'Options for ' + name}
        disabled={busy || editing}
        onPress={() => setMenuOpen(true)}
      >
        <EllipsisVertical size={20} strokeWidth={1.75} color={colors.text} />
      </TouchableOpacity>
      {menuOpen ? (
        <Modal transparent animationType="none" onRequestClose={() => setMenuOpen(false)}>
          <View style={[styles.overlay, { backgroundColor: colors.scrim }]}>
            <View
              style={[styles.sheet, { backgroundColor: colors.paper, borderColor: colors.border }]}
              accessibilityViewIsModal
            >
              <View style={[styles.sheetHeader, { borderBottomColor: colors.border }]}>
                <Text accessibilityRole="header" style={[styles.sheetTitle, { color: colors.text }]}>
                  {name}
                </Text>
                <TouchableOpacity
                  style={styles.iconButton}
                  onPress={() => setMenuOpen(false)}
                  accessibilityRole="button"
                  accessibilityLabel="Close device actions"
                >
                  <X size={20} strokeWidth={1.75} color={colors.text} />
                </TouchableOpacity>
              </View>
              <ScrollView keyboardShouldPersistTaps="handled">
                <TouchableOpacity
                  style={styles.action}
                  accessibilityRole="button"
                  accessibilityLabel={'Rename device ' + name}
                  disabled={busy}
                  onPress={() => {
                    setMenuOpen(false)
                    beginRename()
                  }}
                >
                  <Pencil size={20} strokeWidth={1.75} color={colors.textMuted} />
                  <Text style={[styles.name, styles.copy, { color: colors.text }]}>Rename device</Text>
                </TouchableOpacity>
                {!device.thisDevice ? (
                  <TouchableOpacity
                    style={styles.action}
                    accessibilityRole="button"
                    accessibilityLabel={'Remove device ' + name}
                    disabled={busy}
                    onPress={() => {
                      setMenuOpen(false)
                      onStop(device)
                    }}
                  >
                    <Trash2 size={20} strokeWidth={1.75} color={colors.danger} />
                    <Text style={[styles.name, styles.copy, { color: colors.danger }]}>Remove device</Text>
                  </TouchableOpacity>
                ) : null}
              </ScrollView>
            </View>
          </View>
        </Modal>
      ) : null}
    </View>
  )
}

export default function Devices() {
  const nav = useNav()
  const theme = useTheme()
  const { colors } = theme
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

  const devices = status?.devices
  const rows = useMemo(() => {
    const byDevice = new Map(versions.map((version) => [version.deviceId, version]))
    return devices?.map((device) => (
      <DeviceRow
        key={device.deviceId}
        device={device}
        theme={theme}
        onRename={rename}
        onStop={stop}
        version={byDevice.get(device.deviceId)}
        busy={busy}
      />
    ))
  }, [devices, theme, rename, stop, versions, busy])

  return (
    <Screen>
      <Header title="Your account & devices" onBack={nav.pop} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>
          Your devices{'  '}
          <Text style={[styles.meta, { color: colors.textMuted }]}>{devices?.length ?? 0}</Text>
        </Text>
        {error !== null ? (
          <Text accessibilityLiveRegion="polite" style={[styles.error, { color: colors.danger }]}>
            {userMessage(error)}
          </Text>
        ) : null}
        {(devices?.length ?? 0) === 0 && !error ? (
          <ActivityIndicator color={colors.accent} style={styles.spinner} />
        ) : (
          rows
        )}

        <DeviceAction icon={Plus} label="Add a device" onPress={() => nav.push('linkDevice')} disabled={busy} />

        <View style={[styles.group, { borderTopColor: colors.border }]}>
          <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>
            Devices &amp; sync
          </Text>
          <BackgroundSync />
        </View>

        <View style={[styles.group, { borderTopColor: colors.border }]}>
          <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>
            Account
          </Text>
          <DeviceAction icon={KeyRound} label="View recovery phrase" onPress={() => nav.push('phrase')} />
          <DeviceAction icon={LogOut} label="Log out of this device" onPress={() => nav.push('logout')} />
        </View>
      </ScrollView>
    </Screen>
  )
}

function BackgroundSync() {
  const { colors } = useTheme()
  const [enabled, setEnabled] = useSetting<boolean>('sync.backgroundSync')
  const [effective, setEffective] = useState(isBackgroundSyncEnabled)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const unsubscribe = onBackgroundSyncEnabledChanged(setEffective)
    setEffective(isBackgroundSyncEnabled())
    return unsubscribe
  }, [])

  const toggle = async () => {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await setEnabled(!enabled)
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setSaving(false)
    }
  }
  const Icon = effective ? CircleCheck : CircleAlert

  return (
    <>
      <TouchableOpacity
        style={styles.syncRow}
        accessibilityRole="switch"
        accessibilityLabel="Keep syncing in the background"
        accessibilityHint="Keep syncing while the app is closed."
        accessibilityState={{ checked: enabled, disabled: saving }}
        onPress={toggle}
        disabled={saving}
      >
        <View style={styles.copy}>
          <Text style={[styles.name, { color: colors.text }]}>Keep syncing in the background</Text>
          <Text style={[styles.secondary, { color: colors.textMuted }]}>Keep syncing while the app is closed.</Text>
        </View>
        <View
          style={[
            styles.track,
            {
              backgroundColor: enabled ? colors.accent : colors.paper2,
              borderColor: enabled ? colors.accent : colors.borderStrong,
              alignItems: enabled ? 'flex-end' : 'flex-start'
            }
          ]}
        >
          <View style={[styles.thumb, { backgroundColor: enabled ? colors.onAccent : colors.textMuted }]}>
            {enabled ? <Check size={16} strokeWidth={1.75} color={colors.accent} /> : null}
          </View>
        </View>
      </TouchableOpacity>
      {error ? (
        <Text style={[styles.error, { color: colors.danger }]} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      <View style={[styles.syncRow, styles.group, { borderTopColor: colors.border }]}>
        <Icon size={20} strokeWidth={1.75} color={colors.textMuted} />
        <View style={styles.copy}>
          <Text style={[styles.name, { color: colors.text }]}>
            {effective ? 'Background sync is on' : 'Background sync is off'}
          </Text>
          <Text style={[styles.secondary, { color: colors.textMuted }]}>
            {effective ? 'Ready when another device is online' : 'Open PeerNotes to sync'}
          </Text>
        </View>
      </View>
    </>
  )
}

function DeviceAction({
  icon: Icon,
  label,
  onPress,
  disabled
}: {
  icon: typeof Plus
  label: string
  onPress: () => void
  disabled?: boolean
}) {
  const { colors } = useTheme()
  return (
    <TouchableOpacity
      style={styles.action}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon size={20} strokeWidth={1.75} color={colors.textMuted} />
      <Text style={[styles.name, styles.copy, { color: colors.text }]}>{label}</Text>
      <ChevronRight size={20} strokeWidth={1.75} color={colors.textMuted} />
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  content: { paddingTop: spacing.xs, paddingBottom: spacing.xl },
  heading: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    fontSize: textSize.body,
    lineHeight: 22,
    fontWeight: textWeight.semibold
  },
  row: { minHeight: 64, flexDirection: 'row', alignItems: 'center', paddingLeft: spacing.lg, gap: spacing.sm },
  copy: { flex: 1 },
  rename: { flex: 1, minHeight: 48, justifyContent: 'center', gap: spacing.tight, paddingVertical: spacing.sm },
  deviceName: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  deviceNameText: { flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: corner.pill },
  name: { fontSize: textSize.body, lineHeight: 22 },
  secondary: { fontSize: textSize.ui, lineHeight: 20 },
  meta: { fontSize: textSize.small, lineHeight: 16, fontWeight: textWeight.regular },
  tag: {
    borderRadius: corner.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    alignSelf: 'flex-start'
  },
  input: {
    minHeight: 50,
    borderWidth: 1,
    borderRadius: corner.control,
    paddingHorizontal: spacing.md,
    fontSize: textSize.body
  },
  iconButton: { width: 48, minHeight: 48, justifyContent: 'center', alignItems: 'center' },
  action: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs
  },
  group: { borderTopWidth: 1, marginTop: spacing.xs },
  syncRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm
  },
  track: {
    width: 40,
    height: 24,
    borderWidth: 1,
    borderRadius: corner.pill,
    justifyContent: 'center',
    paddingHorizontal: spacing.tight
  },
  thumb: { width: 18, height: 18, borderRadius: corner.pill, alignItems: 'center', justifyContent: 'center' },
  error: { paddingHorizontal: spacing.lg, fontSize: textSize.ui },
  overlay: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '85%',
    borderTopWidth: 1,
    borderTopLeftRadius: corner.dialog,
    borderTopRightRadius: corner.dialog,
    paddingBottom: spacing.xl
  },
  sheetHeader: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.lg,
    borderBottomWidth: 1
  },
  sheetTitle: { flex: 1, fontSize: textSize.title, lineHeight: 28, fontWeight: textWeight.semibold },
  spinner: { marginVertical: spacing.xl }
})
