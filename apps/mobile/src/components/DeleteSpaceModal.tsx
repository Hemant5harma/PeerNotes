// Typed-name confirmation for deleting a space for everyone.
import React, { useEffect, useState } from 'react'
import { Modal, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'

import { deleteConfirmMatches, deleteConfirmTarget } from '../spaceActions'
import { useTheme } from '../theme'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
export interface DeleteSpaceModalProps {
  visible: boolean
  spaceName: string
  onCancel: () => void
  onConfirm: () => void
}

export function DeleteSpaceModal({ visible, spaceName, onCancel, onConfirm }: DeleteSpaceModalProps) {
  const theme = useTheme()
  const [typed, setTyped] = useState('')
  const matches = deleteConfirmMatches(typed, spaceName)

  useEffect(() => {
    if (visible) setTyped('')
  }, [visible])

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={[s.backdrop, { backgroundColor: theme.colors.scrim }]}>
        <View style={[s.card, { backgroundColor: theme.colors.bgElevated, borderColor: theme.colors.border }]}>
          <Text style={[s.title, { color: theme.colors.text }]}>Delete space</Text>
          <Text style={[s.body, { color: theme.colors.textMuted }]}>
            This deletes the space for everyone and cannot be undone. Type “{deleteConfirmTarget(spaceName)}” to
            confirm.
          </Text>
          <TextInput
            style={[
              s.input,
              {
                backgroundColor: theme.colors.inputBg,
                borderColor: theme.colors.borderStrong,
                color: theme.colors.text
              }
            ]}
            value={typed}
            onChangeText={setTyped}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            accessibilityLabel="Type the space name to confirm"
          />
          <View style={s.actions}>
            <TouchableOpacity style={s.action} onPress={onCancel} accessibilityRole="button">
              <Text style={[s.actionText, { color: theme.colors.primary }]}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[s.action, { opacity: matches ? 1 : 0.4 }]}
              onPress={onConfirm}
              disabled={!matches}
              accessibilityRole="button"
              accessibilityState={{ disabled: !matches }}
            >
              <Text style={[s.actionText, { color: theme.colors.danger }]}>Delete</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  )
}

const s = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', padding: 24 },
  card: { borderWidth: 1, borderRadius: corner.dialog, padding: spacing.xl, gap: 12 },
  title: { fontSize: textSize.title, fontWeight: textWeight.semibold },
  body: { fontSize: textSize.ui, lineHeight: 20 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: corner.card, paddingHorizontal: 12, fontSize: textSize.body },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  action: { minHeight: 48, paddingHorizontal: 16, justifyContent: 'center' },
  actionText: { fontSize: textSize.body, fontWeight: textWeight.semibold }
})
