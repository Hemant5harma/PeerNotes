import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { ArrowLeft } from 'lucide-react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import { call } from '../api'
import { canWrite } from '../canWrite'
import { useLiveRefresh } from '../hooks/useLiveRefresh'
import { spaceAccessMessage } from '@peernotes/shared/space-access'
import { formatTime } from '../format'
import { errorMessages, userMessage } from '../labels'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import { radii, space, type, weight } from '../theme/tokens'
import type { Note, NoteVersion, Space } from '../types'
import { versionLabel, VersionDevice } from './History'
import { InkBook, isHandwritten, inkSvg } from '@peernotes/shared/ink'
import { SvgXml } from 'react-native-svg'

type RevisionParams = { spaceId?: string; noteId?: string; versionId?: string }
type VersionWithText = NoteVersion & { text: string }

function compare(before: string, after: string) {
  const a = before.match(/\S+\s*|\s+/g) ?? []
  const b = after.match(/\S+\s*|\s+/g) ?? []
  let start = 0
  let end = 0
  const shared = Math.min(a.length, b.length)
  while (start < shared && a[start] === b[start]) start++
  if (start === a.length && start === b.length) return null
  while (end < shared - start && a[a.length - end - 1] === b[b.length - end - 1]) end++

  const left =
    (start > 8 ? '…' : '') +
    a
      .slice(Math.max(0, start - 8), start)
      .join('')
      .slice(-180)
  const right = end
    ? a
        .slice(a.length - end, a.length - end + Math.min(end, 8))
        .join('')
        .slice(0, 180)
    : ''
  const row = (words: string[]) => {
    const changed = words.slice(start, Math.min(words.length - end, start + 48)).join('')
    const shortened = changed.length > 640 || words.length - end > start + 48
    return {
      left,
      change: changed.slice(0, 640).trimEnd(),
      right: shortened ? '…' : changed.slice(changed.trimEnd().length) + right + (end > 8 ? '…' : '')
    }
  }
  return { before: row(a), after: row(b) }
}

