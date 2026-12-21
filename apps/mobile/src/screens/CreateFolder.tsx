import React, { useCallback, useEffect, useState } from 'react'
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
import { X } from 'lucide-react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { call } from '../api'
import { canWrite } from '../canWrite'
import { spaceAccessMessage } from '@peernotes/shared/space-access'
import { userMessage } from '../labels'
import { useLiveRefresh } from '../hooks/useLiveRefresh'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import type { Space } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type CreateFolderProps = Record<string, unknown>

type CreateFolderParams = {
  spaceId?: string
  folderId?: string
  name?: string
}

function validateFolderName(name: string): string | null {
  if (name.length < 1 || name.length > 200) return 'Use between 1 and 200 characters.'
  if (/[\/\\:*?"<>|\u0000-\u001f\u007f]/.test(name))
    return 'Names cannot contain / \\ : * ? " < > | or control characters.'
  return null
}

// Name entry for folders.create (root level). The Folders screen passes
// spaceId — plus an existing folderId + name to rename it (folders.update).

export default function CreateFolder(_props: CreateFolderProps) {
  void _props // Route data comes from the navigation context.
  const nav = useNav()
  const theme = useTheme()

  const [params] = useState(() => (nav.current.params ?? {}) as CreateFolderParams)
  const spaceId = params.spaceId ?? ''
  // Rename mode: the Folders screen passes the existing folderId and name.
  const folderId = params.folderId ?? ''
  const initialName = params.name ?? ''
  const renaming = folderId !== ''

  const [name, setName] = useState(initialName)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [currentSpace, setCurrentSpace] = useState<Space | null>(null)
  const writable = canWrite(currentSpace)
  const trimmed = name.trim()
  const validationError = validateFolderName(trimmed)

  const fetchPermission = useCallback(async () => {
    try {
      const spaces = await call<Space[]>('spaces.list', {})
      setCurrentSpace(spaces.find((s) => s.spaceId === spaceId) ?? null)
    } catch {
      setCurrentSpace(null)
    }
  }, [spaceId])
  useEffect(() => {
    void fetchPermission()
  }, [fetchPermission])
  useLiveRefresh(
    () => {
      void fetchPermission()
    },
    { spaceId }
  )

  async function submit() {
    if (validationError || !writable || busy || spaceId === '') return
    setBusy(true)
    setError(null)
    try {
      if (renaming) {
        await call('folders.update', { spaceId, folderId, name: trimmed })
      } else {
        await call('folders.create', { spaceId, name: trimmed })
      }
      nav.pop()
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.paper }]}>
      <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
          <TouchableOpacity
            style={styles.close}
            onPress={nav.pop}
            accessibilityRole="button"
            accessibilityLabel="Cancel"
          >
            <X size={20} color={theme.colors.text} strokeWidth={1.75} />
          </TouchableOpacity>
          <Text
            accessibilityRole="header"
            style={[styles.headerTitle, { color: theme.colors.text }]}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            {renaming ? 'Rename folder' : 'New folder'}
          </Text>
        </View>

        <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={[styles.label, { color: theme.colors.textMuted }]}>Folder name</Text>
          <TextInput
            style={[
              styles.input,
              {
                backgroundColor: theme.colors.paper2,
                borderColor: theme.colors.borderStrong,
                color: theme.colors.text
              }
            ]}
            accessibilityLabel="Folder name"
            value={name}
            onChangeText={(value) => {
              setName(value)
              setError(null)
            }}
            placeholder="Folder name"
            placeholderTextColor={theme.colors.textMuted}
            editable={writable && !busy}
            autoFocus
          />

          {(name !== '' && validationError) || error ? (
            <Text accessibilityRole="alert" style={[styles.error, { color: theme.colors.danger }]}>
              {(name !== '' && validationError) || error}
            </Text>
          ) : null}

          {currentSpace && !writable ? (
            <Text style={[styles.error, { color: theme.colors.textMuted }]} accessibilityLiveRegion="polite">
              {spaceAccessMessage(currentSpace.access)}
            </Text>
          ) : null}

          {writable ? (
            <TouchableOpacity
              style={[
                styles.button,
                { backgroundColor: busy || validationError ? theme.colors.border : theme.colors.accent }
              ]}
              accessibilityRole="button"
              accessibilityLabel={renaming ? 'Save' : 'Create'}
              onPress={submit}
              disabled={busy || validationError !== null}
            >
              <Text
                style={[
                  styles.buttonText,
                  { color: busy || validationError ? theme.colors.textMuted : theme.colors.onAccent }
                ]}
              >
                {renaming ? 'Save' : 'Create'}
              </Text>
            </TouchableOpacity>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  keyboard: { flex: 1 },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.xs,
    borderBottomWidth: 1
  },
  close: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { flex: 1, fontSize: textSize.title, fontWeight: textWeight.semibold },
  scroll: { flex: 1 },
  content: { paddingHorizontal: spacing.lg, paddingVertical: spacing.xl },
  label: { fontSize: textSize.ui, fontWeight: textWeight.semibold, marginBottom: spacing.xs },
  input: {
    minHeight: 50,
    borderWidth: 1,
    borderRadius: corner.control,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: textSize.body,
    marginBottom: spacing.lg
  },
  error: { fontSize: textSize.ui, marginBottom: spacing.lg, lineHeight: 20 },
  button: {
    minHeight: 48,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: corner.control,
    alignItems: 'center',
    justifyContent: 'center'
  },
  buttonText: { fontSize: textSize.body, fontWeight: textWeight.semibold }
})
