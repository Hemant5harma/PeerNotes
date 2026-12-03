import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { call } from '../api'
import { useNav } from '../nav'
import { formatTime } from '../format'
import { errorMessages, userMessage } from '../labels'
import { useTheme } from '../theme'
import type { NoteVersion, Space } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type RevisionParams = {
  spaceId?: string
  noteId?: string
  versionId?: string
}

type VersionWithText = NoteVersion & { text: string }

export default function Revision() {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles()

  // Params are captured once at mount.
  const [params] = useState(() => (nav.current.params ?? {}) as RevisionParams)
  const spaceId = params.spaceId ?? ''
  const noteId = params.noteId ?? ''
  const versionId = params.versionId ?? ''

  const [version, setVersion] = useState<VersionWithText | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [writable, setWritable] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [v, spaces] = await Promise.all([
          call<VersionWithText>('notes.version', { spaceId, noteId, versionId }),
          call<Space[]>('spaces.list', {})
        ])
        if (cancelled) return
        setVersion(v)
        setWritable(spaces.find((s) => s.spaceId === spaceId)?.writable ?? false)
      } catch (e) {
        if (!cancelled) setError(userMessage(e))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [spaceId, noteId, versionId])

  const doRestore = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      await call('notes.restoreVersion', { spaceId, noteId, versionId })
      nav.pop()
      nav.pop()
    } catch (e) {
      setError(userMessage(e))
      setBusy(false)
    }
  }, [nav, spaceId, noteId, versionId])

  const restore = useCallback(() => {
    Alert.alert(
      'Restore this version?',
      'The note goes back to this version. Its current text is saved to history first, so you can undo this.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Restore',
          onPress: () => {
            void doRestore()
          }
        }
      ]
    )
  }, [doRestore])

  const copyAsNote = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      const r = await call<{ noteId: string; folderId: string }>('notes.copyVersionAsNote', {
        spaceId,
        noteId,
        versionId
      })
      nav.push('editor', { spaceId, noteId: r.noteId })
      setBusy(false)
    } catch (e) {
      setError(userMessage(e))
      setBusy(false)
    }
  }, [nav, spaceId, noteId, versionId])

  const heading = useMemo(() => {
    if (version === null) return ''
    if (version.kind === 'named' || version.kind === 'ai') return version.label ?? ''
    if (version.kind === 'restore') return 'Restore'
    return 'Auto'
  }, [version])

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        <TouchableOpacity
          onPress={() => {
            nav.pop()
          }}
          hitSlop={{ top: 10, bottom: 10, left: 4, right: 12 }}
        >
          <Text style={[styles.back, { color: theme.colors.primary }]}>‹ Back</Text>
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
          Version
        </Text>
      </View>

      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator size="small" color={theme.colors.primary} />
        </View>
      ) : (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
          {version !== null ? (
            <>
              <Text style={[styles.title, { color: theme.colors.text }]}>{heading}</Text>
              <Text style={[styles.meta, { color: theme.colors.textMuted }]}>
                {formatTime(version.createdAt)}
                {version.deviceName !== '' ? ` · ${version.deviceName}` : ''}
              </Text>
              <Text style={[styles.body, { color: theme.colors.text }]} selectable>
                {version.text}
              </Text>

              {writable ? (
                <>
                  <TouchableOpacity
                    style={[styles.primaryButton, { backgroundColor: theme.colors.primary }]}
                    onPress={restore}
                    disabled={busy}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                  >
                    {busy ? (
                      <ActivityIndicator size="small" color={theme.colors.onPrimary} />
                    ) : (
                      <Text style={[styles.buttonText, { color: theme.colors.onPrimary }]}>Restore this version</Text>
                    )}
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.secondaryButton, { borderColor: theme.colors.border }]}
                    onPress={() => {
                      void copyAsNote()
                    }}
                    disabled={busy}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                  >
                    <Text style={[styles.buttonText, { color: theme.colors.text }]}>Copy as new note</Text>
                  </TouchableOpacity>
                </>
              ) : null}

              {error !== '' ? <Text style={[styles.error, { color: theme.colors.danger }]}>{error}</Text> : null}
            </>
          ) : (
            <Text style={[styles.emptyState, { color: theme.colors.textMuted }]}>
              {error !== '' ? error : errorMessages.NOT_FOUND}
            </Text>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  )
}

function useStyles() {
  return useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1 },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingHorizontal: 16,
          paddingVertical: spacing.md,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        back: { fontSize: textSize.body, fontWeight: textWeight.semibold },
        headerTitle: { flex: 1, minWidth: 0, fontSize: textSize.body, fontWeight: textWeight.semibold },
        loading: { padding: 24, alignItems: 'center' },
        scroll: { flex: 1 },
        content: { padding: 16, paddingBottom: spacing.xxxl },
        title: { fontSize: textSize.title, fontWeight: textWeight.semibold, marginBottom: spacing.sm },
        meta: { fontSize: textSize.ui, marginBottom: 16 },
        body: { fontSize: textSize.body, lineHeight: 22, marginBottom: 24 },
        primaryButton: {
          borderRadius: corner.card,
          paddingVertical: spacing.lg,
          minHeight: 48,
          alignItems: 'center',
          justifyContent: 'center'
        },
        secondaryButton: {
          borderRadius: corner.card,
          borderWidth: 1,
          paddingVertical: spacing.lg,
          minHeight: 48,
          marginTop: 12,
          alignItems: 'center',
          justifyContent: 'center'
        },
        buttonText: { fontSize: textSize.body, fontWeight: textWeight.semibold },
        error: { fontSize: textSize.ui, marginTop: 12, textAlign: 'center' },
        emptyState: { paddingVertical: 32, textAlign: 'center', fontSize: textSize.ui }
      }),
    []
  )
}
