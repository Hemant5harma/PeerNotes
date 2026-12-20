import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import * as Clipboard from 'expo-clipboard'

import { backend, ApiError, call } from '../api'
import { isOnboarded, markOnboarded, type AccountStatus } from '../account'
import { useNav } from '../nav'
import { loadSelectedSpace } from '../selectedSpace'
import { getStorageDir } from '../storage'
import { useTheme } from '../theme'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
type StartingProps = Record<string, unknown>

function formatError(err: unknown): string {
  if (err instanceof ApiError) return `${err.code}: ${err.message}`
  if (err instanceof Error) return err.message
  return String(err)
}

export default function Starting(_props: StartingProps) {
  void _props // Route data comes from the navigation context.
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles(theme)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [unhealthy, setUnhealthy] = useState(false)
  const [retrying, setRetrying] = useState(false)

  const bootstrap = useCallback(async () => {
    setLoading(true)
    setError(null)
    setUnhealthy(false)
    try {
      // Read the remembered space while app.init opens the engine so Home
      // can show the right space immediately.
      await Promise.all([backend.start(getStorageDir()), loadSelectedSpace()])
      // The account read checks that the engine is responsive and selects the route.
      const account = await call<AccountStatus>('account.status', {})
      if (account.account.state !== 'ready') {
        nav.reset('onboarding', { step: 'waiting' })
      } else if (account.displayName === '' && !(await isOnboarded())) {
        nav.reset('onboarding')
      } else {
        nav.reset('home')
        if (account.displayName !== '') void markOnboarded()
      }
    } catch (err) {
      setError("PeerNotes couldn't start its sync engine.\n" + formatError(err))
    } finally {
      setLoading(false)
    }
  }, [nav])

  useEffect(() => {
    void bootstrap()
  }, [bootstrap])

  useEffect(() => {
    const offUnhealthy = backend.on('backend-unhealthy', () => setUnhealthy(true))
    const offRecovered = backend.on('backend-recovered', () => setUnhealthy(false))
    return () => {
      offUnhealthy()
      offRecovered()
    }
  }, [])

  const restart = useCallback(async () => {
    if (retrying) return
    setRetrying(true)
    setLoading(true)
    try {
      await backend.restart()
      setUnhealthy(false)
      await bootstrap()
    } catch (err) {
      setError("PeerNotes couldn't restart its sync engine.\n" + formatError(err))
    } finally {
      setRetrying(false)
      setLoading(false)
    }
  }, [retrying, bootstrap])

  const copyError = useCallback(async () => {
    try {
      await Clipboard.setStringAsync(error ?? 'Unknown error')
    } catch {
      // ignore
    }
  }, [error])

  if (loading) {
    return (
      <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
          <Text style={[styles.body, { color: theme.colors.textMuted, marginTop: 16 }]}>Starting PeerNotes…</Text>
        </View>
      </SafeAreaView>
    )
  }

  const [title, ...details] = (error ?? '').split('\n')

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      {unhealthy && (
        <View style={[styles.banner, { backgroundColor: theme.sync.red + '1a' }]}>
          <Text
            style={[styles.bannerText, { color: theme.sync.red, flex: 1, minWidth: 0 }]}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            PeerNotes isn’t responding
          </Text>
          <TouchableOpacity
            style={[styles.button, { backgroundColor: theme.colors.primary }]}
            onPress={restart}
            disabled={retrying}
            accessibilityRole="button"
            accessibilityLabel="Restart"
            accessibilityState={{ disabled: retrying, busy: retrying }}
          >
            <Text style={styles.buttonText}>Restart</Text>
          </TouchableOpacity>
        </View>
      )}

      <View style={styles.inner}>
        <Text style={[styles.title, { color: theme.colors.text }]}>{title}</Text>
        {details.length > 0 && (
          <Text style={[styles.body, { color: theme.colors.textMuted }]}>{details.join('\n')}</Text>
        )}
        <View style={styles.row}>
          <TouchableOpacity
            style={[styles.button, { backgroundColor: theme.colors.primary }]}
            onPress={restart}
            disabled={retrying}
            accessibilityRole="button"
            accessibilityLabel="Restart"
            accessibilityState={{ disabled: retrying, busy: retrying }}
          >
            <Text style={styles.buttonText}>Restart</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.button, styles.secondaryButton, { borderColor: theme.colors.border }]}
            onPress={copyError}
            accessibilityRole="button"
            accessibilityLabel="Copy error"
          >
            <Text style={[styles.buttonText, { color: theme.colors.text }]}>Copy error</Text>
          </TouchableOpacity>
        </View>
      </View>
    </SafeAreaView>
  )
}

function useStyles(theme: { colors: { onAccent: string } }) {
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1
        },
        center: {
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center'
        },
        inner: {
          flex: 1,
          justifyContent: 'center',
          padding: 24
        },
        title: {
          fontSize: textSize.title,
          fontWeight: textWeight.semibold,
          textAlign: 'center',
          marginBottom: 12
        },
        body: {
          fontSize: textSize.body,
          lineHeight: 22,
          textAlign: 'center'
        },
        banner: {
          marginHorizontal: 16,
          marginTop: 8,
          padding: 12,
          borderRadius: corner.card,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between'
        },
        bannerText: {
          fontSize: textSize.ui,
          fontWeight: textWeight.semibold
        },
        row: {
          flexDirection: 'row',
          justifyContent: 'center',
          marginTop: 24,
          gap: 12
        },
        button: {
          minWidth: 48,
          minHeight: 48,
          justifyContent: 'center',
          paddingVertical: 12,
          paddingHorizontal: spacing.lg,
          borderRadius: corner.card
        },
        secondaryButton: {
          backgroundColor: 'transparent',
          borderWidth: 1
        },
        buttonText: {
          color: theme.colors.onAccent,
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        }
      }),
    [theme.colors.onAccent]
  )
}
