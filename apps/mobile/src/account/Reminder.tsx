// Calm reminder shown while the recovery phrase has not been saved.
import React, { useState } from 'react'
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'

import { PHRASE_REMINDER, dismissReminder } from './index'
import { useTheme } from '../theme'

import { radii as corner, type as textSize, weight as textWeight } from '../theme/tokens'
type Props = {
  onSave: () => void
  /** Home lets the person hide it for the session; Settings always shows it. */
  dismissible?: boolean
}

export function PhraseReminder({ onSave, dismissible = false }: Props) {
  const theme = useTheme()
  const [hidden, setHidden] = useState(false)
  if (hidden) return null
  return (
    <View
      style={[s.box, { backgroundColor: theme.colors.warningSoft, borderColor: theme.colors.warning }]}
      accessibilityLiveRegion="polite"
    >
      <Text style={[s.text, { color: theme.colors.text }]}>{PHRASE_REMINDER}</Text>
      <View style={s.actions}>
        <TouchableOpacity
          style={s.action}
          onPress={onSave}
          accessibilityRole="button"
          accessibilityLabel="Save recovery phrase now"
        >
          <Text style={[s.actionText, { color: theme.colors.warning }]}>Save it now</Text>
        </TouchableOpacity>
        {dismissible ? (
          <TouchableOpacity
            style={s.action}
            onPress={() => {
              dismissReminder()
              setHidden(true)
            }}
            accessibilityRole="button"
            accessibilityLabel="Hide this reminder for now"
          >
            <Text style={[s.actionText, { color: theme.colors.textMuted }]}>Not now</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </View>
  )
}

const s = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: corner.card, padding: 12, gap: 4 },
  text: { fontSize: textSize.ui, lineHeight: 20 },
  actions: { flexDirection: 'row', gap: 8 },
  action: { minHeight: 48, justifyContent: 'center', paddingRight: 16 },
  actionText: { fontSize: textSize.ui, fontWeight: textWeight.semibold }
})
