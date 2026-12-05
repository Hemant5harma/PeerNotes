import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { CircleUserRound, KeyRound, Laptop, LockKeyhole, UsersRound } from 'lucide-react-native'

import { call } from '../api'
import { lastSeenText, unnamedLabel, useAccountStatus } from '../account'
import { Button } from '../account/ui'
import { DeviceKindIcon } from '../components/DeviceKindIcon'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { userMessage } from '../labels'
import { useNav, useBackHandler } from '../nav'
import { useTheme } from '../theme'
import { radii, space, type as size, weight } from '../theme/tokens'
import { updates, useUpdates } from '../updates'
import { SettingsHeader, SettingsHeading, SettingsRow } from './AccountSection'

type SyncStatus = {
  spaceId: string
  name: string
  state: string
  activeOthers: number
  personal?: boolean
}

function statusLabel(state: string): string {
  switch (state) {
    case 'solo':
      return 'No other device online'
    case 'synced':
      return 'Synced'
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

export function useProfileSync() {
  const [sync, setSync] = useState<SyncStatus[] | null>(null)
  const [syncError, setSyncError] = useState<unknown>(null)
  const loadSync = useCallback(async () => {
    try {
      setSync(await call<SyncStatus[]>('sync.status', {}))
      setSyncError(null)
    } catch (error) {
      setSyncError(error)
    }
  }, [])

  useEffect(() => {
    void loadSync()
  }, [loadSync])
  useBackendEvent('spaces.changed', loadSync)
  useBackendEvent('space.changed', loadSync)
  return { sync, syncError }
}

export function ProfileSyncRows({ sync, error }: { sync: SyncStatus[] | null; error: unknown }) {
  const { colors } = useTheme()
  const rows = useMemo(
    () =>
      sync?.map((space) => {
        const Icon = space.personal || space.name === 'Personal' ? LockKeyhole : UsersRound
        return (
          <React.Fragment key={space.spaceId}>
            <SettingsRow
              icon={<Icon size={20} color={colors.textMuted} strokeWidth={1.75} />}
              label={space.name || 'Unnamed space'}
              detail={statusLabel(space.state)}
            />
            {space.state === 'update-required' ? <SyncUpdateAction /> : null}
          </React.Fragment>
        )
      }),
    [sync, colors.textMuted]
  )
  return (
    <>
      {error ? (
        <Text accessibilityRole="alert" style={[s.error, { color: colors.danger }]}>
          {userMessage(error)}
        </Text>
      ) : null}
      {sync === null && !error ? (
        <ActivityIndicator accessibilityLabel="Loading sync status" color={colors.accent} style={s.spinner} />
      ) : (
        rows
      )}
    </>
  )
}

function SyncUpdateAction() {
  const nav = useNav()
  const { colors } = useTheme()
  const { status, enabled } = useUpdates()
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel="Update to keep syncing this space"
      onPress={() => {
        if (enabled && status.state === 'ready') {
          void updates.install()
        } else {
          void nav.push('settings', { page: 'updates' })
          if (enabled) void updates.check()
        }
      }}
      style={[s.update, { backgroundColor: colors.paper2, borderColor: colors.border }]}
    >
      <Text style={[s.updateText, { color: colors.accent }]}>Update to keep syncing this space</Text>
    </TouchableOpacity>
  )
}

export default function Profile() {
  const nav = useNav()
  const { colors } = useTheme()
  const { status, refresh, error } = useAccountStatus(5000)
  const { sync, syncError } = useProfileSync()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState('')
  const devices = status?.devices
  const deviceRows = useMemo(
    () =>
      devices?.map((device) => (
        <SettingsRow
          key={device.deviceId}
          icon={
            <DeviceKindIcon
              kind={device.kind ?? (device.platform === 'android' || device.platform === 'ios' ? 'phone' : 'desktop')}
              color={colors.textMuted}
            />
          }
          label={device.name.trim() || unnamedLabel(device.deviceId)}
          detail={device.thisDevice ? 'This device' : lastSeenText(device)}
        />
      )),
    [devices, colors.textMuted]
  )

  const back = () => {
    if (!editing) return false
    setEditing(false)
    setSaveError('')
    return true
  }
  useBackHandler(back)

  const saveName = async () => {
    if (busy) return
    const name = draft.trim()
    if (!name || !status || name === status.displayName) {
      setEditing(false)
      return
    }
    setBusy(true)
    setSaveError('')
    try {
      await call('account.profile.set', { displayName: name })
      setEditing(false)
      await refresh()
    } catch (error) {
      setSaveError(userMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={[s.screen, { backgroundColor: colors.paper }]}>
      <SettingsHeader
        title="Profile"
        onBack={() => {
          if (!back()) nav.pop()
        }}
      />
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        {error !== null ? (
          <Text accessibilityRole="alert" style={[s.error, { color: colors.danger }]}>
            {userMessage(error)}
          </Text>
        ) : null}
        <View style={[s.section, { borderBottomColor: colors.border }]}>
          <SettingsHeading>Your name</SettingsHeading>
          {editing ? (
            <View style={s.edit}>
              <TextInput
                style={[
                  s.input,
                  { color: colors.text, backgroundColor: colors.paper2, borderColor: colors.borderStrong }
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
              <View style={s.actions}>
                <Button
                  label="Save"
                  disabled={!draft.trim()}
                  busy={busy}
                  onPress={() => {
                    void saveName()
                  }}
                />
                <Button
                  label="Cancel"
                  kind="secondary"
                  onPress={() => {
                    back()
                  }}
                />
              </View>
            </View>
          ) : (
            <SettingsRow
              icon={<CircleUserRound size={20} color={colors.textMuted} strokeWidth={1.75} />}
              label={status?.displayName || 'Add your name'}
              action={status ? 'Change' : undefined}
              accessibilityLabel="Change your name"
              onPress={
                status
                  ? () => {
                      setDraft(status.displayName)
                      setSaveError('')
                      setEditing(true)
                    }
                  : undefined
              }
            />
          )}
          {saveError ? (
            <Text accessibilityRole="alert" style={[s.error, { color: colors.danger }]}>
              {saveError}
            </Text>
          ) : null}
        </View>

        <View style={[s.section, { borderBottomColor: colors.border }]}>
          <SettingsHeading count={devices?.length}>Your devices</SettingsHeading>
          {!status && !error ? (
            <ActivityIndicator accessibilityLabel="Loading your devices" color={colors.accent} style={s.spinner} />
          ) : (
            deviceRows
          )}
          <SettingsRow
            icon={<Laptop size={20} color={colors.textMuted} strokeWidth={1.75} />}
            label="Account & devices"
            onPress={() => {
              void nav.push('settings', { page: 'account' })
            }}
          />
        </View>

        <View style={[s.section, { borderBottomColor: colors.border }]}>
          <SettingsHeading>Recovery phrase</SettingsHeading>
          <SettingsRow
            icon={<KeyRound size={20} color={colors.textMuted} strokeWidth={1.75} />}
            label={
              status?.hasAccountKey === false ? 'Not on this device' : status?.phraseSaved ? 'Saved' : 'Not saved yet'
            }
            action={status && !status.phraseSaved ? 'Save it now' : undefined}
            accessibilityLabel="Save recovery phrase"
            onPress={
              status && !status.phraseSaved
                ? () => {
                    void nav.push('phrase')
                  }
                : undefined
            }
          />
        </View>

        <SettingsHeading>Sync</SettingsHeading>
        <ProfileSyncRows sync={sync} error={syncError} />
      </ScrollView>
    </SafeAreaView>
  )
}

const s = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingBottom: space.xl },
  section: { borderBottomWidth: 1, paddingBottom: space.sm },
  error: { padding: space.lg, fontSize: size.ui },
  spinner: { marginVertical: space.md },
  edit: { paddingHorizontal: space.lg, gap: space.sm },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: radii.control,
    paddingHorizontal: space.md,
    fontSize: size.body
  },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  update: {
    minHeight: 72,
    marginHorizontal: space.lg,
    marginTop: space.sm,
    padding: space.md,
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: radii.card
  },
  updateText: { fontSize: size.ui, fontWeight: weight.semibold }
})
