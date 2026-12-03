import React, { useMemo } from 'react'
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { FileText, ListChecks } from 'lucide-react-native'

import { useTheme } from '../theme'
import { useBackHandler } from '../nav'

import { radii as corner, type as textSize, weight as textWeight } from '../theme/tokens'
export type FabAction = 'note' | 'checklist'

type FabEntry = { action: FabAction; icon: typeof FileText; label: string }

const ACTIONS: FabEntry[] = [
  { action: 'note', icon: FileText, label: 'New note' },
  { action: 'checklist', icon: ListChecks, label: 'Quick checklist' }
]

export default function FabMenu({
  visible,
  onPick,
  onClose
}: {
  visible: boolean
  onPick: (action: FabAction) => void
  onClose: () => void
}) {
  const theme = useTheme()
  const styles = useStyles()

  useBackHandler(() => {
    if (!visible) return false
    onClose()
    return true
  })

  if (!visible) return null

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
      <View
        style={[
          styles.menu,
          theme.elevation.overlay,
          { backgroundColor: theme.colors.bgElevated, borderColor: theme.colors.border }
        ]}
      >
        {ACTIONS.map(({ action, icon: Icon, label }) => (
          <TouchableOpacity
            key={action}
            style={[styles.item, { borderBottomColor: theme.colors.border }]}
            activeOpacity={0.6}
            onPress={() => {
              onPick(action)
            }}
          >
            <Icon size={18} color={theme.colors.text} strokeWidth={1.75} />
            <Text style={[styles.label, { color: theme.colors.text }]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  )
}

function useStyles() {
  return useMemo(
    () =>
      StyleSheet.create({
        menu: {
          position: 'absolute',
          right: 20,
          bottom: 92,
          minWidth: 208,
          borderRadius: corner.card,
          borderWidth: StyleSheet.hairlineWidth
        },
        item: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingVertical: 12,
          paddingHorizontal: 16,
          borderBottomWidth: StyleSheet.hairlineWidth
        },
        label: {
          fontSize: textSize.body,
          fontWeight: textWeight.regular
        }
      }),
    []
  )
}
