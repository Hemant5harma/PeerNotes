import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { CalendarDays, ChevronLeft, ChevronRight, LockKeyhole, Menu } from 'lucide-react-native'

import { call } from '../api'
import { userMessage } from '../labels'
import { useBackHandler, useNav } from '../nav'
import { getTodayDate, setTodayDate } from '../screenMemory'
import { useTheme } from '../theme'
import { radii, space, type, weight } from '../theme/tokens'
import type { Folder, NoteSummary, Space } from '../types'

function dateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return date.getFullYear() + '-' + month + '-' + day
}

export default function Today() {
  const nav = useNav()
  const { colors } = useTheme()
  const route = nav.current
  const activeRoute = useRef<typeof route | null>(route)
  const [date, setDate] = useState(() => getTodayDate(route))
  const [daily, setDaily] = useState<{ space: Space; notes: NoteSummary[] } | null>(null)
  const [loading, setLoading] = useState(true)
  const [opening, setOpening] = useState(false)
  const openInFlight = useRef(false)
  const name = dateKey(date)
  const today = name === dateKey(new Date())
  const note = daily?.notes.find((item) => item.name === name)
  const canOpen = Boolean(daily && (daily.space.writable || note))

  useBackHandler(() => false)

  useEffect(() => {
    activeRoute.current = route
    return () => {
      activeRoute.current = null
    }
  }, [route])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const list = await call<Space[]>('spaces.list', {})
        const selected =
          list.find((item) => item.kind === 'personal' && item.writable) ??
          list.find((item) => item.writable) ??
          list[0]
        if (!selected || cancelled) return
        setDaily({ space: selected, notes: [] })
        const spaceId = selected.spaceId
        const folders = await call<Folder[]>('folders.list', { spaceId })
        if (cancelled) return
        const dailyFolder = folders
          .filter((folder) => !folder.deleted && folder.parentId == null && folder.name === 'Daily')
          .sort((a, b) => a.folderId.localeCompare(b.folderId))[0]
        if (!dailyFolder) return
        const items = await call<NoteSummary[]>('notes.list', { spaceId, folderId: dailyFolder.folderId })
        if (!cancelled) {
          setDaily({
            space: selected,
            notes: items.filter((item) => !item.deleted && item.folderId === dailyFolder.folderId)
          })
        }
      } catch {
        // A missing preview still allows opening the daily note.
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const openDay = useCallback(async () => {
    if (!daily || !canOpen || openInFlight.current) return
    openInFlight.current = true
    setOpening(true)
    try {
      const spaceId = daily.space.spaceId
      const { noteId } = await call<{ noteId: string }>('daily.open', { spaceId, date: name })
      if (activeRoute.current === route) await nav.push('editor', { spaceId, noteId })
    } catch (e) {
      Alert.alert(today ? 'Couldn’t open today’s note' : 'Couldn’t open the daily note', userMessage(e))
    } finally {
      openInFlight.current = false
      setOpening(false)
    }
  }, [canOpen, daily, name, nav, route, today])

  function chooseDate(value: Date) {
    setTodayDate(route, value)
    setDate(value)
  }

  function stepDay(amount: number) {
    chooseDate(new Date(date.getFullYear(), date.getMonth(), date.getDate() + amount))
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: colors.paper }]}>
      <View style={[styles.header, { borderColor: colors.border }]}>
        <TouchableOpacity
          style={styles.iconButton}
          onPress={() => void nav.reset('home', { openLibrary: true })}
          accessibilityRole="button"
          accessibilityLabel="Open Library"
        >
          <Menu size={20} color={colors.text} strokeWidth={1.75} />
        </TouchableOpacity>
        <Text accessibilityRole="header" style={[styles.headerTitle, { color: colors.text }]}>
          Today
        </Text>
        <TouchableOpacity
          style={styles.iconButton}
          onPress={() => chooseDate(new Date())}
          accessibilityRole="button"
          accessibilityLabel="Return to today"
        >
          <CalendarDays size={20} color={colors.text} strokeWidth={1.75} />
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <View style={[styles.dateStep, { borderColor: colors.border }]}>
          <TouchableOpacity
            style={styles.iconButton}
            onPress={() => stepDay(-1)}
            accessibilityRole="button"
            accessibilityLabel="Previous day"
          >
            <ChevronLeft size={20} color={colors.text} strokeWidth={1.75} />
          </TouchableOpacity>
          <Text accessibilityLiveRegion="polite" style={[styles.month, { color: colors.text }]}>
            {date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
          </Text>
          <TouchableOpacity
            style={styles.iconButton}
            onPress={() => stepDay(1)}
            accessibilityRole="button"
            accessibilityLabel="Next day"
          >
            <ChevronRight size={20} color={colors.text} strokeWidth={1.75} />
          </TouchableOpacity>
        </View>

        <View style={styles.daily}>
          {daily ? (
            <View style={styles.path}>
              {daily.space.kind === 'personal' || !daily.space.writable ? (
                <LockKeyhole size={20} color={colors.textMuted} strokeWidth={1.75} />
              ) : null}
              <Text style={[styles.pathText, { color: colors.textMuted }]}>{daily.space.name} › Daily</Text>
            </View>
          ) : null}
          <Text accessibilityRole="header" style={[styles.day, { color: colors.text }]}>
            {date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
          </Text>
          {canOpen ? (
            <TouchableOpacity
              style={styles.open}
              accessibilityRole="button"
              accessibilityLabel={today ? 'Open today’s note' : 'Open daily note'}
              accessibilityState={{ disabled: opening, busy: opening }}
              onPress={() => void openDay()}
              disabled={opening}
            >
              {opening ? (
                <ActivityIndicator color={colors.accent} />
              ) : (
                <Text style={[styles.preview, { color: note?.excerpt ? colors.text : colors.textMuted }]}>
                  {note?.excerpt || (daily?.space.writable ? 'Start writing…' : 'Open daily note')}
                </Text>
              )}
            </TouchableOpacity>
          ) : loading ? (
            <ActivityIndicator accessibilityLabel="Loading daily note" color={colors.accent} />
          ) : daily ? (
            <Text style={[styles.pathText, { color: colors.textMuted }]}>No daily note in this read-only space.</Text>
          ) : (
            <Text style={[styles.pathText, { color: colors.textMuted }]}>No space available.</Text>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.xs,
    borderBottomWidth: 1
  },
  iconButton: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { flex: 1, fontSize: type.title, fontWeight: weight.semibold },
  content: { paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.xxl },
  dateStep: { borderWidth: 1, borderRadius: radii.control, flexDirection: 'row', alignItems: 'center' },
  month: { flex: 1, textAlign: 'center', fontSize: type.body, fontWeight: weight.semibold },
  daily: { marginTop: space.xxl, gap: space.sm },
  path: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  pathText: { flexShrink: 1, fontSize: type.ui },
  day: { fontSize: type.display, fontWeight: weight.semibold },
  open: { minHeight: 48, paddingVertical: space.sm, justifyContent: 'center' },
  preview: { fontSize: type.body, lineHeight: 24 }
})
