// Settings > Account > Log out of this device.
// On success the engine erases its data and emits account.erased; App.tsx then
// restarts the backend and shows onboarding.
import React, { useState } from 'react'
import { ScrollView, StyleSheet, Text, TextInput } from 'react-native'

import { call } from '../api'
import { requireDeviceAuth } from '../account/deviceAuth'
import { Body, Button, Header, Notice, Screen, Title } from '../account/ui'
import { userMessage } from '../labels'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import {
  canErase,
  ERASE_WORD,
  logoutParams,
  stepAfter,
  type LogoutResult,
  type LogoutStep
} from '@peernotes/shared/logout'

import { radii as corner, type as textSize, weight as textWeight } from '../theme/tokens'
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
      <Body>
        This phone leaves your account and erases its notes, spaces and keys. Your other devices keep everything.
      </Body>
    )
  } else if (step.kind === 'working') {
    content = <Body>Telling your other devices and erasing this phone…</Body>
  } else if (step.kind === 'done') {
    content = <Body>Erased. Restarting…</Body>
  } else if (step.kind === 'notDelivered') {
    content = (
      <Body>
        None of your other devices is online, so they will keep listing this phone until you remove it there. You can
        still erase this phone now.
      </Body>
    )
    action = 'Erase anyway'
  } else if (step.kind === 'lastDevice') {
    title = 'Log out of your only device'
    action = 'Erase'
    content = (
      <>
        <Body>
          This is the only device on this account. Your notes will be gone for good unless you saved your recovery
          phrase.
        </Body>
        <Notice
          tone={step.phraseSaved ? 'info' : 'danger'}
          text={step.phraseSaved ? 'Recovery phrase: saved' : 'Recovery phrase: not saved'}
        />
        <Text style={[s.label, { color: theme.colors.text }]}>Type “{ERASE_WORD}” to confirm</Text>
        <TextInput
          style={[s.input, { borderColor: theme.colors.border, color: theme.colors.text }]}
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
        <Title>{title}</Title>
        {content}
        {error ? <Notice tone="danger" text={error} /> : null}
        <Button
          kind="danger"
          label={action}
          onPress={() => {
            void run()
          }}
          disabled={busy || !canErase(step, typed)}
          busy={step.kind === 'working'}
        />
        <Button
          kind="secondary"
          label="Cancel"
          onPress={() => {
            nav.pop()
          }}
          disabled={busy}
        />
      </ScrollView>
    </Screen>
  )
}

const s = StyleSheet.create({
  body: { padding: 16, gap: 12 },
  label: { fontSize: textSize.ui, fontWeight: textWeight.semibold },
  input: { minHeight: 48, borderWidth: 2, borderRadius: corner.card, paddingHorizontal: 12, fontSize: textSize.body }
})
