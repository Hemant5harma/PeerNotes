import React, { useMemo, useRef } from 'react'
import { Animated, PanResponder, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Check, Pin, MoreVertical, PenTool } from 'lucide-react-native'
import { deviceColorIds } from '@peernotes/shared/palette'

import { formatRelativeTime } from '../format'
import type { Theme } from '../theme'
import type { NoteSummary } from '../types'
import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'

const SWIPE_TRIGGER = 72
const SWIPE_MAX = 96

export interface NoteRowProps {
  note: NoteSummary
  /** Read-only rows still open, with no mutation actions. */
  interactive: boolean
  theme: Theme
  selfId?: string | null
  folderName?: string | null
  writerName?: string | null
  compact?: boolean
  checked?: boolean
  onOpen: (note: NoteSummary) => void
  onTogglePin: (note: NoteSummary) => void
  onDelete: (note: NoteSummary) => void
  onLongPress: (note: NoteSummary) => void
}

function writerColor(theme: Theme, writer: string) {
  let hash = 0
  for (const c of writer) hash = (Math.imul(31, hash) + c.charCodeAt(0)) | 0
  return theme.colors.devices[writer] ?? theme.colors.devices[deviceColorIds[Math.abs(hash) % deviceColorIds.length]]
}

export function NoteRow({
  note,
  interactive,
  theme,
  selfId = null,
  folderName = null,
  writerName = null,
  compact = false,
  checked,
  onOpen,
  onTogglePin,
  onDelete,
  onLongPress
}: NoteRowProps) {
  const selecting = checked !== undefined
  const canManage = interactive && !selecting
  const translateX = useMemo(() => new Animated.Value(0), [])
  const lastDx = useRef(0)
  const actions = useRef({ interactive: canManage, note, onTogglePin, onDelete })
  actions.current = { interactive: canManage, note, onTogglePin, onDelete }

  const panResponder = useMemo(() => {
    const resetSwipe = () => {
      lastDx.current = 0
      if (theme.reduceMotion) {
        translateX.setValue(0)
        return
      }
      Animated.spring(translateX, { toValue: 0, friction: 8, tension: 40, useNativeDriver: true }).start()
    }
    return PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_e, g) => actions.current.interactive && Math.abs(g.dx) > 12 && Math.abs(g.dy) < 12,
      onPanResponderMove: (_e, g) => {
        const x = Math.max(-SWIPE_MAX, Math.min(SWIPE_MAX, g.dx))
        lastDx.current = x
        translateX.setValue(x)
      },
      onPanResponderRelease: () => {
        const x = lastDx.current
        resetSwipe()
        const { interactive, note, onTogglePin, onDelete } = actions.current
        if (!interactive) return
        if (x > SWIPE_TRIGGER) onTogglePin(note)
        else if (x < -SWIPE_TRIGGER) onDelete(note)
      },
      onPanResponderTerminate: resetSwipe
    })
  }, [translateX, theme.reduceMotion])

  const title = note.name || 'Untitled'
  const time = formatRelativeTime(note.updatedAt)
  const writer = note.updatedBy && note.updatedBy === selfId ? 'You' : writerName

  return useMemo(() => {
    const c = theme.colors
    return (
      <View style={styles.swipeWrap}>
        {canManage ? (
          <>
            <View
              style={[styles.revealAction, styles.pinReveal, { backgroundColor: c.successSoft }]}
              pointerEvents="none"
              importantForAccessibility="no-hide-descendants"
              accessibilityElementsHidden
            >
              <Text style={[styles.revealText, { color: c.success }]}>{note.pinned ? 'Unpin' : 'Pin'}</Text>
            </View>
            <View
              style={[styles.revealAction, styles.deleteReveal, { backgroundColor: c.dangerSoft }]}
              pointerEvents="none"
              importantForAccessibility="no-hide-descendants"
              accessibilityElementsHidden
            >
              <Text style={[styles.revealText, { color: c.danger }]}>Delete</Text>
            </View>
          </>
        ) : null}
        <Animated.View
          style={{ backgroundColor: checked ? c.selected : c.paper, transform: [{ translateX }] }}
          {...(selecting ? {} : panResponder.panHandlers)}
        >
          <TouchableOpacity
            style={[
              styles.noteItem,
              compact && styles.compact,
              { borderBottomColor: c.border },
              canManage && styles.withMenu
            ]}
            onPress={() => onOpen(note)}
            onLongPress={canManage ? () => onLongPress(note) : undefined}
            activeOpacity={0.7}
            accessibilityRole={selecting ? 'checkbox' : 'button'}
            accessibilityState={selecting ? { checked } : undefined}
            accessibilityLabel={[title, note.pinned && 'Pinned', time, !compact && note.excerpt, folderName, writer]
              .filter(Boolean)
              .join(', ')}
            accessibilityHint={canManage ? 'Long-press for note actions' : undefined}
            accessibilityActions={canManage ? [{ name: 'longpress', label: 'Note actions' }] : undefined}
            onAccessibilityAction={({ nativeEvent }) => {
              if (canManage && nativeEvent.actionName === 'longpress') onLongPress(note)
            }}
          >
            {selecting ? (
              <View
                style={[
                  styles.checkbox,
                  { borderColor: checked ? c.accent : c.borderStrong, backgroundColor: checked ? c.accent : c.paper }
                ]}
              >
                {checked ? <Check size={16} strokeWidth={1.75} color={c.onAccent} /> : null}
              </View>
            ) : null}
            <View style={styles.copy}>
              <View style={styles.noteTop}>
                {note.excerpt === 'Handwritten note' ? <PenTool size={16} color={c.accent} strokeWidth={1.75} /> : null}
                <Text style={[styles.noteTitle, { color: c.text }]} numberOfLines={1}>
                  {title}
                </Text>
                {note.pinned ? <Pin size={14} color={c.textMuted} strokeWidth={1.75} /> : null}
                <Text style={[styles.noteTime, { color: c.textHint }]} numberOfLines={1}>
                  {time}
                </Text>
              </View>
              {!compact ? (
                <Text style={[styles.noteExcerpt, { color: c.textMuted }]} numberOfLines={1}>
                  {note.excerpt || ' '}
                </Text>
              ) : null}
              {folderName || writer ? (
                <View style={styles.metadata}>
                  {folderName ? (
                    <Text style={[styles.noteFolder, { color: c.textHint }]} numberOfLines={1}>
                      {folderName}
                    </Text>
                  ) : null}
                  {writer ? (
                    <View style={styles.writer}>
                      <View style={[styles.deviceDot, { backgroundColor: writerColor(theme, note.updatedBy) }]} />
                      <Text style={[styles.noteMeta, { color: c.textHint }]} numberOfLines={1}>
                        {writer}
                      </Text>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          </TouchableOpacity>
          {canManage && (
            <TouchableOpacity
              style={styles.more}
              accessibilityRole="button"
              accessibilityLabel={'Actions for ' + title}
              onPress={() => onLongPress(note)}
            >
              <MoreVertical size={19} color={c.textMuted} />
            </TouchableOpacity>
          )}
        </Animated.View>
      </View>
    )
  }, [
    theme,
    note,
    canManage,
    selecting,
    checked,
    compact,
    title,
    time,
    folderName,
    writer,
    translateX,
    panResponder,
    onOpen,
    onLongPress
  ])
}

const styles = StyleSheet.create({
  swipeWrap: { position: 'relative', overflow: 'hidden' },
  withMenu: { paddingRight: 48 },
  more: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    minWidth: 48,
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center'
  },
  revealAction: { position: 'absolute', top: 0, bottom: 0, width: SWIPE_MAX, justifyContent: 'center' },
  pinReveal: { left: 0, alignItems: 'flex-start', paddingLeft: spacing.lg },
  deleteReveal: { right: 0, alignItems: 'flex-end', paddingRight: spacing.lg },
  revealText: { fontSize: textSize.ui, fontWeight: textWeight.semibold },
  noteItem: {
    minHeight: 80,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    gap: spacing.md
  },
  copy: { flex: 1, minWidth: 0, gap: spacing.tight },
  checkbox: {
    width: 20,
    height: 20,
    borderWidth: 1,
    borderRadius: corner.control,
    alignItems: 'center',
    justifyContent: 'center'
  },
  compact: { minHeight: 56, paddingVertical: spacing.xs },
  noteTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  noteTitle: { flex: 1, minWidth: 0, fontSize: textSize.body, lineHeight: 22, fontWeight: textWeight.semibold },
  noteExcerpt: { fontSize: textSize.ui, lineHeight: 20 },
  noteTime: { fontSize: textSize.small, lineHeight: 16, maxWidth: '45%', textAlign: 'right' },
  metadata: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  noteFolder: { flexShrink: 1, fontSize: textSize.small, lineHeight: 16 },
  writer: { flexDirection: 'row', flexShrink: 1, alignItems: 'center', gap: spacing.xs },
  noteMeta: { flexShrink: 1, fontSize: textSize.small, lineHeight: 16 },
  deviceDot: { width: 8, height: 8, borderRadius: corner.pill }
})
