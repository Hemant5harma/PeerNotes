// @peernotes/shared — theme schema + built-in themes.
//
// A theme is { id, name, mode ('light' | 'dark' | 'both'), tokens (a subset /
// deep override of the design tokens in tokens.ts), snippets?: string[] }.
// Built-ins: Paper (default light), Graphite (default dark), Sepia, Fjord
// (Nord-ish), High contrast. User themes live in the Personal space
// (theme.put) and validate against `themeSchema` before use.
//
// Contrast intent (WCAG AA, aspirational): primary text ≥ 4.5:1 and secondary
// text ≥ 4.5:1 on the theme's surfaces; muted text/UI ≥ 3:1; accent ≥ 4.5:1
// when used as link text.

import { z } from 'zod'
import { tokens, tokensSchema } from './tokens'

/** Token overrides: every design token, each individually optional. */
export const themeTokensSchema = z.deepPartial(tokensSchema)

export const themeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  /** 'light' = tuned for light surfaces, 'dark' = dark surfaces, 'both' = adapts. */
  mode: z.enum(['light', 'dark', 'both']),
  tokens: themeTokensSchema,
  /** Enabled CSS-snippet ids applied on top of the tokens. */
  snippets: z.array(z.string()).optional()
})

export type Theme = z.infer<typeof themeSchema>
export type ThemeMode = Theme['mode']

/**
 * Parse and validate an unknown theme payload (e.g. from sync or MCP input).
 * Throws a `z.ZodError` when the payload is not a valid theme.
 */
export function validateTheme(input: unknown): Theme {
  return themeSchema.parse(input)
}

export type BuiltinThemeId = 'paper' | 'graphite' | 'sepia' | 'fjord' | 'highContrast'

/** Paper is the default light theme. */
export const defaultThemeId: BuiltinThemeId = 'paper'

/** Light warm grays — Paper *is* the default token set. */
const paper: Theme = {
  id: 'paper',
  name: 'Paper',
  mode: 'light',
  tokens: {
    color: tokens.color,
    surfaces: tokens.surfaces
  }
}

/** Dark grays. */
const graphite: Theme = {
  id: 'graphite',
  name: 'Graphite',
  mode: 'dark',
  tokens: {
    color: {
      neutral: [
        '#F0F0EF',
        '#DCDCDA',
        '#C2C2C0',
        '#9A9A97',
        '#747471',
        '#5A5A57',
        '#464644',
        '#383836',
        '#2C2C2A',
        '#232322',
        '#1B1B19',
        '#141413'
      ],
      text: {
        primary: '#F0F0EF', // neutral 0
        secondary: '#C2C2C0', // neutral 2
        muted: '#9A9A97' // neutral 3
      },
      accent: { name: 'Ink blue', hex: '#82A5FF' },
      // Accent presets re-tuned for dark surfaces so picked accents stay readable.
      accentPresets: {
        inkBlue: { name: 'Ink blue', hex: '#82A5FF' },
        blue: { name: 'Blue', hex: '#5CA8FF' },
        indigo: { name: 'Indigo', hex: '#8E95F8' },
        violet: { name: 'Violet', hex: '#A78BFA' },
        rose: { name: 'Rose', hex: '#FB7185' },
        orange: { name: 'Orange', hex: '#FF9A57' },
        amber: { name: 'Amber', hex: '#FBBF24' },
        green: { name: 'Green', hex: '#4ADE80' },
        teal: { name: 'Teal', hex: '#2DD4BF' }
      },
      semantic: {
        success: { fg: '#5BC46D', bg: 'rgba(91, 196, 109, 0.16)' },
        warning: { fg: '#D9A62E', bg: 'rgba(217, 166, 46, 0.14)' },
        danger: { fg: '#F26A5B', bg: 'rgba(242, 106, 91, 0.16)' }
      },
      tags: [
        '#D96A5F',
        '#E08A52',
        '#C9A23F',
        '#6FBF82',
        '#5BB8B0',
        '#7A9BDD',
        '#8B8FD4',
        '#AA86D4',
        '#D97AA0',
        '#9A9890'
      ]
    },
    surfaces: {
      app: '#1B1B19',
      sidebar: '#232322', // one step lighter in dark
      editor: '#1E1E1C',
      popover: '#2C2C2A',
      border: 'rgba(240, 239, 236, 0.14)',
      borderWidth: 1,
      shadow: '0 8px 24px rgba(0,0,0,.40)'
    }
  }
}

/** Warm beige / sepia reading tones. Light theme; semantic colors inherit from the base set. */
const sepia: Theme = {
  id: 'sepia',
  name: 'Sepia',
  mode: 'light',
  tokens: {
    color: {
      neutral: [
        '#FBF7EC',
        '#F6F0E0',
        '#EFE6CE',
        '#E4D7B4',
        '#D5C49B',
        '#BEA87C',
        '#A08C60',
        '#87744E',
        '#6E5D3C',
        '#574832',
        '#403423',
        '#2A2314'
      ],
      text: {
        primary: '#2A2314', // neutral 11
        secondary: '#574832', // neutral 9
        muted: '#6E5D3C' // neutral 8
      },
      accent: { name: 'Rust', hex: '#8C4A2F' }
    },
    surfaces: {
      app: '#F4EDDA',
      sidebar: '#ECE2C8', // one step darker in light
      editor: '#FAF5E9', // pure surface
      popover: '#FFFDF6',
      border: 'rgba(42, 35, 20, 0.14)',
      borderWidth: 1,
      shadow: '0 8px 24px rgba(0,0,0,.08)'
    }
  }
}

