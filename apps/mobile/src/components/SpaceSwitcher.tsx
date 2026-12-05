import React from 'react'
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Check, LockKeyhole, Plus, UserRoundPlus, UsersRound } from 'lucide-react-native'

import { useNav } from '../nav'
import { useTheme } from '../theme'
import { radii as corner, space as spacing, type as textSize, weight as textWeight } from '../theme/tokens'
import type { Space } from '../types'
import { spaceSubtitle, useOverlayTransition } from './Drawer'

type SpaceSwitcherProps = {
  open: boolean
  headerHeight: number
  spaces: Space[]
  currentSpaceId: string | null
  onClose: () => void
  onSelectSpace: (spaceId: string) => void
  onLongPressSpace: (space: Space) => void
  children?: React.ReactNode
}

const ICON = { size: 20, strokeWidth: 1.75 }
const commands = [
  { label: 'New space', Icon: Plus, route: 'createSpace' },
  { label: 'Join a space', Icon: UserRoundPlus, route: 'joinSpace' }
]

export function SpaceSwitcher({
  open,
  headerHeight,
  spaces,
  currentSpaceId,
  onClose,
  onSelectSpace,
  onLongPressSpace,
  children
}: SpaceSwitcherProps) {
  const { colors, elevation } = useTheme()
  const { push } = useNav()
  const insets = useSafeAreaInsets()
  const { visible, progress, reduceMotion } = useOverlayTransition(open)

  if (!visible) return null

  return (
    <Modal transparent statusBarTranslucent navigationBarTranslucent animationType="none" onRequestClose={onClose}>
      <Animated.View
        style={[StyleSheet.absoluteFill, { opacity: reduceMotion ? 1 : progress }]}
        pointerEvents={open ? 'auto' : 'none'}
        importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
        accessibilityViewIsModal={open}
        onAccessibilityEscape={onClose}
      >
        <Pressable
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Dismiss space switcher"
        />
        <View
          pointerEvents="box-none"
          style={[
            styles.position,
            {
              top: insets.top + headerHeight + spacing.xs,
              bottom: insets.bottom + spacing.sm,
              left: insets.left,
              right: insets.right
            }
          ]}
        >
          <View
            accessibilityRole="menu"
            accessibilityLabel="Switch space"
            style={[styles.menu, elevation.overlay, { backgroundColor: colors.paper2, borderColor: colors.border }]}
          >
            <ScrollView style={styles.spaceList}>
              {spaces.map((space) => {
                const selected = space.spaceId === currentSpaceId
                const personal = space.kind === 'personal'
                const Icon = personal ? LockKeyhole : UsersRound
                const subtitle = spaceSubtitle(space)
                return (
                  <Pressable
                    key={space.spaceId}
                    style={[styles.row, selected && { backgroundColor: colors.selected }]}
                    accessibilityRole="menuitem"
                    accessibilityLabel={`${space.name}, ${subtitle}`}
                    accessibilityHint={personal ? undefined : 'Long press to manage space'}
                    accessibilityActions={personal ? undefined : [{ name: 'manageSpace', label: 'Manage space' }]}
                    onAccessibilityAction={
                      personal
                        ? undefined
                        : ({ nativeEvent }) => {
                            if (nativeEvent.actionName === 'manageSpace') onLongPressSpace(space)
                          }
                    }
                    accessibilityState={{ selected }}
                    onPress={() => {
                      onSelectSpace(space.spaceId)
                      onClose()
                    }}
                    onLongPress={personal ? undefined : () => onLongPressSpace(space)}
                  >
                    <Icon {...ICON} color={colors.text} />
                    <View style={styles.copy}>
                      <Text style={[styles.name, { color: colors.text }]}>{space.name}</Text>
                      <Text style={[styles.subtitle, { color: colors.textMuted }]}>{subtitle}</Text>
                    </View>
                    {selected ? <Check {...ICON} color={colors.text} /> : null}
                  </Pressable>
                )
              })}
            </ScrollView>
            <View style={[styles.footer, { borderColor: colors.border }]}>
              {commands.map(({ label, route, Icon }) => (
                <Pressable
                  key={route}
                  style={styles.row}
                  accessibilityRole="menuitem"
                  accessibilityLabel={label}
                  onPress={() => {
                    onClose()
                    void push(route)
                  }}
                >
                  <Icon {...ICON} color={colors.textMuted} />
                  <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        </View>
      </Animated.View>
      {children}
    </Modal>
  )
}

const styles = StyleSheet.create({
  position: { position: 'absolute', paddingStart: spacing.xxxl, paddingEnd: spacing.sm },
  menu: {
    maxWidth: 320,
    flexShrink: 1,
    borderRadius: corner.popover,
    borderWidth: 1,
    paddingVertical: spacing.xs
  },
  spaceList: { flexGrow: 0, flexShrink: 1 },
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs
  },
  copy: { flex: 1, minWidth: 0, gap: spacing.tight },
  name: { fontSize: textSize.body, lineHeight: 22, fontWeight: textWeight.semibold },
  subtitle: { fontSize: textSize.ui, lineHeight: 20 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth },
  label: { flexShrink: 1, fontSize: textSize.body, lineHeight: 22 }
})
