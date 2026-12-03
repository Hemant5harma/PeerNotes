import React, { useMemo, useState } from 'react'
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { call } from '../api'
import { userMessage } from '../labels'
import { useNav } from '../nav'
import { setSelectedSpace } from '../selectedSpace'
import { useTheme } from '../theme'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type CreateSpaceProps = Record<string, unknown>

// Name entry for spaces.createShared. (Alert.prompt is iOS-only, so the "+"
// on the Spaces screen pushes here — same pattern as the v1 CreateNotebook.)

export default function CreateSpace(_props: CreateSpaceProps) {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles(theme)

  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function create() {
    const trimmed = name.trim()
    if (!trimmed) return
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
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
          <TouchableOpacity onPress={nav.pop}>
            <Text style={[styles.cancelText, { color: theme.colors.primary }]}>Cancel</Text>
          </TouchableOpacity>
          <Text style={[styles.headerTitle, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
            New space
          </Text>
          <View style={styles.headerSpacer} />
        </View>

        <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={[styles.label, { color: theme.colors.textMuted }]}>Space name</Text>
          <TextInput
            style={[
              styles.input,
              {
                backgroundColor: theme.colors.inputBg,
                borderColor: theme.colors.border,
                color: theme.colors.text
              }
            ]}
            value={name}
            onChangeText={setName}
            placeholder="Space name"
            placeholderTextColor={theme.colors.textMuted}
            maxLength={80}
            autoFocus
          />

          {error && <Text style={[styles.error, { color: theme.colors.danger }]}>{error}</Text>}

          <TouchableOpacity
            style={[
              styles.button,
              { backgroundColor: busy || !name.trim() ? theme.colors.border : theme.colors.primary }
            ]}
            onPress={create}
            disabled={busy || !name.trim()}
          >
            <Text style={styles.buttonText}>Create</Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

function useStyles(theme: { colors: { text: string } }) {
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1
        },
        keyboard: {
          flex: 1
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        cancelText: {
          fontSize: textSize.body
        },
        headerTitle: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.body,
          fontWeight: textWeight.semibold,
          textAlign: 'center'
        },
        headerSpacer: {
          width: 50
        },
        scroll: {
          flex: 1
        },
        content: {
          padding: 24
        },
        label: {
          fontSize: textSize.ui,
          fontWeight: textWeight.semibold,
          marginBottom: spacing.sm
        },
        input: {
          height: 48,
          borderWidth: 1,
          borderRadius: corner.card,
          paddingHorizontal: 12,
          fontSize: textSize.body,
          marginBottom: 16
        },
        error: {
          fontSize: textSize.ui,
          marginBottom: 16,
          lineHeight: 20
        },
        button: {
          paddingVertical: spacing.lg,
          borderRadius: corner.card,
          alignItems: 'center',
          justifyContent: 'center'
        },
        buttonText: {
          color: 'white',
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        }
      }),
    [theme.colors.text]
  )
}
