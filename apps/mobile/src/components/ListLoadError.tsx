import React from 'react'
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'

import { useTheme } from '../theme'
import { space, type, weight } from '../theme/tokens'

export function ListLoadError({ onRetry }: { onRetry: () => void }) {
  const { colors } = useTheme()
  return (
    <View style={styles.row}>
      <Text accessibilityLiveRegion="polite" style={[styles.message, { color: colors.textMuted }]}>
        {"Couldn't load your notes"}
      </Text>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Try again"
        onPress={onRetry}
        style={styles.retry}
      >
        <Text style={[styles.label, { color: colors.accent }]}>Try again</Text>
      </TouchableOpacity>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg },
  message: { flex: 1, fontSize: type.ui },
  retry: { minHeight: space.xxxl, minWidth: space.xxxl, justifyContent: 'center', paddingHorizontal: space.sm },
  label: { fontSize: type.ui, fontWeight: weight.semibold }
})
