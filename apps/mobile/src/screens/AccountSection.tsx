// Settings, Account: the first section of Settings.
import React, { useState } from 'react'
import { Alert, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { ChevronRight, KeyRound, LogOut, Pencil, UserPlus } from 'lucide-react-native'

import { call } from '../api'
import { lastSeenText, unnamedLabel, useAccountStatus } from '../account'
import { PhraseReminder } from '../account/Reminder'
import { DeviceKindIcon } from '../components/DeviceKindIcon'
import { Button, Notice } from '../account/ui'
import { userMessage } from '../labels'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import { DROP_KEY_DETAIL, DROP_KEY_DONE, DROP_KEY_LABEL } from '@peernotes/shared/device-keys'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type RowProps = {
  icon: React.ReactNode
  label: string
  detail?: string
  onPress: () => void
}

function Row({ icon, label, detail, onPress }: RowProps) {
  const theme = useTheme()
  return (
    <TouchableOpacity
      style={[s.row, { borderTopColor: theme.colors.border }]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      {icon}
      <View style={s.flex}>
        <Text style={[s.label, { color: theme.colors.text }]}>{label}</Text>
        {detail !== undefined ? <Text style={[s.detail, { color: theme.colors.textMuted }]}>{detail}</Text> : null}
      </View>
      <ChevronRight size={20} color={theme.colors.textHint} strokeWidth={1.75} />
    </TouchableOpacity>
  )
}

export default function AccountSection() {
  const nav = useNav()
  const theme = useTheme()
  const { status, refresh } = useAccountStatus(30000)

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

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

  const iconColor = theme.colors.textMuted

  return (
    <View style={[s.section, { borderBottomColor: theme.colors.border }]}>
      <Text style={[s.title, { color: theme.colors.textMuted }]}>Your account &amp; devices</Text>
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

      <View style={[s.name, { borderTopColor: theme.colors.border }]}>
        <Text style={[s.detail, { color: theme.colors.textMuted }]}>Your name</Text>
        {editing ? (
          <View style={s.edit}>
            <TextInput
              style={[
                s.input,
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
          <TouchableOpacity
            style={s.nameRow}
            onPress={() => {
              setDraft(status.displayName)
              setEditing(true)
            }}
            accessibilityRole="button"
            accessibilityLabel="Change your name"
          >
            <Text style={[s.label, { color: status.displayName ? theme.colors.text : theme.colors.textMuted }]}>
              {status.displayName || 'Add your name'}
            </Text>
            <Text style={[s.change, { color: theme.colors.primary }]}>Change</Text>
          </TouchableOpacity>
        )}
        {error !== '' ? <Notice tone="danger" text={error} /> : null}
      </View>

      {status.devices.map((d) => (
        <View key={d.deviceId} style={[s.row, { borderTopColor: theme.colors.border }]}>
          <DeviceKindIcon kind={d.kind} color={iconColor} />
          <View style={s.flex}>
            <Text
              style={[s.label, { color: d.name.trim() ? theme.colors.text : theme.colors.textMuted }]}
              numberOfLines={1}
            >
              {d.name.trim() ? d.name : unnamedLabel(d.deviceId)}
            </Text>
            <Text style={[s.detail, { color: theme.colors.textMuted }]}>{lastSeenText(d)}</Text>
          </View>
        </View>
      ))}

      <Row
        icon={<Pencil size={20} color={iconColor} strokeWidth={1.75} />}
        label="Rename or remove a device"
        onPress={() => {
          nav.push('devices')
        }}
      />
      <Row
        icon={<UserPlus size={20} color={iconColor} strokeWidth={1.75} />}
        label="Add a device"
        onPress={() => {
          nav.push('linkDevice')
        }}
      />
      <Row
        icon={<KeyRound size={20} color={iconColor} strokeWidth={1.75} />}
        label="View recovery phrase"
        detail={status.hasAccountKey === false ? 'Not on this device' : status.phraseSaved ? 'Saved' : 'Not saved yet'}
        onPress={() => {
          nav.push('phrase')
        }}
      />
      {status.hasAccountKey === false ? null : (
        <Row
          icon={<KeyRound size={20} color={iconColor} strokeWidth={1.75} />}
          label={DROP_KEY_LABEL}
          detail={DROP_KEY_DETAIL}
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
      <Row
        icon={<LogOut size={20} color={iconColor} strokeWidth={1.75} />}
        label="Log out of this device"
        detail="Removes this phone from your account and erases its notes"
        onPress={() => {
          nav.push('logout')
        }}
      />
    </View>
  )
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  section: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { fontSize: textSize.ui, fontWeight: textWeight.semibold, paddingHorizontal: 16, marginBottom: spacing.sm },
  pad: { paddingHorizontal: 16, paddingBottom: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
    paddingHorizontal: 16,
    borderTopWidth: StyleSheet.hairlineWidth
  },
  label: { fontSize: textSize.body, fontWeight: textWeight.regular },
  detail: { fontSize: textSize.small, lineHeight: 17 },
  name: { paddingHorizontal: 16, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, gap: 4 },
  nameRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48 },
  change: { fontSize: textSize.ui, fontWeight: textWeight.semibold },
  edit: { gap: 8 },
  input: { minHeight: 48, borderWidth: 2, borderRadius: corner.card, paddingHorizontal: 12, fontSize: textSize.body },
  buttons: { flexDirection: 'row', gap: 8 }
})
