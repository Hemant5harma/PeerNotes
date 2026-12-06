import React from 'react'
import { Text, TouchableOpacity } from 'react-native'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import { updates } from './index'

export default function UpdateRequired() {
  const nav = useNav()
  const theme = useTheme()
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel="Update to keep syncing this space"
      style={{ minHeight: 48, minWidth: 48, paddingHorizontal: 16, justifyContent: 'center' }}
      onPress={() => updates.runRequiredUpdate(() => nav.push('settings', { page: 'updates' }))}
    >
      <Text style={{ color: theme.colors.primary }}>Update to keep syncing this space</Text>
    </TouchableOpacity>
  )
}
