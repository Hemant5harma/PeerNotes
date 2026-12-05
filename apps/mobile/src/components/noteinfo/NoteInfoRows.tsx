import React, { memo } from 'react'
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { ArrowDownLeft, ArrowUpRight, CornerDownLeft, FileText, ImageIcon } from 'lucide-react-native'
import { deviceColorIds } from '@peernotes/shared/palette'
import type { HeadingInfo } from '@peernotes/shared/note-info'

import { useTheme, type Theme } from '../../theme'
import { radii, space, type as font, weight } from '../../theme/tokens'
import type { NoteVersion } from '../../types'
import { formatDateTime, type AttachmentInfo, type useNoteInfo } from './useNoteInfo'

export const OutlineRow = memo(function OutlineRow({
  heading,
  indent,
  onPress
}: {
  heading: HeadingInfo
  indent: number
  onPress: (line: number) => void
}) {
  const { colors } = useTheme()
  return (
    <TouchableOpacity
      style={[styles.row, { paddingLeft: space.lg * (1 + indent) }]}
      onPress={() => onPress(heading.line)}
      accessibilityRole="button"
      accessibilityLabel={`Heading ${heading.level}: ${heading.text}`}
      accessibilityHint="Jumps to this heading"
    >
      <Text style={[styles.metadata, { color: colors.textMuted }]}>H{heading.level}</Text>
      <Text style={[styles.body, styles.grow, { color: colors.text }]}>{heading.text}</Text>
      <CornerDownLeft size={18} color={colors.textMuted} />
    </TouchableOpacity>
  )
})

type LinkedNote = ReturnType<typeof useNoteInfo>['linkedNotes'][number]

export const LinkRow = memo(function LinkRow({
  item,
  onPress
}: {
  item: LinkedNote
  onPress: (item: LinkedNote) => void
}) {
  const { colors } = useTheme()
  const Icon = item.direction === 'out' ? ArrowUpRight : ArrowDownLeft
  return (
    <TouchableOpacity
      style={[styles.row, styles.linkRow]}
      onPress={() => onPress(item)}
      accessibilityRole="button"
      accessibilityLabel={item.excerpt ? `${item.name}. ${item.excerpt}` : item.name}
    >
      <Icon size={18} color={colors.textMuted} />
      <View style={styles.rowText}>
        <Text style={[styles.body, styles.semibold, { color: colors.text }]}>{item.name}</Text>
        {item.excerpt ? (
          <Text numberOfLines={2} style={[styles.secondary, { color: colors.textMuted }]}>
            {item.excerpt}
          </Text>
        ) : null}
      </View>
    </TouchableOpacity>
  )
})

export const AttachmentRow = memo(function AttachmentRow({
  attachment,
  onOpen,
  onRemove,
  writable
}: {
  attachment: AttachmentInfo
  onOpen: (attachment: AttachmentInfo) => void
  onRemove: (hash: string) => void
  writable: boolean
}) {
  const { colors } = useTheme()
  const Icon = attachment.mime.startsWith('image/') ? ImageIcon : FileText
  const open = () => onOpen(attachment)
  const showActions = () => {
    const buttons: { text: string; onPress?: () => void; style?: 'destructive' | 'cancel' }[] = [
      { text: 'Open', onPress: open }
    ]
    if (writable) {
      buttons.push({ text: 'Remove from note', style: 'destructive', onPress: () => onRemove(attachment.hash) })
    }
    buttons.push({ text: 'Cancel', style: 'cancel' })
    Alert.alert(attachment.name, undefined, buttons, { cancelable: true })
  }
  return (
    <TouchableOpacity
      style={styles.row}
      onPress={open}
      onLongPress={showActions}
      delayLongPress={400}
      accessibilityRole="button"
      accessibilityLabel={`${attachment.name} attachment`}
      accessibilityActions={[{ name: 'longpress', label: 'Attachment actions' }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'longpress') showActions()
      }}
    >
      <Icon size={20} color={colors.textMuted} />
      <Text style={[styles.body, styles.grow, { color: colors.text }]}>{attachment.name}</Text>
    </TouchableOpacity>
  )
})

