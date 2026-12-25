import React, { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { AccessibilityInfo, useColorScheme } from 'react-native'

import {
  defaultAccent,
  resolveFamilyAccent,
  resolveVariant,
  hasVariant,
  fontStacks,
  type AccentName,
  type ThemeFamilyId,
  type ThemeVariant,
  type ThemeModeSetting
} from '@peernotes/shared/palette'
import { useSetting } from '../settings'
import { customPalette, decodeTheme } from '@peernotes/shared/custom-theme'
import { isThemeFamilyId } from '@peernotes/shared/palette'
import { nativeElevation, radii, space, type, weight, type NativeElevation } from './tokens'

export type ThemeColors = {
  bg: string
  bgElevated: string
  paper: string
  paper2: string
  paperHover: string
  inputBg: string
  card: string
  text: string
  textMuted: string
  textHint: string
  border: string
  borderStrong: string
  primary: string
  primaryHover: string
  onPrimary: string
  accent: string
  accentHover: string
  onAccent: string
  selected: string
  danger: string
  warning: string
  success: string
  dangerSoft: string
  warningSoft: string
  successSoft: string
  scrim: string
  shadow: string
  devices: Record<string, string>
}

export type SyncColors = {
  grey: string
  blue: string
  amber: string
  green: string
  red: string
}

export type Fonts = {
  writing: string
  ui: string
  mono: string
}

export type Theme = {
  reduceMotion: boolean
  scheme: 'light' | 'dark'
  family: ThemeFamilyId
  mode: ThemeModeSetting
  variant: ThemeVariant
  accent: AccentName
  colors: ThemeColors
  fonts: Fonts
  sync: SyncColors
  /** Text sizes (tokens.ts). */
  type: typeof type
  /** Font weights (tokens.ts). */
  weight: typeof weight
  /** 4-pt spacing scale (tokens.ts). */
  space: typeof space
  /** Corner radii (tokens.ts). */
  radii: typeof radii
  /** Native shadows tinted by this theme's shadow token. */
  elevation: { raised: NativeElevation; overlay: NativeElevation }
}

const ThemeContext = createContext<Theme | null>(null)

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const systemScheme = useColorScheme()
  const [reduced] = useSetting<boolean>('appearance.reduceMotion')
  const [systemReduced, setSystemReduced] = useState(true)
  useEffect(() => {
    let active = true
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      active = false
      setSystemReduced(enabled)
    })
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (enabled) => {
        if (active) setSystemReduced(enabled)
      },
      () => {}
    )
    return () => {
      active = false
      subscription.remove()
    }
  }, [])
  const reduceMotion = systemReduced || reduced
  const [choice = 'default'] = useSetting<string>('appearance.theme')
  const personal = useMemo(() => decodeTheme(choice), [choice])
  const family = isThemeFamilyId(choice) ? choice : 'default'
  const [mode = 'system'] = useSetting<ThemeModeSetting>('appearance.mode')
  const [accent = defaultAccent] = useSetting<AccentName>('appearance.accent')
  const [writingFont = 'serif'] = useSetting<'serif' | 'sans' | 'mono'>('appearance.writingFont')

  const scheme: ThemeVariant = useMemo(() => {
    if (mode === 'system') return systemScheme === 'dark' ? 'dark' : 'light'
    return mode
  }, [mode, systemScheme])

  const variant: ThemeVariant = useMemo(() => {
    if (hasVariant(family, scheme)) return scheme
    return hasVariant(family, scheme === 'light' ? 'dark' : 'light') ? (scheme === 'light' ? 'dark' : 'light') : 'light'
  }, [family, scheme])

  const theme = useMemo<Theme>(() => {
    const { t, a } = personal
      ? customPalette(personal[variant], variant)
      : {
          t: resolveVariant(family, variant),
          a: resolveFamilyAccent(family, variant, accent)
        }
    const writingStack =
      writingFont === 'sans' ? fontStacks.sans : writingFont === 'mono' ? fontStacks.mono : fontStacks.serif

    return {
      reduceMotion,
      scheme,
      family,
      mode,
      variant,
      accent,
      colors: {
        bg: t.paper2,
        bgElevated: t.paper,
        paper: t.paper,
        paper2: t.paper2,
        paperHover: t.paperHover,
        inputBg: t.paper,
        card: t.paper,
        text: t.ink,
        textMuted: t.ink2,
        textHint: t.ink3,
        border: t.rule,
        borderStrong: t.ruleStrong,
        primary: a.accent,
        primaryHover: a.accentHover,
        onPrimary: a.onAccent,
        accent: a.accent,
        accentHover: a.accentHover,
        onAccent: a.onAccent,
        selected: a.selected,
        danger: t.danger,
        warning: t.warning,
        success: t.success,
        dangerSoft: t.dangerSoft,
        warningSoft: t.warningSoft,
        successSoft: t.successSoft,
        scrim: t.scrim,
        shadow: t.shadow,
        devices: t.devices
      },
      fonts: {
        writing: writingStack,
        ui: fontStacks.ui,
        mono: fontStacks.mono
      },
      type,
      weight,
      space,
      radii,
      elevation: {
        raised: nativeElevation(t.shadow, 'raised'),
        overlay: nativeElevation(t.shadow, 'overlay')
      },
      sync: {
        grey: t.ink3,
        blue: a.accent,
        amber: t.warning,
        green: t.success,
        red: t.danger
      }
    }
  }, [family, variant, accent, writingFont, scheme, mode, personal, reduceMotion])

  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>
}

export function useTheme(): Theme {
  const ctx = useContext(ThemeContext)
  if (ctx === null) {
    throw new Error('useTheme must be used within a ThemeProvider')
  }
  return ctx
}
