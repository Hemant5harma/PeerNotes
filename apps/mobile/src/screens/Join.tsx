// Add this device to your account with the 8-digit code shown on another device
// (Settings → Your account & devices → Add a device). First run only: the core refuses once this
// device has notes (NOT_FRESH).
import React, { useState } from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native'

import { call } from '../api'
import { LINK_TIMEOUT_MS, defaultDeviceName, formatCodeInput, markOnboarded } from '../account'
import { Body, Button, Header, Notice, Screen } from '../account/ui'
import { requestSyncNotificationPermission } from '../foreground'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { userMessage } from '../labels'
import { useBackHandler, useNav } from '../nav'
import { useTheme } from '../theme'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
export default function Join() {
  const nav = useNav()
  const theme = useTheme()

  const [code, setCode] = useState('')
  const [deviceName, setDeviceName] = useState(defaultDeviceName(''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')

  useBackHandler(() => busy) // no way to cancel a pairing in flight

  useBackendEvent('join.progress', (data: unknown) => {
    const d = data as { message?: string }
    if (typeof d?.message === 'string') setProgress(d.message)
  })

  const digits = code.replace(/\D/g, '')
  const ready = digits.length === 8 && deviceName.trim() !== ''

  const join = async () => {
    if (!ready || busy) return
    setBusy(true)
    setError('')
    setProgress('Looking for the device showing this code…')
    try {
      await call('account.link.join', { code: digits, deviceName: deviceName.trim() }, { timeoutMs: LINK_TIMEOUT_MS })
      await markOnboarded()
      await nav.reset('home')
      void requestSyncNotificationPermission()
    } catch (e) {
      setBusy(false)
      setError(userMessage(e))
    }
  }

  const inputStyle = [
    s.input,
    { backgroundColor: theme.colors.paper, borderColor: theme.colors.borderStrong, color: theme.colors.text }
  ]

  return (
    <Screen>
      <Header
        title="Enter 8-digit code"
        onBack={
          busy
            ? undefined
            : () => {
                nav.pop()
              }
        }
      />
      <KeyboardAvoidingView style={s.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
          {busy ? (
            <View style={s.progress}>
              <ActivityIndicator size="large" color={theme.colors.primary} />
              <Text style={[s.progressText, { color: theme.colors.text }]}>{progress}</Text>
              <Body>Approve this device on your other device when it asks.</Body>
            </View>
          ) : (
            <View style={s.stack}>
              <Body>
                On your other device open Settings → Your account &amp; devices → Add a device. Type the code it shows.
              </Body>
              <Text style={[s.label, { color: theme.colors.textMuted }]}>Code</Text>
              <TextInput
                style={[inputStyle, s.code]}
                value={code}
                onChangeText={(t) => {
                  setCode(formatCodeInput(t))
                  setError('')
                }}
                placeholder="1234 5678"
                placeholderTextColor={theme.colors.textHint}
                keyboardType="number-pad"
                maxLength={9}
                autoCorrect={false}
                autoFocus
                accessibilityLabel="8-digit code"
              />
              <Text style={[s.label, { color: theme.colors.textMuted }]}>Name this device</Text>
              <TextInput
                style={inputStyle}
                value={deviceName}
                onChangeText={setDeviceName}
                autoCapitalize="words"
                maxLength={60}
                accessibilityLabel="Device name"
              />
              {error !== '' ? <Notice tone="danger" text={error} /> : null}
              <Button
                label="Add this device"
                onPress={() => {
                  void join()
                }}
                disabled={!ready}
              />
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  )
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingHorizontal: spacing.lg, paddingVertical: spacing.xl, flexGrow: 1 },
  stack: { gap: spacing.lg },
  progress: { alignItems: 'center', gap: 16, paddingTop: 48 },
  progressText: { fontSize: textSize.title, fontWeight: textWeight.semibold, textAlign: 'center' },
  label: { fontSize: textSize.ui, marginBottom: -spacing.md },
  input: {
    minHeight: 50,
    borderWidth: 1,
    borderRadius: corner.control,
    paddingHorizontal: spacing.md,
    fontSize: textSize.body
  },
  code: {
    fontSize: textSize.display,
    fontWeight: textWeight.semibold,
    fontVariant: ['tabular-nums'],
    letterSpacing: 2
  }
})
