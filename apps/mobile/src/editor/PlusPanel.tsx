import React, { useCallback, useMemo } from 'react'
import { Dimensions, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  Calendar,
  Camera,
  Clapperboard,
  ClipboardPaste,
  Code,
  File,
  Heading1,
  Heading2,
  Heading3,
  Image,
  Link,
  ListOrdered,
  Minus,
  Quote,
  Table
} from 'lucide-react-native'

import { useTheme, type Theme } from '../theme'

import { radii as corner, space as spacing, type as textSize } from '../theme/tokens'
export type PlusItemId =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'numbered'
  | 'quote'
  | 'table'
  | 'divider'
  | 'codeblock'
  | 'callout'
  | 'date'
  | 'linkNote'
  | 'photo'
  | 'camera'
  | 'file'
  | 'pasteImage'

type ItemHost = 'photo' | 'camera' | 'file'

interface ItemConfig {
  icon: React.ComponentType<{ size: number; color: string }>
  label: string
  cmd?: string
  arg?: string
  host?: ItemHost
}

const ITEMS: Record<PlusItemId, ItemConfig> = {
  h1: { icon: Heading1, label: 'Heading 1', cmd: 'heading', arg: '1' },
  h2: { icon: Heading2, label: 'Heading 2', cmd: 'heading', arg: '2' },
  h3: { icon: Heading3, label: 'Heading 3', cmd: 'heading', arg: '3' },
  numbered: { icon: ListOrdered, label: 'Numbered list', cmd: 'numbered' },
  quote: { icon: Quote, label: 'Quote', cmd: 'quote' },
  table: { icon: Table, label: 'Table', cmd: 'table' },
  divider: { icon: Minus, label: 'Divider', cmd: 'divider' },
  codeblock: { icon: Code, label: 'Code block', cmd: 'codeblock' },
  callout: { icon: Clapperboard, label: 'Callout', cmd: 'callout' },
  date: { icon: Calendar, label: 'Today', cmd: 'date' },
  linkNote: { icon: Link, label: 'Link note', cmd: 'linkNote' },
  photo: { icon: Image, label: 'Photo', host: 'photo' },
  camera: { icon: Camera, label: 'Camera', host: 'camera' },
  file: { icon: File, label: 'File', host: 'file' },
  pasteImage: { icon: ClipboardPaste, label: 'Paste image', cmd: 'pasteImage' }
}

const GRID_ORDER: PlusItemId[] = [
  'h1',
  'h2',
  'h3',
  'numbered',
  'quote',
  'table',
  'divider',
  'codeblock',
  'callout',
  'date',
  'linkNote',
  'photo',
  'camera',
  'file'
]

export const PLUS_ITEM_IDS: PlusItemId[] = [...GRID_ORDER, 'pasteImage']

export interface PlusPanelProps {
  visible: boolean
  height: number
  showPasteImage: boolean
  recents: PlusItemId[]
  onCommand: (name: string, arg?: string) => void
  onPickPhoto: () => void
  onCamera: () => void
  onPickFile: () => void
  onPasteImage: () => void
  onRecordRecent: (id: PlusItemId) => void
}

function useGridLayout() {
  const { width } = Dimensions.get('window')
  const insets = useSafeAreaInsets()
  const available = width - insets.left - insets.right - styles.container.paddingHorizontal * 2
  const gap = 8
  const columns = 4
  const cellWidth = Math.max(64, (available - gap * (columns - 1)) / columns)
  return { cellWidth, gap, columns }
}

