// @peernotes/shared — design tokens.
//
// The colour palette (3 themes x 4 accents x 6 device colours), fonts, type
// scale and CSS emission live in ./palette (zod-free, so apps can import it
// directly); it is re-exported here. Below is the typed token *tree* used by
// the theme schema (theme.ts) and the MCP resource; its default values are
// derived from the palette's light theme so there is one source of colour.
//
// Platforms turn these into CSS variables (desktop + editor WebView) and a
// React Native theme object. Keep this file free of DOM/React/RN imports.

import { z } from 'zod'
import { accentColors, accentNames, resolveVariant, typeScale, motionMs } from './palette'

export * from './palette'

const L = resolveVariant('default', 'light')
const LA = accentColors.teal.light

/**
 * A CSS color: hex (3–8 digits) or an rgb()/rgba()/hsl()/hsla() functional form.
 * Tokens mostly use hex; hairline borders and semantic fills use low-alpha rgba().
 */
export const cssColor = z
  .string()
  .regex(
    /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla)\([^)]*\))$/,
    'expected a CSS color (hex or rgb()/rgba()/hsl()/hsla())'
  )

/** Font token ids — keep in sync with `typographySchema.shape.fonts` below. */
export const fontIds = ['ui', 'sourceSerif4', 'jetbrainsMono'] as const

/** Accent ids: teal (default), iris, plum, graphite. */
export const accentIds = accentNames

export const typographySchema = z.object({
  /** Canonical font family names per token id (Inter Variable; Source Serif 4; JetBrains Mono). */
  fonts: z.object({
    ui: z.string().min(1),
    sourceSerif4: z.string().min(1),
    jetbrainsMono: z.string().min(1)
  }),
  /** Type scale in px (12, 13, 14, 16, 18, 22, 28, 34). */
  sizes: z.array(z.number().positive()),
  /** Font weights (400/500/600). */
  weights: z.object({
    regular: z.number().int().min(100).max(900),
    medium: z.number().int().min(100).max(900),
    semibold: z.number().int().min(100).max(900)
  }),
  /** Editor base: Inter Variable 16 px / 1.65. */
  editor: z.object({
    fontSize: z.number().positive(),
    lineHeight: z.number().positive()
  }),
  /** Note headings (H1 28, H2 22, H3 18, H4–H6 16, weight 600). */
  headings: z.object({
    h1: z.number().positive(),
    h2: z.number().positive(),
    h3: z.number().positive(),
    h4: z.number().positive(),
    h5: z.number().positive(),
    h6: z.number().positive(),
    weight: z.number().int().min(100).max(900)
  }),
  /** Tabular figures in lists. */
  tabularNumbers: z.boolean()
})

const accentEntry = z.object({
  name: z.string().min(1),
  hex: cssColor
})

const semanticEntry = z.object({
  /** For text/icons on the soft background. */
  fg: cssColor,
  /** Soft fill for callouts/badges (low-alpha tint over the surface). */
  bg: cssColor
})

export const colorSchema = z.object({
  /** 12-step neutral warm-gray ramp, lightest (0) → darkest (11). */
  neutral: z.array(cssColor).length(12),
  /** Text on surfaces; secondary ≥ 4.5:1 and muted ≥ 3:1 on the app surface. */
  text: z.object({
    primary: cssColor,
    secondary: cssColor,
    muted: cssColor
  }),
  /** The one accent color. Default preset: "Ink blue". */
  accent: accentEntry,
  /** Selectable accents (default "Ink blue" + 8 presets). */
  accentPresets: z.object({
    inkBlue: accentEntry,
    blue: accentEntry,
    indigo: accentEntry,
    violet: accentEntry,
    rose: accentEntry,
    orange: accentEntry,
    amber: accentEntry,
    green: accentEntry,
    teal: accentEntry
  }),
  /** Semantic colors (success/warning/danger). */
  semantic: z.object({
    success: semanticEntry,
    warning: semanticEntry,
    danger: semanticEntry
  }),
  /** Muted 10-color tag palette. */
  tags: z.array(cssColor).length(10)
})

export const surfacesSchema = z.object({
  /** Window/app background. */
  app: cssColor,
  /** Sidebar: one step darker in light themes, one step lighter in dark. */
  sidebar: cssColor,
  /** Editor canvas: the pure surface. */
  editor: cssColor,
  /** Popovers: elevated surface. */
  popover: cssColor,
  /** Hairline border color at low alpha. */
  border: cssColor,
  /** Hairline border width in px (1). */
  borderWidth: z.number().positive(),
  /** Popover shadow (0 8px 24px rgba(0,0,0,.08)). */
  shadow: z.string().min(1)
})

export const spacingSchema = z.object({
  /** The 4-px grid unit. */
  unit: z.number().positive(),
  /** Spacing scale on the grid (4, 8, 12, 16, 20, 24, 32, 48). */
  scale: z.array(z.number().positive())
})

export const radiusSchema = z.object({
  /** Controls (6). */
  control: z.number().nonnegative(),
  /** Cards (10). */
  card: z.number().nonnegative(),
  /** Popovers (10). */
  popover: z.number().nonnegative(),
  /** Dialogs (14). */
  dialog: z.number().nonnegative()
})