/** Cool blue-gray dark theme, Nord-inspired. */
const fjord: Theme = {
  id: 'fjord',
  name: 'Fjord',
  mode: 'dark',
  tokens: {
    color: {
      neutral: [
        '#ECEFF4',
        '#E5E9F0',
        '#D8DEE9',
        '#BFC9DC',
        '#A2AFC7',
        '#8395B4',
        '#5E81AC',
        '#4C566A',
        '#434C5E',
        '#3B4252',
        '#2E3440',
        '#252B36'
      ],
      text: {
        primary: '#ECEFF4', // neutral 0
        secondary: '#D8DEE9', // neutral 2
        muted: '#A2AFC7' // neutral 4
      },
      accent: { name: 'Frost', hex: '#88C0D0' },
      // Nord frost/aurora accents, brightened to stay readable on polar-night surfaces.
      accentPresets: {
        inkBlue: { name: 'Ink blue', hex: '#81A1C1' },
        blue: { name: 'Blue', hex: '#8FBCBB' },
        indigo: { name: 'Indigo', hex: '#9AA8D8' },
        violet: { name: 'Violet', hex: '#B48EAD' },
        rose: { name: 'Rose', hex: '#D4878F' },
        orange: { name: 'Orange', hex: '#D08770' },
        amber: { name: 'Amber', hex: '#EBCB8B' },
        green: { name: 'Green', hex: '#A3BE8C' },
        teal: { name: 'Teal', hex: '#88C0D0' }
      },
      semantic: {
        success: { fg: '#A3BE8C', bg: 'rgba(163, 190, 140, 0.16)' },
        warning: { fg: '#EBCB8B', bg: 'rgba(235, 203, 139, 0.14)' },
        danger: { fg: '#D4878F', bg: 'rgba(191, 97, 106, 0.20)' }
      },
      tags: [
        '#BF616A',
        '#D08770',
        '#EBCB8B',
        '#A3BE8C',
        '#8FBCBB',
        '#88C0D0',
        '#81A1C1',
        '#5E81AC',
        '#B48EAD',
        '#C9A9DE'
      ]
    },
    surfaces: {
      app: '#2E3440',
      sidebar: '#3B4252', // one step lighter in dark
      editor: '#2E3440',
      popover: '#434C5E',
      border: 'rgba(216, 222, 233, 0.14)',
      borderWidth: 1,
      shadow: '0 8px 24px rgba(0,0,0,.40)'
    }
  }
}

/** Pure black/white with strong contrast and high-vis accents. */
const highContrast: Theme = {
  id: 'highContrast',
  name: 'High contrast',
  mode: 'dark',
  tokens: {
    color: {
      neutral: [
        '#FFFFFF',
        '#EBEBEB',
        '#D6D6D6',
        '#BFBFBF',
        '#A6A6A6',
        '#8C8C8C',
        '#737373',
        '#595959',
        '#404040',
        '#2B2B2B',
        '#161616',
        '#000000'
      ],
      text: {
        primary: '#FFFFFF', // neutral 0
        secondary: '#E6E6E6',
        muted: '#C9C9C9' // still ≥ 10:1 on black
      },
      accent: { name: 'High-vis yellow', hex: '#FFD400' },
      accentPresets: {
        inkBlue: { name: 'Ink blue', hex: '#7DD8FF' },
        blue: { name: 'Blue', hex: '#4DD2FF' },
        indigo: { name: 'Indigo', hex: '#9FA8FF' },
        violet: { name: 'Violet', hex: '#C9A0FF' },
        rose: { name: 'Rose', hex: '#FF7A9C' },
        orange: { name: 'Orange', hex: '#FF9E57' },
        amber: { name: 'Amber', hex: '#FFE066' },
        green: { name: 'Green', hex: '#3DF07C' },
        teal: { name: 'Teal', hex: '#2EE6CF' }
      },
      semantic: {
        success: { fg: '#00E676', bg: 'rgba(0, 230, 118, 0.18)' },
        warning: { fg: '#FFE066', bg: 'rgba(255, 224, 102, 0.14)' },
        danger: { fg: '#FF5C5C', bg: 'rgba(255, 92, 92, 0.18)' }
      },
      tags: [
        '#FF6B6B',
        '#FFA94D',
        '#FFD43B',
        '#69DB7C',
        '#38D9A9',
        '#4DABF7',
        '#748FFC',
        '#B197FC',
        '#F783AC',
        '#CED4DA'
      ]
    },
    surfaces: {
      app: '#000000',
      sidebar: '#161616', // one step lighter in dark
      editor: '#000000', // pure surface
      popover: '#1C1C1C',
      border: 'rgba(255, 255, 255, 0.45)', // clearly visible hairlines
      borderWidth: 1,
      shadow: '0 8px 24px rgba(0,0,0,.50)'
    }
  }
}

/** The five built-in themes. */
export const builtinThemes: Record<BuiltinThemeId, Theme> = {
  paper,
  graphite,
  sepia,
  fjord,
  highContrast
}
