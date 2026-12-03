// Shared compact note row (mobile redesign 8b), extracted from
// FolderNotes.tsx so Home and FolderNotes render identical rows: a 1-line
// title with the relative time on the right, a 1-line excerpt, an optional
// small muted folder name and an optional "edited by another device" dot.
// Keeps the swipe actions: drag right = pin/unpin (green reveal), drag
// left = delete (red reveal). The row always springs back to rest — the
// actions themselves fire through the parent's callbacks.
import React, { useEffect, useRef, useState } from 'react'
import { Animated, PanResponder, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Pin } from 'lucide-react-native'

import { call } from '../api'
import { formatRelativeTime, stripMarkdown } from '../format'
import { excerptKey, getExcerpt, setExcerpt as rememberExcerpt } from '../screenMemory'
import type { Theme } from '../theme'
import type { NoteSummary } from '../types'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
// Swipe distances: the row drags at most SWIPE_MAX and an action fires
// on release past SWIPE_TRIGGER.
const SWIPE_TRIGGER = 72
const SWIPE_MAX = 96

// The excerpt is cached in screenMemory keyed by noteId + updatedAt: a row
// remounting (App.tsx renders only the top route, so every screen unmounts
// under a pushed one) shows the cached text without re-fetching the full
// note; an edited note gets a new key, misses the cache and is fetched.
function useNoteExcerpt(note: NoteSummary, spaceId: string): string | null {
  const [excerpt, setExcerpt] = useState<string | null>(
    () => getExcerpt(excerptKey(note.noteId, note.updatedAt)) ?? null
  )
  useEffect(() => {
    let cancelled = false
    const key = excerptKey(note.noteId, note.updatedAt)
    const cached = getExcerpt(key)
    if (cached !== undefined) {
      // Cache hit: the note has not changed since the excerpt was stored.
      setExcerpt(cached)
      return
    }
    void (async () => {
      try {
        const full = await call<{ body?: string; text?: string }>('notes.get', { spaceId, noteId: note.noteId })
        const raw = full.body ?? full.text ?? ''
        const cleaned = stripMarkdown(raw, note.name || 'Untitled') || 'No text yet'
        rememberExcerpt(key, cleaned)
        if (!cancelled) setExcerpt(cleaned)
      } catch {
        if (!cancelled) setExcerpt(null)
      }
    })()
    return () => {
      cancelled = true
    }
    // The note object has a new identity on every list fetch — depend on the
    // values that decide whether the excerpt is stale instead.
  }, [spaceId, note.noteId, note.updatedAt])
  return excerpt
}

export interface NoteRowProps {
  note: NoteSummary
  spaceId: string
  /** false in read-only spaces: no swipe actions, no long-press. */
  interactive: boolean
  theme: Theme
  /** This device's writer id in the space; shows a dot when another device wrote the note. */
  selfId?: string | null
  /** Shown in small muted text under the excerpt (Home lists a whole space). */
  folderName?: string | null
  onOpen: () => void
  onTogglePin: () => void
  onDelete: () => void
  onLongPress: () => void
}

