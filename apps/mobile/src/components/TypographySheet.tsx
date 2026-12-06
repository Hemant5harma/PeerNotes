import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AccessibilityInfo,
  Animated,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native'
import { Check, Minus, Plus, X } from 'lucide-react-native'

import { settingsSchema } from '@peernotes/shared/settings'
import { getSetting, stepTypographyNumber, useSetting, type TypographyNumberKey } from '../settings'
import { useTheme } from '../theme'
import { radii, space, type, weight } from '../theme/tokens'

const SLIDE_MS = 160
const fontFamilies = { serif: 'serif', sans: 'sans-serif', mono: 'monospace' } as const
const writingFont = settingsSchema['appearance.writingFont']
type WritingFont = (typeof writingFont.options)[number]
const viewOptions = { live: 'Live', source: 'Source', reading: 'Reading' } as const
export type NoteView = keyof typeof viewOptions

export function TypographySheet({
  open,
  onClose,
  view,
  onViewChange
}: {
  open: boolean
  onClose: () => void
  view: NoteView
  onViewChange: (view: NoteView) => void
}) {
  const { colors } = useTheme()
  const [size, setSize] = useSetting<number>('appearance.mobileTextSize')
  const [spacing, setSpacing] = useSetting<number>('appearance.lineSpacing')
  const [margins, setMargins] = useSetting<number>('appearance.margins')
  const [font, setFont] = useSetting<WritingFont>('appearance.writingFont')
  const [typewriter, setTypewriter] = useSetting<boolean>('editor.typewriterScrolling')
  const [focus, setFocus] = useSetting<boolean>('editor.focusMode')

  const [slide] = useState(() => new Animated.Value(0))
  const reduceMotion = useRef(true)
  useEffect(() => {
    let active = true
    let changed = false
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      changed = true
      reduceMotion.current = enabled
      if (enabled) slide.setValue(0)
    })
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (enabled) => {
        if (active && !changed) reduceMotion.current = enabled
      },
      () => {
        // Keep the immediate transition if the system preference is unavailable.
      }
    )
    return () => {
      active = false
      subscription.remove()
    }
  }, [slide])

  const settle = useCallback(() => {
    if (reduceMotion.current) {
      slide.setValue(0)
      return
    }
    Animated.timing(slide, { toValue: 0, duration: SLIDE_MS, useNativeDriver: true }).start()
  }, [slide])

  useEffect(() => {
    if (!open) return
    if (!reduceMotion.current) slide.setValue(space.xl)
    settle()
    return () => slide.stopAnimation()
  }, [open, settle, slide])

  const drag = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, { dx, dy }) => dy > space.sm && dy > Math.abs(dx),
        onPanResponderMove: (_, { dy }) => {
          slide.setValue(Math.max(0, dy))
        },
        onPanResponderRelease: (_, { dy, vy }) => {
          if (dy >= space.xxxl || vy > 0.5) onClose()
          else settle()
        },
        onPanResponderTerminate: settle
      }),
    [onClose, settle, slide]
  )

  if (!open) return null

  const steppers: {
    key: TypographyNumberKey
    value: number
    display: string
    setValue: (value: number) => Promise<void>
  }[] = [
    { key: 'appearance.mobileTextSize', value: size, display: `${size} sp`, setValue: setSize },
    { key: 'appearance.lineSpacing', value: spacing, display: `${spacing.toFixed(1)}×`, setValue: setSpacing },
    { key: 'appearance.margins', value: margins, display: `${margins} dp`, setValue: setMargins }
  ]
  const toggles = [
    { key: 'editor.typewriterScrolling', checked: typewriter, setChecked: setTypewriter },
    { key: 'editor.focusMode', checked: focus, setChecked: setFocus }
  ] as const
  const rule = { borderColor: colors.border }

  return (
    <Modal transparent animationType="none" visible={open} onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss Typography"
          onPress={onClose}
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
        />
        <Animated.View
          accessibilityViewIsModal
          style={[styles.sheet, { backgroundColor: colors.paper, transform: [{ translateY: slide }] }]}
        >
          <View {...drag.panHandlers} style={[styles.header, rule]}>
            <View style={[styles.handle, { backgroundColor: colors.borderStrong }]} />
            <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
              Typography
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close Typography"
              onPress={onClose}
              style={styles.iconButton}
            >
              <X size={20} strokeWidth={1.75} color={colors.text} />
            </Pressable>
          </View>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
            <View style={styles.viewSection}>
              <Text style={[styles.label, { color: colors.text }]}>View</Text>
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel="View"
                style={[styles.segments, { borderColor: colors.borderStrong }]}
              >
                {(Object.keys(viewOptions) as NoteView[]).map((option) => {
                  const checked = view === option
                  const label = viewOptions[option]
                  return (
                    <Pressable
                      key={option}
                      accessibilityRole="radio"
                      accessibilityLabel={label}
                      accessibilityState={{ checked }}
                      onPress={() => onViewChange(option)}
                      style={[
                        styles.segment,
                        {
                          backgroundColor: checked ? colors.selected : colors.paper,
                          borderColor: checked ? colors.accent : colors.paper
                        }
                      ]}
                    >
                      <Text style={[styles.segmentLabel, checked && styles.selectedLabel, { color: colors.text }]}>
                        {label}
                      </Text>
                    </Pressable>
                  )
                })}
              </View>
            </View>
            <View style={[styles.preview, rule, { backgroundColor: colors.paper2, paddingHorizontal: margins }]}>
              <Text
                style={{
                  color: colors.text,
                  fontFamily: fontFamilies[font],
                  fontSize: size,
                  lineHeight: size * spacing,
                  includeFontPadding: false
                }}
              >
                Take the first ferry to Cacilhas. The city looks different from the water.
              </Text>
            </View>
            {steppers.map(({ key, value, display, setValue }) => {
              const { label } = settingsSchema[key]
              const button = (direction: -1 | 1) => {
                const Icon = direction === -1 ? Minus : Plus
                const disabled = stepTypographyNumber(key, value, direction) === value
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${direction === -1 ? 'Decrease' : 'Increase'} ${label.toLowerCase()}`}
                    accessibilityState={{ disabled }}
                    disabled={disabled}
                    onPress={() => {
                      const current = getSetting<number>(key)
                      const next = stepTypographyNumber(key, current, direction)
                      if (next !== current) void setValue(next)
                    }}
                    style={styles.iconButton}
                  >
                    <Icon size={20} strokeWidth={1.75} color={disabled ? colors.textHint : colors.text} />
                  </Pressable>
                )
              }
              return (
                <View key={key} style={[styles.row, styles.stepRow, rule]}>
                  <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
                  <View style={styles.stepper}>
                    {button(-1)}
                    <Text accessibilityLiveRegion="polite" style={[styles.stepValue, { color: colors.text }]}>
                      {display}
                    </Text>
                    {button(1)}
                  </View>
                </View>
              )
            })}
            <View style={styles.fontSection}>
              <Text style={[styles.label, { color: colors.text }]}>{writingFont.label}</Text>
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel={writingFont.label}
                style={[styles.segments, { borderColor: colors.borderStrong }]}
              >
                {writingFont.options.map((option) => {
                  const checked = option === font
                  const label = writingFont.optionLabels[option]
                  return (
                    <Pressable
                      key={option}
                      accessibilityRole="radio"
                      accessibilityLabel={label}
                      accessibilityState={{ checked }}
                      onPress={() => {
                        if (!checked) void setFont(option)
                      }}
                      style={[
                        styles.segment,
                        {
                          backgroundColor: checked ? colors.selected : colors.paper,
                          borderColor: checked ? colors.accent : colors.paper
                        }
                      ]}
                    >
                      <Text
                        style={[
                          styles.segmentLabel,
                          option !== 'sans' && { fontFamily: fontFamilies[option] },
                          checked && styles.selectedLabel,
                          { color: colors.text }
                        ]}
                      >
                        {label}
                      </Text>
                    </Pressable>
                  )
                })}
              </View>
            </View>
            {toggles.map(({ key, checked, setChecked }) => {
              const { label } = settingsSchema[key]
              return (
                <Pressable
                  key={key}
                  accessibilityRole="switch"
                  accessibilityLabel={label}
                  accessibilityState={{ checked }}
                  onPress={() => void setChecked(!getSetting<boolean>(key))}
                  style={[styles.row, styles.toggleRow, rule]}
                >
                  <Text style={[styles.toggleLabel, { color: colors.text }]}>{label}</Text>
                  <View
                    style={[
                      styles.track,
                      {
                        alignItems: checked ? 'flex-end' : 'flex-start',
                        backgroundColor: checked ? colors.accent : colors.paper2,
                        borderColor: checked ? colors.accent : colors.borderStrong
                      }
                    ]}
                  >
                    <View style={[styles.thumb, { backgroundColor: checked ? colors.onAccent : colors.borderStrong }]}>
                      {checked && <Check size={16} strokeWidth={1.75} color={colors.accent} />}
                    </View>
                  </View>
                </Pressable>
              )
            })}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  sheet: {
    maxHeight: '100%',
    borderTopLeftRadius: radii.dialog,
    borderTopRightRadius: radii.dialog
  },
  header: {
    minHeight: 64,
    paddingTop: space.sm,
    paddingStart: space.lg,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1
  },
  handle: {
    position: 'absolute',
    alignSelf: 'center',
    top: space.xs + space.tight,
    start: '50%',
    marginStart: -space.lg,
    width: space.xxl,
    height: space.xs,
    borderRadius: radii.pill
  },
  title: {
    flex: 1,
    fontSize: type.title,
    lineHeight: 28,
    fontWeight: weight.semibold
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1
  },
  content: {
    paddingTop: space.md,
    paddingHorizontal: space.lg,
    paddingBottom: space.lg
  },
  preview: {
    borderWidth: 1,
    borderRadius: radii.card,
    paddingVertical: space.md
  },
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1
  },
  stepRow: {
    flexWrap: 'wrap',
    columnGap: space.sm,
    paddingVertical: space.xs
  },
  label: {
    fontSize: type.body,
    lineHeight: 22,
    fontWeight: weight.semibold
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    marginStart: 'auto'
  },
  stepValue: {
    minWidth: space.xxxl,
    fontSize: type.ui,
    lineHeight: 20,
    textAlign: 'center',
    fontVariant: ['tabular-nums']
  },
  iconButton: {
    minWidth: space.xxxl,
    minHeight: space.xxxl,
    alignItems: 'center',
    justifyContent: 'center'
  },
  fontSection: {
    paddingTop: space.lg,
    gap: space.sm
  },
  viewSection: { gap: space.sm, marginBottom: space.md },
  segments: {
    flexDirection: 'row',
    borderWidth: 1,
    borderRadius: radii.control
  },
  segment: {
    flex: 1,
    minWidth: space.xxxl,
    minHeight: space.xxxl,
    justifyContent: 'center',
    padding: space.xs,
    borderWidth: 1,
    borderRadius: radii.control
  },
  segmentLabel: {
    fontSize: type.ui,
    lineHeight: 20,
    textAlign: 'center'
  },
  selectedLabel: {
    fontWeight: weight.semibold,
    textDecorationLine: 'underline'
  },
  toggleRow: {
    gap: space.sm,
    paddingVertical: space.xs
  },
  toggleLabel: {
    flex: 1,
    fontSize: type.body,
    lineHeight: 22
  },
  track: {
    justifyContent: 'center',
    width: 40,
    height: space.xl,
    paddingHorizontal: space.tight,
    borderWidth: 1,
    borderRadius: radii.pill
  },
  thumb: {
    width: 20,
    height: 20,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: radii.pill
  }
})
