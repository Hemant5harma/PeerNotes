import React from 'react'
import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { useTheme } from '../theme'
import { updates, useUpdates } from './index'

import { radii as corner, type as textSize, weight as textWeight } from '../theme/tokens'
export default function UpdateCard() {
  const theme = useTheme()
  const { status, dismissed, enabled } = useUpdates()
  if (!enabled || dismissed || status.state !== 'ready') return null
  return (
    <View
      accessibilityLabel="App update"
      accessibilityLiveRegion="polite"
      style={[styles.card, { backgroundColor: theme.colors.bgElevated, borderColor: theme.colors.border }]}
    >
      <Text style={[styles.title, { color: theme.colors.text }]}>Update ready — version {status.version}</Text>
      <View style={styles.actions}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Install update"
          style={styles.button}
          onPress={() => {
            void updates.install()
          }}
        >
          <Text style={{ color: theme.colors.primary }}>Install</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Remind me next app start"
          style={styles.button}
          onPress={updates.dismiss}
        >
          <Text style={{ color: theme.colors.textMuted }}>Later</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="link"
          accessibilityLabel="What's new"
          style={styles.button}
          onPress={() => {
            void Linking.openURL(status.notesUrl).catch(() => {
              /* Release notes can be opened later. */
            })
          }}
        >
          <Text style={{ color: theme.colors.primary }}>What's new</Text>
        </TouchableOpacity>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 16,
    marginVertical: 8,
    padding: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: corner.card
  },
  title: { fontSize: textSize.body, fontWeight: textWeight.semibold },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  button: { minHeight: 48, minWidth: 48, justifyContent: 'center', alignItems: 'center' }
})
