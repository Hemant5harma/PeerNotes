import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { call } from '../api'
import { useNav, useBackHandler } from '../nav'
import { useTheme } from '../theme'
import { userMessage } from '../labels'
import type { Space } from '../types'
import { CalendarClock, ChevronLeft } from 'lucide-react-native'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
function todayName(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

export default function Today() {
  const nav = useNav()
  const theme = useTheme()
  const styles = useStyles(theme)
  const [space, setSpace] = useState<Space | null>(null)
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const name = todayName()

  useBackHandler(() => false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const list = await call<Space[]>('spaces.list', {})
        const selected =
          list.find((s) => s.kind === 'personal' && s.writable) ?? list.find((s) => s.writable) ?? list[0] ?? null
        if (!cancelled) setSpace(selected)
      } catch {
        // ignore
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const openToday = useCallback(async () => {
    if (space === null || creating) return
    setCreating(true)
    try {
      const spaceId = space.spaceId
      const r = await call<{ noteId: string }>('daily.open', { spaceId, date: name })
      nav.push('editor', { spaceId, noteId: r.noteId })
    } catch (e) {
      Alert.alert('Couldn’t open today’s note', userMessage(e))
    } finally {
      setCreating(false)
    }
  }, [creating, name, nav, space])

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: theme.colors.bg }]}>
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        <TouchableOpacity
          onPress={() => {
            nav.pop()
          }}
          hitSlop={{ top: 10, bottom: 10, left: 4, right: 12 }}
        >
          <ChevronLeft size={28} color={theme.colors.primary} strokeWidth={1.75} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
          Today
        </Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={[styles.card, { backgroundColor: theme.colors.bgElevated, borderColor: theme.colors.border }]}>
          <CalendarClock size={48} color={theme.colors.primary} strokeWidth={1.75} />
          <Text style={[styles.title, { color: theme.colors.text }]}>{name}</Text>
          <Text style={[styles.body, { color: theme.colors.textMuted }]}>Open (or create) your daily note.</Text>
          {space === null && !loading ? (
            <Text style={[styles.hint, { color: theme.colors.textHint }]}>No space available.</Text>
          ) : (
            <TouchableOpacity
              style={[styles.button, { backgroundColor: creating ? theme.colors.border : theme.colors.primary }]}
              onPress={() => {
                void openToday()
              }}
              disabled={creating || space === null}
              activeOpacity={0.85}
            >
              {creating ? (
                <ActivityIndicator size="small" color={theme.colors.onPrimary} />
              ) : (
                <Text style={[styles.buttonText, { color: theme.colors.onPrimary }]}>Open today’s note</Text>
              )}
            </TouchableOpacity>
          )}
        </View>
      </ScrollView>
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
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: spacing.md,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        headerTitle: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.body,
          fontWeight: textWeight.semibold,
          textAlign: 'center'
        },
        headerSpacer: {
          width: 36
        },
        content: {
          flexGrow: 1,
          justifyContent: 'center',
          padding: 24
        },
        card: {
          alignItems: 'center',
          gap: 12,
          padding: spacing.xxl,
          borderRadius: corner.dialog,
          borderWidth: StyleSheet.hairlineWidth
        },
        title: {
          fontSize: textSize.title,
          fontWeight: textWeight.semibold
        },
        body: {
          fontSize: textSize.body,
          textAlign: 'center'
        },
        hint: {
          fontSize: textSize.ui,
          textAlign: 'center'
        },
        button: {
          marginTop: 8,
          paddingVertical: 12,
          paddingHorizontal: 24,
          borderRadius: corner.card
        },
        buttonText: {
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        }
      }),
    [theme.colors.text]
  )
}