export function PlusPanel({
  visible,
  height,
  showPasteImage,
  recents,
  onCommand,
  onPickPhoto,
  onCamera,
  onPickFile,
  onPasteImage,
  onRecordRecent
}: PlusPanelProps) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { cellWidth, gap } = useGridLayout()

  const items = useMemo<PlusItemId[]>(() => {
    const base = [...GRID_ORDER]
    if (showPasteImage) base.push('pasteImage')
    return base
  }, [showPasteImage])

  const onPress = useCallback(
    (id: PlusItemId) => {
      onRecordRecent(id)
      const conf = ITEMS[id]
      if (conf.host === 'photo') {
        onPickPhoto()
        return
      }
      if (conf.host === 'camera') {
        onCamera()
        return
      }
      if (conf.host === 'file') {
        onPickFile()
        return
      }
      if (id === 'pasteImage') {
        onPasteImage()
        return
      }
      if (conf.cmd) onCommand(conf.cmd, conf.arg)
    },
    [onCommand, onPickPhoto, onCamera, onPickFile, onPasteImage, onRecordRecent]
  )

  if (!visible) return null

  return (
    <View
      style={[
        styles.container,
        {
          height,
          backgroundColor: theme.colors.bgElevated,
          borderTopColor: theme.colors.border,
          paddingBottom: insets.bottom
        }
      ]}
    >
      <ScrollView
        keyboardShouldPersistTaps="always"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
        {recents.length > 0 ? (
          <View style={styles.section}>
            <Text style={[styles.sectionTitle, { color: theme.colors.textHint }]}>Recent</Text>
            <View style={[styles.recentRow, { gap }]}>
              {recents.map((id) => {
                const conf = ITEMS[id]
                return <RecentChip key={id} config={conf} theme={theme} onPress={() => onPress(id)} />
              })}
            </View>
          </View>
        ) : null}

        <View style={styles.section}>
          <View style={[styles.grid, { gap }]}>
            {items.map((id) => {
              const conf = ITEMS[id]
              return (
                <GridCell key={id} id={id} config={conf} theme={theme} size={cellWidth} onPress={() => onPress(id)} />
              )
            })}
          </View>
        </View>
      </ScrollView>
    </View>
  )
}

function RecentChip({ config, theme, onPress }: { config: ItemConfig; theme: Theme; onPress: () => void }) {
  const Icon = config.icon
  return (
    <Pressable
      style={({ pressed }) => [
        styles.recentChip,
        { backgroundColor: pressed ? theme.colors.paper : theme.colors.paper, borderColor: theme.colors.border }
      ]}
      onPress={onPress}
      accessibilityLabel={config.label}
      accessibilityRole="button"
    >
      <Icon size={18} color={theme.colors.text} />
      <Text style={[styles.recentLabel, { color: theme.colors.text }]}>{config.label}</Text>
    </Pressable>
  )
}

function GridCell({
  id,
  config,
  theme,
  size,
  onPress
}: {
  id: PlusItemId
  config: ItemConfig
  theme: Theme
  size: number
  onPress: () => void
}) {
  const Icon = config.icon
  return (
    <Pressable
      style={({ pressed }) => [
        styles.cell,
        {
          width: size,
          minHeight: 64,
          backgroundColor: pressed ? theme.colors.paperHover : theme.colors.paper,
          borderColor: theme.colors.border
        }
      ]}
      onPress={onPress}
      accessibilityLabel={config.label}
      accessibilityRole="button"
      testID={`plus-${id}`}
    >
      <Icon size={20} color={theme.colors.text} />
      <Text style={[styles.cellLabel, { color: theme.colors.text }]}>{config.label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  container: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingTop: 12
  },
  scrollContent: {
    paddingBottom: 12
  },
  section: {
    marginBottom: 12
  },
  sectionTitle: {
    fontSize: textSize.small,
    marginBottom: 8,
    textTransform: 'none'
  },
  recentRow: {
    flexDirection: 'row',
    flexWrap: 'wrap'
  },
  recentChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 12,
    borderRadius: corner.pill,
    borderWidth: StyleSheet.hairlineWidth
  },
  recentLabel: {
    fontSize: textSize.ui
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap'
  },
  cell: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    borderRadius: corner.card,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: spacing.md,
    paddingHorizontal: 4
  },
  cellLabel: {
    fontSize: textSize.small,
    textAlign: 'center'
  }
})
