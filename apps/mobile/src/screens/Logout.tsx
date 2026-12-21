// Settings > Account > Log out of this device.
// On success the engine erases its data and emits account.erased; App.tsx then
// restarts the backend and shows onboarding.
import React, { useState } from 'react'
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { Smartphone } from 'lucide-react-native'

import { call } from '../api'
import { requireDeviceAuth } from '../account/deviceAuth'
import { Body, Button, Header, Notice, Screen } from '../account/ui'
import { userMessage } from '../labels'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import {
  canErase,
  ERASE_WORD,
  logoutParams,
  REMOVED_LOGOUT_MESSAGE,
  stepAfter,
  type LogoutResult,
  type LogoutStep
} from '@peernotes/shared/logout'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
export default function Logout() {
  const nav = useNav()
  const theme = useTheme()
  const [step, setStep] = useState<LogoutStep>({ kind: 'confirm' })
  const [typed, setTyped] = useState('')
  const [error, setError] = useState('')

  async function run() {
    setError('')
    // Erasing is final: ask for the device unlock first, like showing the phrase.
    if (step.kind === 'confirm' && (await requireDeviceAuth('Log out of this device')) !== 'ok') return
    const params = logoutParams(step, typed)
    setStep({ kind: 'working' })
    try {
      const result = await call<LogoutResult>('account.logout', params)
      setStep(stepAfter(result))
    } catch (e) {
      setError(userMessage(e))
      setStep({ kind: 'confirm' })
    }
  }

  const busy = step.kind === 'working' || step.kind === 'done'
  let title = 'Log out of this device'
  let action = 'Log out and erase'
  let content: React.ReactNode = null
  if (step.kind === 'confirm') {
    content = (
      <>
        <Text style={[s.secondary, { color: theme.colors.textMuted }]}>
          Logging out erases the notes, spaces, and account key stored on this phone.
        </Text>
        <View style={[s.notice, { backgroundColor: theme.colors.paper2, borderColor: theme.colors.border }]}>
          <Smartphone size={20} strokeWidth={1.75} color={theme.colors.textMuted} />
          <View style={s.noticeCopy}>
            <Text style={[s.secondary, { color: theme.colors.textMuted }]}>
              Notes that have synced to your other devices will stay there. Unsynced changes on this phone will be
              erased.
            </Text>
          </View>
        </View>
      </>
    )
  } else if (step.kind === 'working') {
    content = <Body>Telling your other devices and erasing this phone…</Body>
  } else if (step.kind === 'done') {
    content = <Body>Erased. Restarting…</Body>
  } else if (step.kind === 'notDelivered') {
    content = (
      <Body>
        PeerNotes couldn’t tell your other devices. You can erase this device now. Text that hasn’t synced will be lost.
      </Body>
    )
    action = 'Erase anyway'
  } else if (step.kind === 'removed') {
    content = <Body>{REMOVED_LOGOUT_MESSAGE}</Body>
    action = 'Erase this device'
  } else if (step.kind === 'lastDevice') {
    title = 'Log out of your only device'
    action = 'Erase'
    content = (
      <>
        <Body>
          This is the only device on this account. Your notes will be gone for good unless your own server still has
          them. A saved recovery phrase or file only brings back your account.
        </Body>
        <Notice
          tone={step.phraseSaved ? 'info' : 'danger'}
          text={step.phraseSaved ? 'Recovery phrase: saved' : 'Recovery phrase: not saved'}
        />
        <Text style={[s.label, { color: theme.colors.text }]}>Type “{ERASE_WORD}” to confirm</Text>
        <TextInput
          style={[s.input, { borderColor: theme.colors.borderStrong, color: theme.colors.text }]}
          value={typed}
          onChangeText={setTyped}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel={`Type ${ERASE_WORD} to confirm`}
        />
      </>
    )
  }

  return (
    <Screen>
      <Header
        title={title}
        onBack={
          busy
            ? undefined
            : () => {
                nav.pop()
              }
        }
      />
      <ScrollView contentContainerStyle={s.body}>
        {content}
        {error ? <Notice tone="danger" text={error} /> : null}
        <View style={s.actions}>
          <Button kind="link" label={step.kind === 'removed' ? 'Close' : 'Cancel'} onPress={nav.pop} disabled={busy} />
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={action}
            accessibilityState={{ disabled: busy || !canErase(step, typed), busy: step.kind === 'working' }}
            disabled={busy || !canErase(step, typed)}
            style={s.erase}
            onPress={run}
          >
            {step.kind === 'working' ? (
              <ActivityIndicator color={theme.colors.danger} />
            ) : (
              <Text
                style={[
                  s.actionText,
                  { color: busy || !canErase(step, typed) ? theme.colors.textHint : theme.colors.danger }
                ]}
              >
                {action}
              </Text>
            )}
          </TouchableOpacity>
        </View>
      </ScrollView>
    </Screen>
  )
}

const s = StyleSheet.create({
  body: { paddingHorizontal: spacing.lg, paddingVertical: spacing.xl, gap: spacing.lg },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    padding: spacing.md,
    borderWidth: 1,
    borderRadius: corner.card
  },
  secondary: { fontSize: textSize.ui, lineHeight: 20 },
  noticeCopy: { flex: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: spacing.sm },
  erase: { minWidth: 48, minHeight: 48, paddingHorizontal: spacing.sm, justifyContent: 'center', alignItems: 'center' },
  actionText: { fontSize: textSize.ui, fontWeight: textWeight.semibold },
  label: { fontSize: textSize.ui, fontWeight: textWeight.semibold },
  input: {
    minHeight: 50,
    borderWidth: 1,
    borderRadius: corner.control,
    paddingHorizontal: spacing.md,
    fontSize: textSize.body
  }
})
