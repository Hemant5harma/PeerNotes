import React, { useMemo, useState } from 'react'
import { Alert, StyleSheet, Text, TextInput, TouchableOpacity, View, type LayoutChangeEvent } from 'react-native'
import { ArrowLeft, ChevronRight, CircleUserRound, KeyRound, LogOut, Pencil, UserPlus } from 'lucide-react-native'

import { call } from '../api'
import { lastSeenText, unnamedLabel, type AccountStatus } from '../account'
import { PhraseReminder } from '../account/Reminder'
import { DeviceKindIcon } from '../components/DeviceKindIcon'
import { Button, Notice } from '../account/ui'
import { userMessage } from '../labels'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import { DROP_KEY_DETAIL, DROP_KEY_DONE, DROP_KEY_LABEL } from '@peernotes/shared/device-keys'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type RowProps = {
  icon?: React.ReactNode
  label: string
  detail?: string
  value?: string
  action?: string
  onPress?: () => void
  accessibilityLabel?: string
  onLayout?: (event: LayoutChangeEvent) => void
  highlighted?: boolean
  danger?: boolean
}

export function SettingsHeading({ children, count }: { children: React.ReactNode; count?: number }) {
  const { colors } = useTheme()
  return (
    <View style={s.heading}>
      <Text accessibilityRole="header" style={[s.title, { color: colors.text }]}>
        {children}
      </Text>
      {count === undefined ? null : <Text style={[s.detail, { color: colors.textMuted }]}>{count}</Text>}
    </View>
  )
}

export function SettingsHeader({ title, onBack }: { title: string; onBack: () => void }) {
  const { colors } = useTheme()
  return (
    <View style={[s.header, { borderBottomColor: colors.border }]}>
      <TouchableOpacity style={s.back} accessibilityRole="button" accessibilityLabel="Back" onPress={onBack}>
        <ArrowLeft size={20} color={colors.text} strokeWidth={1.75} />
      </TouchableOpacity>
      <Text accessibilityRole="header" style={[s.headerTitle, { color: colors.text }]}>
        {title}
      </Text>
    </View>
  )
}

export function SettingsRow({
  icon,
  label,
  detail,
  value,
  action,
  onPress,
  accessibilityLabel,
  onLayout,
  highlighted,
  danger
}: RowProps) {
  const { colors } = useTheme()
  const content = (
    <>
      {icon}
      <View style={s.flex}>
        <Text style={[s.label, { color: danger ? colors.danger : colors.text }]}>{label}</Text>
        {detail ? <Text style={[s.detail, { color: colors.textMuted }]}>{detail}</Text> : null}
      </View>
      {value ? (
        <Text numberOfLines={1} style={[s.value, { color: colors.textMuted }]}>
          {value}
        </Text>
      ) : null}
      {action ? <Text style={[s.action, { color: colors.accent }]}>{action}</Text> : null}
      {onPress && !action ? <ChevronRight size={18} color={colors.textMuted} strokeWidth={1.75} /> : null}
    </>
  )
  const style = [s.row, highlighted ? { backgroundColor: colors.selected } : null]
  return onPress ? (
    <TouchableOpacity
      style={style}
      onPress={onPress}
      onLayout={onLayout}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={[detail, value].filter(Boolean).join('. ') || undefined}
    >
      {content}
    </TouchableOpacity>
  ) : (
    <View style={style} onLayout={onLayout}>
      {content}
    </View>
  )
}

export const accountRows = [
  { id: 'account-name', label: 'Your name', description: 'Change your display name' },
  { id: 'account-rename', label: 'Rename or remove a device', description: 'Manage linked devices' },
  { id: 'account-add', label: 'Add a device', description: 'Link devices to your account' },
  { id: 'account-phrase', label: 'View recovery phrase', description: 'Save your recovery phrase' },
  { id: 'account-key', label: DROP_KEY_LABEL, description: DROP_KEY_DETAIL },
  {
    id: 'account-logout',
    label: 'Log out of this device',
    description: 'Removes this phone from your account and erases its notes'
  }
] as const

type AccountSectionProps = {
  status: AccountStatus | null
  refresh: () => Promise<void>
  target?: string
  onTargetLayout?: (event: LayoutChangeEvent) => void
}