export const densitySchema = z.object({
  /** Default density (Comfortable). */
  default: z.enum(['comfortable', 'compact']),
  /** Row heights in px (Comfortable 28, Compact 24). */
  rowHeight: z.object({
    comfortable: z.number().positive(),
    compact: z.number().positive()
  })
})

export const motionSchema = z.object({
  /** Durations in ms (120 hover/press, 180 panels/menus, 240 dialogs). */
  fast: z.number().positive(),
  base: z.number().positive(),
  slow: z.number().positive(),
  /** Ease-out. */
  easing: z.string().min(1),
  /** Subtle enter transition: fade + 4-px slide. */
  enterSlide: z.number().nonnegative(),
  /** Respect the OS reduced-motion setting. */
  respectReducedMotion: z.boolean()
})

export const iconsSchema = z.object({
  /** Icon set (Lucide). */
  library: z.string().min(1),
  /** Icon size in lists (16 px). */
  list: z.number().positive(),
  /** Icon size in toolbars (18 px). */
  toolbar: z.number().positive(),
  /** Stroke width (1.75). */
  stroke: z.number().positive()
})

/** The full design-token tree. Themes override a deep partial of this. */
export const tokensSchema = z.object({
  typography: typographySchema,
  color: colorSchema,
  surfaces: surfacesSchema,
  spacing: spacingSchema,
  radius: radiusSchema,
  density: densitySchema,
  motion: motionSchema,
  icons: iconsSchema
})

export type Tokens = z.infer<typeof tokensSchema>

/**
 * Default design tokens — the light, warm-gray "Paper" look that the
 * built-in Paper theme (theme.ts) uses. Contrast intent (WCAG): primary text
 * ≥ 4.5:1, secondary text ≥ 4.5:1, muted text/UI ≥ 3:1, accent-as-link ≥ 4.5:1
 * on the surfaces below.
 */
export const tokens: Tokens = {
  typography: {
    fonts: {
      ui: 'Atkinson Hyperlegible Next',
      sourceSerif4: 'Source Serif 4',
      jetbrainsMono: 'JetBrains Mono'
    },
    sizes: [typeScale.small, typeScale.ui, typeScale.body, typeScale.h3, typeScale.h2, typeScale.h1, typeScale.title],
    weights: { regular: 400, medium: 500, semibold: 600 },
    editor: { fontSize: typeScale.body, lineHeight: 1.65 },
    headings: { h1: typeScale.h1, h2: typeScale.h2, h3: typeScale.h3, h4: 16, h5: 16, h6: 16, weight: 600 },
    tabularNumbers: true
  },
  color: {
    // Warm gray (hue ~40°), 12 steps.
    neutral: [
      '#FDFDFC',
      '#F7F7F4',
      '#EFEDE9',
      '#E5E3DE',
      '#D8D6D0',
      '#C2C0B9',
      '#A6A49D',
      '#8B8983',
      '#6F6D67',
      '#57554F',
      '#403E3A',
      '#282724'
    ],
    text: {
      primary: L.ink,
      secondary: L.ink2,
      muted: L.ink3
    },
    accent: { name: 'Teal', hex: LA.accent },
    accentPresets: {
      inkBlue: { name: 'Ink blue', hex: '#3056D3' },
      blue: { name: 'Blue', hex: '#2563EB' },
      indigo: { name: 'Indigo', hex: '#4F46E5' },
      violet: { name: 'Violet', hex: '#7C3AED' },
      rose: { name: 'Rose', hex: '#C81E4B' },
      orange: { name: 'Orange', hex: '#C2410C' },
      amber: { name: 'Amber', hex: '#B45309' },
      green: { name: 'Green', hex: '#047857' },
      teal: { name: 'Teal', hex: LA.accent }
    },
    semantic: {
      success: { fg: L.success, bg: L.successSoft },
      warning: { fg: L.warning, bg: L.warningSoft },
      danger: { fg: L.danger, bg: L.dangerSoft }
    },
    tags: ['#B3453C', '#C0622D', '#9C7C1C', '#4E7A46', '#2E7A72', '#3D6CB8', '#5558A8', '#7A4FA8', '#B14E75', '#6F6D67']
  },
  surfaces: {
    app: L.paper2,
    sidebar: L.paper2,
    editor: L.paper,
    popover: L.paper,
    border: L.rule,
    borderWidth: 1,
    shadow: L.shadow
  },
  spacing: {
    unit: 4,
    scale: [4, 8, 12, 16, 20, 24, 32, 48]
  },
  radius: { control: 6, card: 10, popover: 10, dialog: 14 },
  density: {
    default: 'comfortable',
    rowHeight: { comfortable: 28, compact: 24 }
  },
  motion: {
    fast: motionMs.fast,
    base: motionMs.base,
    slow: motionMs.slow,
    easing: 'ease-out',
    enterSlide: 4,
    respectReducedMotion: true
  },
  icons: { library: 'lucide', list: 16, toolbar: 18, stroke: 1.75 }
}
