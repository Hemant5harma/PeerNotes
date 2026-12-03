// Small themed building blocks for the account screens. Every touch target is
// at least 48 dp; colours come from the theme only.

import React from 'react'
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'

import { useTheme } from '../theme'

import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
export function Screen({ children }: { children: React.ReactNode }) {
  const theme = useTheme()
  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[s.screen, { backgroundColor: theme.colors.bg }]}>
      {children}
    </SafeAreaView>
  )
}

export function Header({ title, onBack }: { title: string; onBack?: () => void }) {
  const theme = useTheme()
  return (
    <View style={[s.header, { borderBottomColor: theme.colors.border }]}>
      {onBack !== undefined ? (
        <TouchableOpacity
          onPress={onBack}
          style={s.backButton}
          accessibilityRole="button"
          accessibilityLabel="Back"
          hitSlop={{ top: 4, bottom: 4, left: 4, right: 8 }}
        >
          <ChevronLeft size={28} color={theme.colors.primary} strokeWidth={1.75} />
        </TouchableOpacity>
      ) : (
        <View style={s.backSpacer} />
      )}
      <Text
        style={[s.headerTitle, { color: theme.colors.text }]}
        numberOfLines={1}
        ellipsizeMode="tail"
        accessibilityRole="header"
      >
        {title}
      </Text>
    </View>
  )
}

type ButtonProps = {
  label: string
  onPress: () => void
  disabled?: boolean
  busy?: boolean
  kind?: 'primary' | 'secondary' | 'danger' | 'link'
  style?: StyleProp<ViewStyle>
}

export function Button({ label, onPress, disabled = false, busy = false, kind = 'primary', style }: ButtonProps) {
  const theme = useTheme()
  const off = disabled || busy
  let background = 'transparent'
  let color = theme.colors.primary
  let borderColor = 'transparent'
  if (kind === 'primary') {
    background = off ? theme.colors.border : theme.colors.primary
    color = off ? theme.colors.textMuted : theme.colors.onPrimary
  } else if (kind === 'danger') {
    background = off ? theme.colors.border : theme.colors.danger
    color = off ? theme.colors.textMuted : theme.colors.paper
  } else if (kind === 'secondary') {
    borderColor = theme.colors.borderStrong
    color = off ? theme.colors.textMuted : theme.colors.text
  } else if (off) {
    color = theme.colors.textMuted
  }
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={off}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy }}
      style={[s.button, { backgroundColor: background, borderColor, borderWidth: kind === 'secondary' ? 1 : 0 }, style]}
    >
      {busy ? <ActivityIndicator size="small" color={color} /> : <Text style={[s.buttonText, { color }]}>{label}</Text>}
    </TouchableOpacity>
  )
}

export function Notice({ tone, text }: { tone: 'warning' | 'danger' | 'success' | 'info'; text: string }) {
  const theme = useTheme()
  const bg =
    tone === 'warning'
      ? theme.colors.warningSoft
      : tone === 'danger'
        ? theme.colors.dangerSoft
        : tone === 'success'
          ? theme.colors.successSoft
          : theme.colors.paperHover
  const fg =
    tone === 'warning'
      ? theme.colors.warning
      : tone === 'danger'
        ? theme.colors.danger
        : tone === 'success'
          ? theme.colors.success
          : theme.colors.text
  return (
    <View style={[s.notice, { backgroundColor: bg }]} accessibilityLiveRegion="polite">
      <Text style={[s.noticeText, { color: fg }]}>{text}</Text>
    </View>
  )
}

export function Title({ children }: { children: React.ReactNode }) {
  const theme = useTheme()
  return (
    <Text style={[s.title, { color: theme.colors.text }]} accessibilityRole="header">
      {children}
    </Text>
  )
}

export function Body({ children, muted = true }: { children: React.ReactNode; muted?: boolean }) {
  const theme = useTheme()
  return <Text style={[s.body, { color: muted ? theme.colors.textMuted : theme.colors.text }]}>{children}</Text>
}

const s = StyleSheet.create({
  screen: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingRight: 16,
    borderBottomWidth: StyleSheet.hairlineWidth
  },
  backButton: { width: 56, height: 56, alignItems: 'center', justifyContent: 'center' },
  backSpacer: { width: 16 },
  headerTitle: { flex: 1, minWidth: 0, fontSize: textSize.title, fontWeight: textWeight.semibold },
  button: {
    minHeight: 48,
    borderRadius: corner.card,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    justifyContent: 'center'
  },
  buttonText: { fontSize: textSize.body, fontWeight: textWeight.semibold },
  notice: { borderRadius: corner.card, padding: 12 },
  noticeText: { fontSize: textSize.ui, lineHeight: 20 },
  title: { fontSize: textSize.display, fontWeight: textWeight.semibold, lineHeight: 30 },
  body: { fontSize: textSize.body, lineHeight: 22 }
})
