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

import { ScanLine } from 'lucide-react-native'

import { ApiError, call } from '../api'
import { LINK_TIMEOUT_MS, formatCodeInput } from '../account'
import { Body, Button, Header, Notice, Screen } from '../account/ui'
import { useBackendEvent } from '../hooks/useBackendEvent'
import { userMessage } from '../labels'
import { useBackHandler, useNav } from '../nav'
import { setSelectedSpace } from '../selectedSpace'
import { useTheme } from '../theme'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
export default function JoinSpace() {
  const nav = useNav()
  const theme = useTheme()

  const [params] = useState(() => (nav.current.params ?? {}) as { code?: string })
  const [code, setCode] = useState(() => formatCodeInput(params.code ?? ''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')

  // Nothing to undo once the other device approved, but while waiting Back cancels the request.
  const cancel = () => {
    call('join.cancel', {}).catch(() => {})
  }

  useBackHandler(() => {
    if (!busy) return false
    cancel()
    return true
  })

  useBackendEvent('join.progress', (data: unknown) => {
    const d = data as { message?: string }
    if (typeof d?.message === 'string') setProgress(d.message)
  })

  const digits = code.replace(/\D/g, '')
  const ready = digits.length === 8

  const join = async () => {
    if (busy || !ready) return
    setBusy(true)
    setError('')
    setProgress('Looking for the device showing this code…')
    try {
      const { spaceId } = await call<{ spaceId: string }>(
        'join.withCode',
        { code: digits },
        { timeoutMs: LINK_TIMEOUT_MS }
      )
      setSelectedSpace(spaceId)
      nav.reset('home')
    } catch (e) {
      setBusy(false)
      if (!(e instanceof ApiError && e.code === 'JOIN_CANCELLED')) setError(userMessage(e))
    }
  }

  const inputStyle = [
    s.input,
    { backgroundColor: theme.colors.paper, borderColor: theme.colors.borderStrong, color: theme.colors.text }
  ]

  return (
    <Screen>
      <Header
        title="Join a space"
        onBack={
          busy
            ? cancel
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
              <Text style={[s.progressText, { color: theme.colors.text }]}>Waiting for approval…</Text>
              <Text style={[s.note, { color: theme.colors.textMuted }]}>{progress}</Text>
              <Body>Approve this join on the other device when it asks.</Body>
              <Button kind="secondary" label="Cancel" onPress={cancel} />
            </View>
          ) : (
            <View style={s.stack}>
              <Body>Type the 8-digit code shown on the device that invited you to this space.</Body>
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
              <View style={[s.notice, { backgroundColor: theme.colors.paper2, borderColor: theme.colors.border }]}>
                <ScanLine size={20} strokeWidth={1.75} color={theme.colors.textMuted} />
                <Text style={[s.note, { color: theme.colors.textMuted }]}>
                  The person who invited you must have PeerNotes open and be online.
                </Text>
              </View>
              {error !== '' ? <Notice tone="danger" text={error} /> : null}
              <Button label="Join space" onPress={join} disabled={!ready} />
              <Button
                kind="link"
                label="Scan QR code"
                onPress={() => {
                  nav.push('scanQr', { space: true })
                }}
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
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    padding: spacing.md,
    borderWidth: 1,
    borderRadius: corner.card
  },
  note: { flexShrink: 1, fontSize: textSize.ui, lineHeight: 20 }
})
