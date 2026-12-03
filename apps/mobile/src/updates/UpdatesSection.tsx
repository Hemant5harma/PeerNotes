import React from 'react'
import { StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native'
import { useSetting } from '../settings'
import { useTheme } from '../theme'
import { installedVersion, updates, updateResult, useUpdates } from './index'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
export function matchesUpdatesQuery(query: string): boolean {
  return 'updates installed version channel stable beta automatic checks check for updates automatically download mobile data'.includes(
    query.trim().toLowerCase()
  )
}

export default function UpdatesSection({ query = '' }: { query?: string }) {
  const theme = useTheme()
  const { status, available, enabled, lastCheck } = useUpdates()
  const [channel, setChannel] = useSetting<string>('updates.channel', 'stable')
  const [autoCheck, setAutoCheck] = useSetting<boolean>('updates.autoCheck', true)
  const [mobileData, setMobileData] = useSetting<boolean>('updates.mobileData', false)
  if (!matchesUpdatesQuery(query)) return null
  const busy = status.state === 'checking' || status.state === 'downloading'
  return (
    <View style={[styles.section, { borderColor: theme.colors.border }]}>
      <Text style={[styles.heading, { color: theme.colors.textMuted }]}>Updates</Text>
      <Text style={{ color: theme.colors.text }}>Installed version: {installedVersion}</Text>
      {!enabled ? (
        <Text style={{ color: theme.colors.textMuted }}>Updates are managed by your app store.</Text>
      ) : (
        <>
          <Text style={{ color: theme.colors.text }}>Channel</Text>
          <View style={styles.row}>
            {(['stable', 'beta'] as const).map((value) => (
              <TouchableOpacity
                key={value}
                accessibilityRole="radio"
                accessibilityState={{ selected: channel === value }}
                accessibilityLabel={value === 'stable' ? 'Stable' : 'Beta'}
                disabled={busy}
                onPress={() => {
                  void setChannel(value)
                }}
                style={[
                  styles.channel,
                  { borderColor: channel === value ? theme.colors.primary : theme.colors.border }
                ]}
              >
                <Text style={{ color: channel === value ? theme.colors.primary : theme.colors.text }}>
                  {value === 'stable' ? 'Stable' : 'Beta'}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={{ color: theme.colors.textMuted }}>Beta gets new versions earlier, with less testing.</Text>
          <View style={styles.row}>
            <Text style={[styles.label, { color: theme.colors.text }]}>Check for updates automatically</Text>
            <Switch
              accessibilityLabel="Check for updates automatically"
              value={autoCheck}
              onValueChange={(value) => {
                void setAutoCheck(value)
              }}
              trackColor={{ true: theme.colors.primary }}
            />
          </View>
          <View style={styles.row}>
            <Text style={[styles.label, { color: theme.colors.text }]}>Download over mobile data</Text>
            <Switch
              accessibilityLabel="Download over mobile data"
              value={mobileData}
              onValueChange={(value) => {
                void setMobileData(value)
              }}
              trackColor={{ true: theme.colors.primary }}
            />
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Check for updates"
            disabled={busy}
            style={styles.button}
            onPress={() => {
              void updates.check()
            }}
          >
            <Text style={{ color: theme.colors.primary }}>Check for updates</Text>
          </TouchableOpacity>
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.textMuted }}>
            {updateResult(status) ||
              (available
                ? `Version ${available.version} is available. Connect to Wi-Fi or allow mobile data to download.`
                : '')}
          </Text>
          {available && status.state !== 'ready' && !busy ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Download update"
              style={styles.button}
              onPress={() => {
                void updates.download()
              }}
            >
              <Text style={{ color: theme.colors.primary }}>Download</Text>
            </TouchableOpacity>
          ) : null}
          {status.state === 'ready' ? (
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
          ) : null}
          <Text style={{ color: theme.colors.textMuted }}>
            Last checked: {lastCheck === null ? 'Never' : new Date(lastCheck).toLocaleString()}
          </Text>
        </>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  section: { borderBottomWidth: StyleSheet.hairlineWidth, padding: 16, gap: spacing.md },
  heading: { fontSize: textSize.small, fontWeight: textWeight.semibold },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  label: { flex: 1, fontSize: textSize.body },
  channel: {
    borderWidth: 1,
    borderRadius: corner.card,
    paddingHorizontal: 16,
    minHeight: 44,
    justifyContent: 'center'
  },
  button: { minHeight: 44, justifyContent: 'center' }
})