export default function AccountSection({ status, refresh, target, onTargetLayout }: AccountSectionProps) {
  const nav = useNav()
  const theme = useTheme()

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const iconColor = theme.colors.textMuted
  const devices = status?.devices
  const deviceRows = useMemo(
    () =>
      devices?.map((device) => (
        <SettingsRow
          key={device.deviceId}
          icon={<DeviceKindIcon kind={device.kind} color={iconColor} />}
          label={device.name.trim() || unnamedLabel(device.deviceId)}
          detail={lastSeenText(device)}
        />
      )),
    [devices, iconColor]
  )

  if (status === null) return null

  const saveName = async () => {
    const name = draft.trim()
    if (name === '' || busy) return
    setBusy(true)
    setError('')
    try {
      await call('account.profile.set', { displayName: name })
      setEditing(false)
      await refresh()
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const [nameRow, rename, add, phrase, key, logout] = accountRows
  const anchor = (id: string) => (target === id ? { highlighted: true, onLayout: onTargetLayout } : {})

  return (
    <View>
      <Text style={[s.pad, s.detail, { color: theme.colors.textMuted }]}>
        Add and manage your own devices. Never use this to give someone else access — share a space instead.
      </Text>

      {!status.phraseSaved ? (
        <View style={s.pad}>
          <PhraseReminder
            onSave={() => {
              nav.push('phrase')
            }}
          />
        </View>
      ) : null}

      <View
        onLayout={target === nameRow.id ? onTargetLayout : undefined}
        style={target === nameRow.id ? { backgroundColor: theme.colors.selected } : undefined}
      >
        <SettingsHeading>{nameRow.label}</SettingsHeading>
        {editing ? (
          <View style={s.edit}>
            <TextInput
              style={[
                s.input,
                {
                  color: theme.colors.text,
                  backgroundColor: theme.colors.paper2,
                  borderColor: theme.colors.borderStrong
                }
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
            <View style={s.buttons}>
              <Button
                label="Save"
                onPress={() => {
                  void saveName()
                }}
                disabled={draft.trim() === ''}
                busy={busy}
                style={s.flex}
              />
              <Button
                kind="secondary"
                label="Cancel"
                onPress={() => {
                  setEditing(false)
                }}
                style={s.flex}
              />
            </View>
          </View>
        ) : (
          <SettingsRow
            icon={<CircleUserRound size={20} color={iconColor} strokeWidth={1.75} />}
            label={status.displayName || 'Add your name'}
            action="Change"
            onPress={() => {
              setDraft(status.displayName)
              setEditing(true)
            }}
            accessibilityLabel="Change your name"
          />
        )}
        {error !== '' ? <Notice tone="danger" text={error} /> : null}
      </View>

      <SettingsHeading count={status.devices.length}>Your devices</SettingsHeading>
      {deviceRows}
      <SettingsRow
        icon={<Pencil size={20} color={iconColor} strokeWidth={1.75} />}
        label={rename.label}
        {...anchor(rename.id)}
        onPress={() => {
          nav.push('devices')
        }}
      />
      <SettingsRow
        icon={<UserPlus size={20} color={iconColor} strokeWidth={1.75} />}
        label={add.label}
        {...anchor(add.id)}
        onPress={() => {
          nav.push('linkDevice')
        }}
      />
      <SettingsHeading>Recovery and security</SettingsHeading>
      <SettingsRow
        icon={<KeyRound size={20} color={iconColor} strokeWidth={1.75} />}
        label={phrase.label}
        {...anchor(phrase.id)}
        detail={status.hasAccountKey === false ? 'Not on this device' : status.phraseSaved ? 'Saved' : 'Not saved yet'}
        onPress={() => {
          nav.push('phrase')
        }}
      />
      {status.hasAccountKey === false ? null : (
        <SettingsRow
          icon={<KeyRound size={20} color={iconColor} strokeWidth={1.75} />}
          label={key.label}
          detail={DROP_KEY_DETAIL}
          {...anchor(key.id)}
          onPress={() => {
            Alert.alert(DROP_KEY_LABEL, DROP_KEY_DETAIL + ' Keep your recovery phrase or a recovery file safe.', [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Remove key',
                style: 'destructive',
                onPress: () => {
                  void call('account.dropAccountKey', {})
                    .then(() => {
                      Alert.alert(DROP_KEY_DONE)
                      void refresh()
                    })
                    .catch((e) => {
                      Alert.alert('Couldn’t remove the key', userMessage(e))
                    })
                }
              }
            ])
          }}
        />
      )}
      <SettingsRow
        icon={<LogOut size={20} color={theme.colors.danger} strokeWidth={1.75} />}
        label={logout.label}
        detail={logout.description}
        danger
        {...anchor(logout.id)}
        onPress={() => {
          nav.push('logout')
        }}
      />
    </View>
  )
}

const s = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingRight: spacing.lg, borderBottomWidth: 1 },
  back: { minWidth: 48, minHeight: 48, justifyContent: 'center', alignItems: 'center' },
  headerTitle: { flex: 1, fontSize: textSize.title, lineHeight: 28, fontWeight: textWeight.semibold },
  flex: { flex: 1, minWidth: 0, gap: spacing.tight },
  heading: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.sm
  },
  title: { fontSize: textSize.body, fontWeight: textWeight.semibold, flexShrink: 1 },
  pad: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 56,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm
  },
  label: { fontSize: textSize.body, fontWeight: textWeight.regular },
  detail: { fontSize: textSize.ui, lineHeight: 20 },
  value: { fontSize: textSize.ui, flexShrink: 1, maxWidth: '42%', textAlign: 'right' },
  action: { fontSize: textSize.ui, fontWeight: textWeight.semibold, flexShrink: 1, textAlign: 'right' },
  edit: { paddingHorizontal: spacing.lg, gap: spacing.sm },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: corner.control,
    paddingHorizontal: spacing.md,
    fontSize: textSize.body
  },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }
})
