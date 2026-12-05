import React, { useState } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput } from 'react-native'

import { call } from '../api'
import { Button, Header, Notice, Screen } from '../account/ui'
import { userMessage } from '../labels'
import { useNav } from '../nav'
import { setSelectedSpace } from '../selectedSpace'
import { useTheme } from '../theme'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'

// Name entry for spaces.createShared. (Alert.prompt is iOS-only, so the "+"
// on the Spaces screen pushes here — same pattern as the v1 CreateNotebook.)

export default function CreateSpace() {
  const nav = useNav()
  const theme = useTheme()

  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function create() {
    const trimmed = name.trim()
    if (!trimmed || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await call<{ spaceId: string }>('spaces.createShared', { name: trimmed })
      // A new shared space becomes the selected one (mobile-remember-space).
      setSelectedSpace(res.spaceId)
      nav.pop()
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Screen>
      <Header title="New space" onBack={nav.pop} />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={[styles.label, { color: theme.colors.textMuted }]}>Space name</Text>
          <TextInput
            style={[
              styles.input,
              {
                backgroundColor: theme.colors.inputBg,
                borderColor: theme.colors.borderStrong,
                color: theme.colors.text
              }
            ]}
            value={name}
            onChangeText={setName}
            placeholder="Space name"
            placeholderTextColor={theme.colors.textMuted}
            maxLength={80}
            autoFocus
            accessibilityLabel="Space name"
          />
          {error ? <Notice tone="danger" text={error} /> : null}
          <Button label="Create" onPress={create} disabled={!name.trim()} busy={busy} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingHorizontal: spacing.lg, paddingVertical: spacing.xl, gap: spacing.lg },
  label: { fontSize: textSize.ui, fontWeight: textWeight.regular, marginBottom: -spacing.md },
  input: {
    minHeight: 50,
    borderWidth: 1,
    borderRadius: corner.control,
    paddingHorizontal: spacing.md,
    fontSize: textSize.body
  }
})
