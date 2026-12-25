import React from 'react'
import { Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { ListChecks, Keyboard, PenTool } from 'lucide-react-native'

import { useTheme } from '../theme'
import type { NewNoteKind } from '../newNote'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
export type FabAction = NewNoteKind

type FabEntry = { action: FabAction; icon: typeof Keyboard; label: string }

const ACTIONS: FabEntry[] = [
  { action: 'note', icon: Keyboard, label: 'Text note' },
  { action: 'ink', icon: PenTool, label: 'Handwritten note' },
  { action: 'checklist', icon: ListChecks, label: 'Quick checklist' }
]

export default function FabMenu({
  visible,
  onPick,
  onClose,
  bottomOffset = 92
}: {
  visible: boolean
  onPick: (action: FabAction) => void
  onClose: () => void
  bottomOffset?: number
}) {
  const theme = useTheme()
  if (!visible) return null

  return (
    <Modal transparent visible={visible} statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <TouchableOpacity
          style={StyleSheet.absoluteFill}
          activeOpacity={1}
          accessibilityRole="button"
          accessibilityLabel="Close new note menu"
          onPress={onClose}
        />
        <View
          accessibilityViewIsModal
          style={[
            styles.menu,
            theme.elevation.overlay,
            { bottom: bottomOffset, backgroundColor: theme.colors.paper, borderColor: theme.colors.border }
          ]}
        >
          {ACTIONS.map(({ action, icon: Icon, label }, index) => (
            <TouchableOpacity
              key={action}
              style={[styles.item, index > 0 && { borderTopWidth: 1, borderTopColor: theme.colors.border }]}
              activeOpacity={0.6}
              accessibilityRole="button"
              accessibilityLabel={label}
              onPress={() => onPick(action)}
            >
              <Icon size={20} color={theme.colors.text} strokeWidth={1.75} />
              <Text style={[styles.label, { color: theme.colors.text }]}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  backdrop: { flex: 1 },
  menu: {
    position: 'absolute',
    right: spacing.sm,
    minWidth: 208,
    maxWidth: '90%',
    borderRadius: corner.popover,
    borderWidth: 1
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    gap: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg
  },
  label: {
    flexShrink: 1,
    fontSize: textSize.body,
    lineHeight: 22,
    fontWeight: textWeight.regular
  }
})
