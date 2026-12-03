// Mobile design tokens: type, spacing, radii and
// elevation. Pure TypeScript with no React or React Native imports, so the
// Node tests can load it. ThemeProvider (./index.tsx) exposes these on
// useTheme(); screens read them from there instead of hand-set values.

import { radii as sharedRadii } from '@peernotes/shared/palette'

/** Five text sizes in dp. The OS font scale still applies on top. */
export const type = {
  /** Onboarding and other big titles. */
  display: 28,
  /** Screen headers, dialog titles. */
  title: 20,
  /** Rows, inputs, buttons, body text. */
  body: 16,
  /** Secondary text, excerpts, meta. */
  ui: 14,
  /** Section labels, timestamps, badges. */
  small: 12
} as const

/** Two weights. React Native wants them as strings. */
export const weight = {
  regular: '400',
  semibold: '600'
} as const

/**
 * 4-pt spacing scale. `tight` (2) is only for the gap between stacked text
 * lines (title and excerpt, label and caption).
 */
export const space = {
  tight: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 48
} as const

/** Corner radii: the shared desktop radii plus a fully rounded pill. */
export const radii = {
  ...sharedRadii,
  pill: 999
} as const

export type ElevationLevel = 'raised' | 'overlay'

export type NativeElevation = {
  shadowColor: string
  shadowOpacity: number
  shadowRadius: number
  shadowOffset: { width: number; height: number }
  elevation: number
}

const LEVELS: Record<
  ElevationLevel,
  { y: number; radius: number; elevation: number; alphaScale: number; alphaCap: number }
> = {
  raised: { y: 2, radius: 6, elevation: 3, alphaScale: 1.5, alphaCap: 0.35 },
  overlay: { y: 8, radius: 24, elevation: 8, alphaScale: 1, alphaCap: 1 }
}

const NONE: NativeElevation = {
  shadowColor: 'transparent',
  shadowOpacity: 0,
  shadowRadius: 0,
  shadowOffset: { width: 0, height: 0 },
  elevation: 0
}

/**
 * Turn a theme's CSS `box-shadow` token (for example
 * `0 8px 24px rgba(21, 25, 31, 0.12)`) into React Native shadow props for one
 * elevation level, keeping the theme's tint. A ring (blur 0, as the
 * high-contrast families use) or anything unparseable gives no shadow: the
 * element keeps its border instead.
 */
export function nativeElevation(shadowCss: string, level: ElevationLevel): NativeElevation {
  const m =
    /^\s*(-?[\d.]+)(?:px)?\s+(-?[\d.]+)(?:px)?\s+([\d.]+)(?:px)?(?:\s+(-?[\d.]+)(?:px)?)?\s+rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)/i.exec(
      shadowCss
    )
  if (m === null) return NONE
  const blur = Number(m[3])
  if (!(blur > 0)) return NONE
  const [r, g, b] = [m[5], m[6], m[7]].map((v) => Math.round(Number(v)))
  const alpha = m[8] === undefined ? 1 : Number(m[8])
  if (!Number.isFinite(alpha) || alpha <= 0) return NONE
  const l = LEVELS[level]
  return {
    shadowColor: `rgb(${r}, ${g}, ${b})`,
    shadowOpacity: Math.min(l.alphaCap, Math.round(alpha * l.alphaScale * 1000) / 1000),
    shadowRadius: l.radius,
    shadowOffset: { width: 0, height: l.y },
    elevation: l.elevation
  }
}