export default function Revision() {
  const nav = useNav()
  const { colors } = useTheme()
  const [params] = useState(() => (nav.current.params ?? {}) as RevisionParams)
  const { spaceId = '', noteId = '', versionId = '' } = params
  const [version, setVersion] = useState<VersionWithText | null>(null)
  const [current, setCurrent] = useState<Note | null>(null)
  const [comparisonLoading, setComparisonLoading] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [currentSpace, setCurrentSpace] = useState<Space | null>(null)
  const [accessRefresh, setAccessRefresh] = useState(0)
  const writable = canWrite(currentSpace)
  const [expanded, setExpanded] = useState(false)
  const inFlight = useRef(false)

  useEffect(() => {
    let cancelled = false
    void call<VersionWithText>('notes.version', { spaceId, noteId, versionId })
      .then((item) => {
        if (!cancelled) setVersion(item)
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(userMessage(e))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    void call<Note>('notes.get', { spaceId, noteId })
      .then((note) => {
        if (!cancelled) setCurrent(note)
      })
      .catch(() => {
        // The snapshot is still available when the current note cannot be read.
      })
      .finally(() => {
        if (!cancelled) setComparisonLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [spaceId, noteId, versionId])

  useEffect(() => {
    let cancelled = false
    void call<Space[]>('spaces.list', {})
      .then((spaces) => {
        const item = spaces.find((entry) => entry.spaceId === spaceId)
        if (!cancelled) setCurrentSpace(item ?? null)
      })
      .catch(() => {
        if (!cancelled) setCurrentSpace(null)
      })
    return () => {
      cancelled = true
    }
  }, [spaceId, accessRefresh])
  useLiveRefresh(() => setAccessRefresh((n) => n + 1), { spaceId })

  const act = useCallback(
    async (action: 'copy' | 'restore') => {
      if (!writable || inFlight.current) return
      inFlight.current = true
      setBusy(true)
      setError('')
      try {
        if (action === 'restore') {
          await call('notes.restoreVersion', { spaceId, noteId, versionId })
          await nav.pop()
          if (nav.stack.at(-2)?.name === 'history') await nav.pop()
        } else {
          const result = await call<{ noteId: string }>('notes.copyVersionAsNote', { spaceId, noteId, versionId })
          nav.push('editor', { spaceId, noteId: result.noteId })
        }
      } catch (e) {
        setError(userMessage(e))
      } finally {
        inFlight.current = false
        setBusy(false)
      }
    },
    [nav, noteId, spaceId, versionId, writable]
  )

  function restore() {
    Alert.alert(
      'Restore this version?',
      'The note goes back to this version. Its current text is saved to history first, so you can undo this.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Restore', onPress: () => void act('restore') }
      ]
    )
  }

  const previews = useMemo(() => {
    if (!version || !isHandwritten(version.text)) return null
    try {
      return new InkBook(version.text).visible.map((page) => inkSvg(page))
    } catch {
      return []
    }
  }, [version])
  const diff = useMemo(
    () => (!previews && version && current ? compare(version.text, current.body) : null),
    [current, version, previews]
  )

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, { backgroundColor: colors.paper }]}>
      <View style={[styles.header, { borderColor: colors.border }]}>
        <TouchableOpacity style={styles.back} accessibilityRole="button" accessibilityLabel="Back" onPress={nav.pop}>
          <ArrowLeft size={20} color={colors.text} strokeWidth={1.75} />
        </TouchableOpacity>
        <Text accessibilityRole="header" style={[styles.headerTitle, { color: colors.text }]}>
          Version
        </Text>
      </View>

      {loading ? (
        <ActivityIndicator accessibilityLabel="Loading version" style={styles.state} color={colors.accent} />
      ) : (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
          {version ? (
            <>
              <View style={styles.heading}>
                <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
                  {current?.name || 'Untitled'}
                </Text>
                <Text style={[styles.summary, { color: colors.text }]}>
                  {versionLabel(version)} · {formatTime(version.createdAt)}
                </Text>
                <VersionDevice version={version} />
              </View>
              {previews ? (
                previews.length ? (
                  previews.map((xml, i) => <SvgXml key={i} xml={xml} height={360} width="100%" />)
                ) : (
                  <Text style={{ color: colors.textMuted }}>No pages to preview</Text>
                )
              ) : (
                <>
                  <Text accessibilityRole="header" style={[styles.headerTitle, { color: colors.text }]}>
                    Changes to the current version
                  </Text>
                  {comparisonLoading ? (
                    <ActivityIndicator accessibilityLabel="Loading comparison" color={colors.accent} />
                  ) : diff ? (
                    <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.paper2 }]}>
                      {[
                        {
                          change: diff.before,
                          title: 'Before',
                          action: 'Removed',
                          tint: colors.danger,
                          decoration: 'line-through'
                        },
                        {
                          change: diff.after,
                          title: 'After',
                          action: 'Added',
                          tint: colors.success,
                          decoration: 'underline'
                        }
                      ].map(({ change, title, action, tint, decoration }, index) => (
                        <View
                          key={title}
                          style={[styles.diffRow, index === 1 && { borderTopWidth: 1, borderColor: colors.border }]}
                        >
                          <Text style={[styles.diffLabel, { color: colors.textMuted }]}>
                            {title}
                            {change.change ? ' · ' + action : ''}
                          </Text>
                          <Text style={[styles.body, { color: colors.text }]}>
                            {change.left}
                            <Text
                              style={{ color: tint, textDecorationLine: decoration as 'line-through' | 'underline' }}
                            >
                              {change.change}
                            </Text>
                            {change.right}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : (
                    <Text style={[styles.secondary, { color: colors.textMuted }]}>
                      {current ? 'No text changes.' : 'The current version is unavailable.'}
                    </Text>
                  )}
                  <TouchableOpacity
                    style={styles.toggle}
                    accessibilityRole="button"
                    accessibilityLabel={expanded ? 'Hide full version' : 'Show full version'}
                    accessibilityState={{ expanded }}
                    onPress={() => setExpanded(!expanded)}
                  >
                    <Text style={[styles.buttonText, { color: colors.accent }]}>
                      {expanded ? 'Hide full version' : 'Show full version'}
                    </Text>
                  </TouchableOpacity>
                  {expanded ? (
                    <Text selectable style={[styles.body, { color: colors.text }]}>
                      {version.text}
                    </Text>
                  ) : null}
                </>
              )}
              {error ? (
                <Text accessibilityRole="alert" style={[styles.secondary, { color: colors.danger }]}>
                  {error}
                </Text>
              ) : null}
            </>
          ) : (
            <Text accessibilityRole="alert" style={[styles.state, styles.secondary, { color: colors.textMuted }]}>
              {error || errorMessages.NOT_FOUND}
            </Text>
          )}
        </ScrollView>
      )}

      {version && currentSpace && !writable ? (
        <Text style={[styles.state, styles.secondary, { color: colors.textMuted }]} accessibilityLiveRegion="polite">
          {spaceAccessMessage(currentSpace.access)}
        </Text>
      ) : null}
      {version && writable ? (
        <View style={[styles.footer, { borderColor: colors.border }]}>
          <TouchableOpacity
            style={styles.button}
            accessibilityRole="button"
            accessibilityLabel="Copy as new note"
            onPress={() => void act('copy')}
            disabled={busy}
          >
            <Text style={[styles.buttonText, { color: colors.accent }]}>Copy as new note</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.button, { backgroundColor: colors.accent }]}
            accessibilityRole="button"
            accessibilityLabel="Restore this version"
            onPress={restore}
            disabled={busy}
          >
            {busy ? (
              <ActivityIndicator color={colors.onAccent} />
            ) : (
              <Text style={[styles.buttonText, { color: colors.onAccent }]}>Restore this version</Text>
            )}
          </TouchableOpacity>
        </View>
      ) : null}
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
  back: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { flexShrink: 1, fontSize: type.title, fontWeight: weight.semibold },
  state: { padding: space.xl, textAlign: 'center' },
  scroll: { flex: 1 },
  content: { padding: space.lg, gap: space.sm },
  heading: { gap: space.xs, marginBottom: space.xl },
  title: { fontSize: type.display, fontWeight: weight.semibold, marginBottom: space.xs },
  summary: { fontSize: type.body, fontWeight: weight.semibold },
  card: { borderWidth: 1, borderRadius: radii.card, overflow: 'hidden' },
  diffRow: { padding: space.md, gap: space.xs },
  diffLabel: { fontSize: type.ui, fontWeight: weight.semibold },
  body: { fontSize: type.body, lineHeight: 22 },
  secondary: { fontSize: type.ui },
  toggle: { alignSelf: 'flex-start', minWidth: 48, minHeight: 48, justifyContent: 'center' },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: space.sm,
    borderTopWidth: 1,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm
  },
  button: {
    minWidth: 48,
    minHeight: 48,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: radii.control
  },
  buttonText: { fontSize: type.ui, fontWeight: weight.semibold, textAlign: 'center' }
})