export const HistoryRow = memo(function HistoryRow({
  version,
  onPress
}: {
  version: NoteVersion
  onPress: (versionId: string) => void
}) {
  const { colors } = useTheme()
  const title = version.label || (version.kind === 'restore' ? 'Restored' : version.kind === 'ai' ? 'AI edit' : 'Saved')
  const device = version.deviceName || 'Unknown device'
  const date = formatDateTime(version.createdAt)
  return (
    <TouchableOpacity
      style={[styles.row, styles.historyRow, styles.rule, { borderColor: colors.border }]}
      onPress={() => onPress(version.versionId)}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${device}, ${date}`}
    >
      <View style={[styles.dot, { backgroundColor: deviceColor(colors, version.deviceId || version.deviceName) }]} />
      <View style={styles.rowText}>
        <View style={styles.historyTitle}>
          <Text style={[styles.body, styles.semibold, styles.grow, { color: colors.text }]}>{title}</Text>
          <Text style={[styles.metadata, { color: colors.textMuted }]}>{date}</Text>
        </View>
        <Text style={[styles.secondary, { color: colors.textMuted }]}>{device}</Text>
      </View>
    </TouchableOpacity>
  )
})

export function DetailRow({ label, value, deviceId }: { label: string; value: string | number; deviceId?: string }) {
  const { colors } = useTheme()
  return (
    <View style={[styles.row, styles.detailRow, { borderColor: colors.border }]}>
      <Text style={[styles.secondary, styles.grow, { color: colors.textMuted }]}>{label}</Text>
      <View style={styles.detailValue}>
        {deviceId ? <View style={[styles.dot, { backgroundColor: deviceColor(colors, deviceId) }]} /> : null}
        <Text style={[styles.secondary, { color: colors.text, flexShrink: 1, textAlign: 'right' }]}>{value}</Text>
      </View>
    </View>
  )
}

export function SectionTitle({ children, count }: { children: string; count?: number }) {
  const { colors } = useTheme()
  return (
    <Text
      accessibilityRole="header"
      style={[styles.body, styles.semibold, styles.sectionTitle, { color: colors.text }]}
    >
      {children}
      {count ? <Text style={[styles.metadata, { color: colors.textMuted }]}> {count}</Text> : null}
    </Text>
  )
}

export function Empty({ children }: { children: string }) {
  const { colors } = useTheme()
  return <Text style={[styles.body, styles.message, { color: colors.textMuted }]}>{children}</Text>
}

export function TextButton({ label, onPress }: { label: string; onPress: () => void }) {
  const { colors } = useTheme()
  return (
    <TouchableOpacity style={styles.row} accessibilityRole="button" accessibilityLabel={label} onPress={onPress}>
      <Text style={[styles.secondary, styles.semibold, { color: colors.accent }]}>{label}</Text>
    </TouchableOpacity>
  )
}

function deviceColor(colors: Theme['colors'], id: string): string {
  let hash = 0
  for (let i = 0; i < id.length; i++) hash = id.charCodeAt(i) + ((hash << 5) - hash)
  return colors.devices[deviceColorIds[Math.abs(hash) % deviceColorIds.length]]
}

export const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { borderBottomWidth: StyleSheet.hairlineWidth },
  headerRow: { flexDirection: 'row', alignItems: 'center', paddingLeft: space.lg },
  paneHeader: { minHeight: 56 },
  title: { flex: 1, fontSize: font.title, lineHeight: 28, fontWeight: weight.semibold },
  handle: {
    alignSelf: 'center',
    width: space.xxl,
    height: space.xs,
    borderRadius: radii.pill,
    marginTop: space.sm,
    marginBottom: space.xs
  },
  iconButton: { width: space.xxxl, minHeight: space.xxxl, alignItems: 'center', justifyContent: 'center' },
  tabBar: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tab: {
    flex: 1,
    minHeight: space.xxxl,
    paddingVertical: space.xs,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 2
  },
  content: { paddingBottom: space.xl },
  body: { fontSize: font.body, lineHeight: 22 },
  secondary: { fontSize: font.ui, lineHeight: 20 },
  metadata: { fontSize: font.small, lineHeight: 16 },
  semibold: { fontWeight: weight.semibold },
  sectionTitle: { paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.xs },
  message: { paddingHorizontal: space.lg, paddingVertical: space.lg },
  grow: { flex: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.xs,
    minHeight: space.xxxl
  },
  rowText: { flex: 1, gap: space.tight },
  linkRow: { minHeight: 60, paddingVertical: space.sm },
  historyRow: { minHeight: 64, paddingVertical: space.sm },
  historyTitle: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: space.sm },
  dot: { width: space.sm, height: space.sm, borderRadius: radii.pill },
  rule: { borderBottomWidth: StyleSheet.hairlineWidth },
  detailRow: { minHeight: 40, borderTopWidth: StyleSheet.hairlineWidth },
  detailValue: { flexDirection: 'row', alignItems: 'center', gap: space.sm, maxWidth: '65%' }
})
