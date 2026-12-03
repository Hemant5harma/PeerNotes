import React from 'react'
import { Text, TouchableOpacity } from 'react-native'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import { updates, useUpdates } from './index'

export default function UpdateRequired() {
  const nav = useNav()
  const theme = useTheme()
  const { status, enabled } = useUpdates()
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel="Update to keep syncing this space"
      style={{ minHeight: 44, paddingHorizontal: 16, justifyContent: 'center' }}
      onPress={() => {
        if (enabled && status.state === 'ready') void updates.install()
        else {
          void nav.push('settings')
          if (enabled) void updates.check()
        }
      }}
    >
      <Text style={{ color: theme.colors.primary }}>Update to keep syncing this space</Text>
    </TouchableOpacity>
  )
}