// Built on RN's core PanResponder (no gesture-handler/reanimated dependency).
// Vertical drags fall through to the parent list's scroll; only clearly
// horizontal drags claim the responder.
export function NoteRow({
  note,
  spaceId,
  interactive,
  theme,
  selfId = null,
  folderName = null,
  onOpen,
  onTogglePin,
  onDelete,
  onLongPress
}: NoteRowProps) {
  const styles = useStyles()
  const excerpt = useNoteExcerpt(note, spaceId)
  const translateX = useRef(new Animated.Value(0)).current
  const lastDx = useRef(0)

  // Stable refs so the PanResponder is created exactly once per row while
  // the callbacks stay fresh.
  const actionsRef = useRef({ interactive, onTogglePin, onDelete })
  actionsRef.current = { interactive, onTogglePin, onDelete }

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_e, g) =>
        actionsRef.current.interactive && Math.abs(g.dx) > 12 && Math.abs(g.dy) < 12,
      onPanResponderMove: (_e, g) => {
        let x = g.dx
        if (x > SWIPE_MAX) x = SWIPE_MAX
        if (x < -SWIPE_MAX) x = -SWIPE_MAX
        lastDx.current = x
        translateX.setValue(x)
      },
      onPanResponderRelease: () => {
        const x = lastDx.current
        lastDx.current = 0
        Animated.spring(translateX, { toValue: 0, friction: 8, tension: 40, useNativeDriver: true }).start()
        if (x > SWIPE_TRIGGER) actionsRef.current.onTogglePin()
        else if (x < -SWIPE_TRIGGER) actionsRef.current.onDelete()
      },
      onPanResponderTerminate: () => {
        lastDx.current = 0
        Animated.spring(translateX, { toValue: 0, friction: 8, tension: 40, useNativeDriver: true }).start()
      }
    })
  ).current

  const showDeviceDot = selfId !== null && note.updatedBy !== '' && note.updatedBy !== selfId
  const deviceColor = note.updatedBy ? (theme.colors.devices[note.updatedBy] ?? null) : null

  return (
    <View style={styles.swipeWrap}>
      <View style={[styles.revealAction, styles.pinReveal, { backgroundColor: theme.sync.green }]} pointerEvents="none">
        <Text style={styles.revealText}>{note.pinned ? 'Unpin' : 'Pin'}</Text>
      </View>
      <View
        style={[styles.revealAction, styles.deleteReveal, { backgroundColor: theme.colors.danger }]}
        pointerEvents="none"
      >
        <Text style={styles.revealText}>Delete</Text>
      </View>
      <Animated.View
        style={[styles.swipeRow, { backgroundColor: theme.colors.bg, transform: [{ translateX }] }]}
        {...panResponder.panHandlers}
      >
        <TouchableOpacity
          style={[styles.noteItem, { borderBottomColor: theme.colors.border }]}
          onPress={onOpen}
          onLongPress={interactive ? onLongPress : undefined}
          activeOpacity={0.7}
        >
          <View style={styles.noteTop}>
            {showDeviceDot && deviceColor !== null ? (
              <View style={[styles.deviceDot, { backgroundColor: deviceColor }]} />
            ) : null}
            <Text style={[styles.noteTitle, { color: theme.colors.text }]} numberOfLines={1} ellipsizeMode="tail">
              {note.name || 'Untitled'}
            </Text>
            {note.pinned ? <Pin size={14} color={theme.colors.textMuted} strokeWidth={2} /> : null}
            <Text style={[styles.noteTime, { color: theme.colors.textHint }]} numberOfLines={1}>
              {formatRelativeTime(note.updatedAt)}
            </Text>
          </View>
          <Text style={[styles.noteExcerpt, { color: theme.colors.textMuted }]} numberOfLines={1}>
            {excerpt === null ? ' ' : excerpt}
          </Text>
          {folderName !== null ? (
            <Text style={[styles.noteFolder, { color: theme.colors.textHint }]} numberOfLines={1}>
              {folderName}
            </Text>
          ) : null}
        </TouchableOpacity>
      </Animated.View>
    </View>
  )
}

function useStyles() {
  return React.useMemo(
    () =>
      StyleSheet.create({
        swipeWrap: {
          position: 'relative',
          overflow: 'hidden'
        },
        revealAction: {
          position: 'absolute',
          top: 0,
          bottom: 0,
          width: 80,
          justifyContent: 'center'
        },
        pinReveal: {
          left: 0,
          alignItems: 'flex-start',
          paddingLeft: 16
        },
        deleteReveal: {
          right: 0,
          alignItems: 'flex-end',
          paddingRight: 16
        },
        revealText: {
          color: 'white',
          fontSize: textSize.ui,
          fontWeight: textWeight.semibold
        },
        swipeRow: {
          // The row's opaque background comes from the inline theme style so
          // the reveals stay hidden until the row is dragged.
        },
        noteItem: {
          paddingHorizontal: 16,
          paddingVertical: spacing.md,
          borderBottomWidth: StyleSheet.hairlineWidth,
          gap: 2
        },
        noteTop: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8
        },
        deviceDot: {
          width: 8,
          height: 8,
          borderRadius: corner.control
        },
        noteTitle: {
          flex: 1,
          minWidth: 0,
          fontSize: textSize.body,
          fontWeight: textWeight.semibold
        },
        noteExcerpt: {
          fontSize: textSize.ui,
          lineHeight: 18
        },
        noteTime: {
          fontSize: textSize.small,
          flexShrink: 0
        },
        noteFolder: {
          fontSize: textSize.small
        }
      }),
    []
  )
}
