// @peernotes/shared — the colour palette.
//
// This is the ONE place colour literals live (besides generated CSS). A theme
// FAMILY has a light and/or a dark variant (see
// `themeFamilies` and docs/user/themes.md). Desktop turns this into CSS custom
// properties with `themeCss()` (apps/desktop/src/themes.css is generated from
// it by scripts/gen-theme-css.mjs and checked by a test); mobile reads the
// objects directly.
//
// Rules, enforced by packages/shared/test/contrast.test.mjs:
//   ink on paper >= 7, ink-2 on paper and paper-2 >= 4.5, ink-3 >= 3,
//   accent on paper and paper-2 >= 4.5, text on an accent button >= 4.5,
//   device colours on paper and paper-2 >= 3. All thresholds are higher for
//   the high-contrast family (ink-2/ink-3 >= 7, devices >= 4.5, accent and
//   onAccent >= 7). "Real black" is never used for text: `ink` is the darkest
//   text colour. A palette that fails is adjusted, never the threshold.
//
// Community palettes use the official published values (see `source` and
// docs/user/themes.md for licences); values that cannot reach a threshold were
// adjusted — the deviations are listed in docs/user/themes.md.
//
// Pure data + pure helpers: no DOM, React or zod imports.

export const themeFamilyIds = [
  'default',
  'clay',
  'paper',
  'nord',
  'catppuccin',
  'rosepine',
  'gruvbox',
  'solarized',
  'tokyonight',
  'dracula',
  'github',
  'oled',
  'harbour',
  'dusk',
  'high-contrast'
] as const
export type ThemeFamilyId = (typeof themeFamilyIds)[number]

/** The two variants a family can have. */
export const themeModes = ['light', 'dark'] as const
export type ThemeVariant = (typeof themeModes)[number]

/** `appearance.mode` values (the system variant follows the OS). */
export const themeModeSettings = ['system', 'light', 'dark'] as const
export type ThemeModeSetting = (typeof themeModeSettings)[number]

/** User-facing family labels (settings.ts reuses them for option labels). */
export const themeFamilyLabels: Record<ThemeFamilyId, string> = {
  default: 'PeerNotes',
  clay: 'Clay',
  paper: 'Paper',
  nord: 'Nord',
  catppuccin: 'Catppuccin',
  rosepine: 'Rosé Pine',
  gruvbox: 'Gruvbox',
  solarized: 'Solarized',
  tokyonight: 'Tokyo Night',
  dracula: 'Dracula',
  github: 'GitHub',
  oled: 'OLED black',
  harbour: 'Harbour',
  dusk: 'Dusk',
  'high-contrast': 'High contrast'
}

export const accentNames = ['teal', 'iris', 'plum', 'graphite'] as const
export type AccentName = (typeof accentNames)[number]

export const deviceColorIds = ['iris', 'moss', 'amber', 'rose', 'sky', 'plum'] as const
export type DeviceColorId = (typeof deviceColorIds)[number]

/** Colours that depend on the theme only. */
export interface ThemeColors {
  /** Editor, dialogs. */
  paper: string
  /** Sidebar, note list, title bar. */
  paper2: string
  /** Hover rows. */
  paperHover: string
  /** Dividers (decorative hairlines). */
  rule: string
  /** Borders of controls (inputs, buttons): >= 3:1 on paper (WCAG 1.4.11). */
  ruleStrong: string
  ink: string
  ink2: string
  /** Hints and timestamps; never for essential text (>= 3:1; 7:1 in high contrast). */
  ink3: string
  danger: string
  warning: string
  success: string
  dangerSoft: string
  warningSoft: string
  successSoft: string
  /** Modal backdrop. */
  scrim: string
  /** Popover / dialog shadow (a full box-shadow value). */
  shadow: string
  /** Device colours. */
  devices: Record<DeviceColorId, string>
}

/** Colours that depend on theme and accent. */
export interface AccentColors {
  /** Links, primary button, focus ring. */
  accent: string
  accentHover: string
  /** Text/icon colour on an accent-filled button. */
  onAccent: string
  /** Selected row tint (the row also gets a 3 px accent bar). */
  selected: string
}

// ---------- device colours shared per mode ----------
// Device identity colours are a PeerNotes concept, not part of any
// community palette; every family reuses the per-mode set, re-tinted only if
// a contrast check fails (none does today).

const devicesLight: Record<DeviceColorId, string> = {
  iris: '#5B6CF0',
  moss: '#3E8E41',
  amber: '#B87406',
  rose: '#D14D72',
  sky: '#1E88C7',
  plum: '#8E5BB5'
}
const devicesDark: Record<DeviceColorId, string> = {
  iris: '#8591FF',
  moss: '#5FB462',
  amber: '#D9982B',
  rose: '#EC7092',
  sky: '#4AA8E0',
  plum: '#B38AD6'
}
const devicesHighContrastLight: Record<DeviceColorId, string> = {
  iris: '#3A48C8',
  moss: '#1F6B22',
  amber: '#805000',
  rose: '#A81F48',
  sky: '#0B5C8F',
  plum: '#6A3A94'
}
// Deeper set for light variants whose surfaces are darker than the default
// theme's (Tokyo Night Day, Gruvbox light): the standard light chips fall
// below 3:1 there.
const devicesLightDeep: Record<DeviceColorId, string> = {
  iris: '#4E5BE6',
  moss: '#357F38',
  amber: '#9C6105',
  rose: '#B84363',
  sky: '#1773AB',
  plum: '#7C4FA0'
}

/** Colours per family variant. Values from the official palettes; anything adjusted is marked in docs/user/themes.md. */
export interface ThemeFamily {
  id: ThemeFamilyId
  label: string
  /** Light variant colours (absent in dark-only families). */
  light?: ThemeColors
  /** Dark variant colours (absent in light-only families). */
  dark?: ThemeColors
  /** Accent shown when <html> has no data-accent (first paint) and in the picker card. */
  defaultAccent: AccentName
  /**
   * Family-owned accent colours per variant. When set, the family keeps this
   * accent and the user-selectable accents do not apply to it.
   */
  accents?: { light?: AccentColors; dark?: AccentColors }
  /** Writing font this family is designed around (undefined = user's choice). */
  writingFont?: 'serif' | 'sans'
  /** Licence of the source palette. */
  licence: string
  /** Where the values come from. */
  source: string
}

export const themeFamilies: Record<ThemeFamilyId, ThemeFamily> = {
  default: {
    id: 'default',
    label: 'PeerNotes',
    light: {
      paper: '#FCFCFD',
      paper2: '#F2F4F7',
      paperHover: '#E9ECF1',
      rule: '#E1E5EB',
      ruleStrong: '#80899A',
      ink: '#1B2333',
      ink2: '#586174',
      ink3: '#788192',
      danger: '#C33A3A',
      warning: '#9A5F00',
      success: '#2F7D4A',
      dangerSoft: '#FCEFEF',
      warningSoft: '#FBF0DC',
      successSoft: '#EBF6EF',
      scrim: 'rgba(21, 25, 31, 0.45)',
      shadow: '0 8px 24px rgba(21, 25, 31, 0.12)',
      devices: devicesLight
    },
    dark: {
      paper: '#15191F',
      paper2: '#1B2028',
      paperHover: '#232933',
      rule: '#2A313C',
      ruleStrong: '#66708A',
      ink: '#E6E9EE',
      ink2: '#A2AAB8',
      ink3: '#80899A',
      danger: '#EF7070',
      warning: '#E0A82E',
      success: '#5CC285',
      dangerSoft: '#3A2024',
      warningSoft: '#372D17',
      successSoft: '#1B3328',
      scrim: 'rgba(0, 0, 0, 0.6)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.55)',
      devices: devicesDark
    },
    defaultAccent: 'teal',
    licence: 'PeerNotes (own palette)',
    source: 'packages/shared/src/palette.ts'
  },
  clay: {
    id: 'clay',
    label: 'Clay',
    light: {
      paper: '#FAF9F5',
      paper2: '#F0EEE6',
      paperHover: '#E8E6DC',
      rule: '#E3E1D8',
      ruleStrong: '#83816F',
      ink: '#1F1E1D',
      ink2: '#5E5D59',
      ink3: '#87867F',
      danger: '#C03A34',
      warning: '#8A6120',
      success: '#4A7349',
      dangerSoft: '#F8ECE8',
      warningSoft: '#F6EEDC',
      successSoft: '#E9EFE5',
      scrim: 'rgba(31, 30, 29, 0.45)',
      shadow: '0 8px 24px rgba(31, 30, 29, 0.12)',
      devices: devicesLight
    },
    dark: {
      paper: '#262624',
      paper2: '#1F1E1D',
      paperHover: '#30302E',
      rule: '#3D3D3A',
      ruleStrong: '#8F8D85',
      ink: '#F5F4EE',
      ink2: '#C2C0B6',
      ink3: '#9C9A92',
      danger: '#EF7070',
      warning: '#E0A82E',
      success: '#5CC285',
      dangerSoft: '#3B2725',
      warningSoft: '#363020',
      successSoft: '#1D2F26',
      scrim: 'rgba(0, 0, 0, 0.6)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.55)',
      devices: devicesDark
    },
    // Family accent (the terracotta): Clay keeps its own accent in both
    // variants; the user accent colours do not apply to this family.
    accents: {
      light: { accent: '#A84E38', accentHover: '#8F4230', onAccent: '#FFFFFF', selected: '#F3E3DC' },
      dark: { accent: '#D97757', accentHover: '#E08A6D', onAccent: '#262624', selected: '#3A2E28' }
    },
    defaultAccent: 'teal',
    writingFont: 'serif',
    licence: 'PeerNotes (own palette)',
    source: 'packages/shared/src/palette.ts'
  },
  paper: {
    id: 'paper',
    label: 'Paper',
    light: {
      paper: '#FAF5E9',
      paper2: '#F1EAD8',
      paperHover: '#E9E2CC',
      rule: '#E3DCC3',
      ruleStrong: '#857D64',
      ink: '#2A2314',
      ink2: '#574832',
      ink3: '#6E5D3C',
      danger: '#A04036',
      warning: '#7A5D14',
      success: '#516B3C',
      dangerSoft: '#F5E0D9',
      warningSoft: '#F2E9CF',
      successSoft: '#E9ECD5',
      scrim: 'rgba(42, 35, 20, 0.45)',
      shadow: '0 8px 24px rgba(42, 35, 20, 0.12)',
      devices: devicesLight
    },
    dark: {
      paper: '#221D14',
      paper2: '#2A2419',
      paperHover: '#352E20',
      rule: '#3A3325',
      ruleStrong: '#8A7D5C',
      ink: '#EDE6D3',
      ink2: '#B3A98D',
      ink3: '#8C8268',
      danger: '#E58A80',
      warning: '#D9B45C',
      success: '#93B87C',
      dangerSoft: '#3A2822',
      warningSoft: '#34301E',
      successSoft: '#263021',
      scrim: 'rgba(0, 0, 0, 0.6)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.55)',
      devices: devicesDark
    },
    defaultAccent: 'teal',
    writingFont: 'serif',
    licence: 'PeerNotes (own palette)',
    source: 'packages/shared/src/palette.ts'
  },
  nord: {
    id: 'nord',
    label: 'Nord',
    light: {
      paper: '#ECEFF4',
      paper2: '#E5E9F0',
      paperHover: '#DCE2EA',
      rule: '#D8DEE9',
      ruleStrong: '#4C566A',
      ink: '#2E3440',
      ink2: '#3B4252',
      ink3: '#4C566A',
      danger: '#A34850',
      warning: '#6F5A2E',
      success: '#3F6C3A',
      dangerSoft: '#F1E3E5',
      warningSoft: '#EAE4D2',
      successSoft: '#DFE8DA',
      scrim: 'rgba(46, 52, 64, 0.45)',
      shadow: '0 8px 24px rgba(46, 52, 64, 0.12)',
      devices: devicesLight
    },
    dark: {
      paper: '#2E3440',
      paper2: '#3B4252',
      paperHover: '#434D5F',
      rule: '#434C5E',
      ruleStrong: '#8996B5',
      ink: '#ECEFF4',
      ink2: '#D8DEE9',
      ink3: '#81A1C1',
      danger: '#E6A3AB',
      warning: '#EBCB8B',
      success: '#A3BE8C',
      dangerSoft: '#443A44',
      warningSoft: '#403C2E',
      successSoft: '#33413A',
      scrim: 'rgba(0, 0, 0, 0.6)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.55)',
      devices: devicesDark
    },
    defaultAccent: 'iris',
    licence: 'MIT (Nord, Arctic Ice Studio)',
    source: 'https://www.nordtheme.com/docs/colors-and-palettes'
  },
  catppuccin: {
    id: 'catppuccin',
    label: 'Catppuccin',
    light: {
      paper: '#EFF1F5',
      paper2: '#E6E9EF',
      paperHover: '#DCE0E8',
      rule: '#CCD0DA',
      ruleStrong: '#7C7F93',
      ink: '#3E4155',
      ink2: '#4C4F69',
      ink3: '#5C5F77',
      danger: '#CC0F36',
      warning: '#805600',
      success: '#256B2A',
      dangerSoft: '#FBE5EA',
      warningSoft: '#F6EDD6',
      successSoft: '#DFEBDF',
      scrim: 'rgba(220, 224, 232, 0.7)',
      shadow: '0 8px 24px rgba(76, 79, 105, 0.12)',
      devices: devicesLight
    },
    dark: {
      paper: '#1E1E2E',
      paper2: '#181825',
      paperHover: '#313244',
      rule: '#313244',
      ruleStrong: '#7F849C',
      ink: '#CDD6F4',
      ink2: '#BAC2DE',
      ink3: '#A6ADC8',
      danger: '#F38BA8',
      warning: '#F9E2AF',
      success: '#A6E3A1',
      dangerSoft: '#3B2530',
      warningSoft: '#3A3524',
      successSoft: '#273528',
      scrim: 'rgba(17, 17, 27, 0.7)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.55)',
      devices: devicesDark
    },
    defaultAccent: 'plum',
    licence: 'MIT (Catppuccin)',
    source: 'https://github.com/catppuccin/palette (palette.json v1.8.0)'
  },
  rosepine: {
    id: 'rosepine',
    label: 'Rosé Pine',
    light: {
      paper: '#FFFAF3',
      paper2: '#FAF4ED',
      paperHover: '#F2E9E1',
      rule: '#E8DFD2',
      ruleStrong: '#797593',
      ink: '#464261',
      ink2: '#625D7D',
      ink3: '#797593',
      danger: '#A34F66',
      warning: '#8F6113',
      success: '#286983',
      dangerSoft: '#F8E8E9',
      warningSoft: '#F5EEDB',
      successSoft: '#E3ECEA',
      scrim: 'rgba(70, 66, 97, 0.4)',
      shadow: '0 8px 24px rgba(70, 66, 97, 0.12)',
      devices: devicesLight
    },
    dark: {
      paper: '#191724',
      paper2: '#1F1D2E',
      paperHover: '#26233A',
      rule: '#232034',
      ruleStrong: '#6E6A86',
      ink: '#E0DEF4',
      ink2: '#908CAA',
      ink3: '#6E6A86',
      danger: '#EB6F92',
      warning: '#F6C177',
      success: '#9CCFD8',
      dangerSoft: '#36222E',
      warningSoft: '#332E20',
      successSoft: '#1F3339',
      scrim: 'rgba(25, 23, 36, 0.7)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.55)',
      devices: devicesDark
    },
    defaultAccent: 'plum',
    licence: 'MIT (Rosé Pine)',
    source: 'https://github.com/rose-pine/palette (palette.json)'
  },
  gruvbox: {
    id: 'gruvbox',
    label: 'Gruvbox',
    light: {
      paper: '#FBF1C7',
      paper2: '#EBDBB2',
      paperHover: '#E4D8B0',
      rule: '#D5C4A1',
      ruleStrong: '#7C6F64',
      ink: '#282828',
      ink2: '#3C3836',
      ink3: '#665C54',
      danger: '#9D0006',
      warning: '#7A5A0C',
      success: '#5D580A',
      dangerSoft: '#F4DED6',
      warningSoft: '#F3ECD2',
      successSoft: '#E5E9C2',
      scrim: 'rgba(40, 40, 40, 0.45)',
      shadow: '0 8px 24px rgba(40, 40, 40, 0.12)',
      devices: devicesLightDeep
    },
    dark: {
      paper: '#282828',
      paper2: '#3C3836',
      paperHover: '#47413A',
      rule: '#3C3836',
      ruleStrong: '#A89984',
      ink: '#EBDBB2',
      ink2: '#D5C4A1',
      ink3: '#BDAE93',
      danger: '#FF7B62',
      warning: '#FABD2F',
      success: '#B8BB26',
      dangerSoft: '#3D1F1A',
      warningSoft: '#3A331C',
      successSoft: '#2B331C',
      scrim: 'rgba(0, 0, 0, 0.6)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.55)',
      devices: devicesDark
    },
    defaultAccent: 'teal',
    licence: 'MIT/X11 (gruvbox, morhetz)',
    source: 'https://github.com/morhetz/gruvbox (colors/gruvbox.vim)'
  },
  solarized: {
    id: 'solarized',
    label: 'Solarized',
    light: {
      paper: '#FDF6E3',
      paper2: '#EEE8D5',
      paperHover: '#E5DECB',
      rule: '#E3DCC6',
      ruleStrong: '#586E75',
      ink: '#002B36',
      ink2: '#073642',
      ink3: '#586E75',
      danger: '#C13331',
      warning: '#7A5A00',
      success: '#526300',
      dangerSoft: '#F6E9DE',
      warningSoft: '#F6F0DE',
      successSoft: '#EBF1DD',
      scrim: 'rgba(0, 43, 54, 0.4)',
      shadow: '0 8px 24px rgba(0, 43, 54, 0.12)',
      devices: devicesLight
    },
    dark: {
      paper: '#002B36',
      paper2: '#073642',
      paperHover: '#10404E',
      rule: '#0A3844',
      ruleStrong: '#93A1A1',
      ink: '#FDF6E3',
      ink2: '#93A1A1',
      ink3: '#839496',
      danger: '#FF6B68',
      warning: '#D9A400',
      success: '#A8C400',
      dangerSoft: '#241B1E',
      warningSoft: '#2A240F',
      successSoft: '#1A2A0E',
      scrim: 'rgba(0, 0, 0, 0.7)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.55)',
      devices: devicesDark
    },
    defaultAccent: 'teal',
    licence: 'MIT (Solarized, Ethan Schoonover)',
    source: 'https://github.com/altercation/solarized'
  },
  tokyonight: {
    id: 'tokyonight',
    label: 'Tokyo Night',
    light: {
      paper: '#E1E2E7',
      paper2: '#D0D5E3',
      paperHover: '#D3D8E7',
      rule: '#C9CDDD',
      ruleStrong: '#565F89',
      ink: '#1B3A7E',
      ink2: '#2E4E9E',
      ink3: '#565F89',
      danger: '#A6262D',
      warning: '#6F5220',
      success: '#296048',
      dangerSoft: '#F3DEE1',
      warningSoft: '#E3E1D0',
      successSoft: '#D9E5DC',
      scrim: 'rgba(55, 96, 191, 0.35)',
      shadow: '0 8px 24px rgba(27, 58, 126, 0.12)',
      devices: devicesLightDeep
    },
    dark: {
      paper: '#1A1B26',
      paper2: '#16161E',
      paperHover: '#292E42',
      rule: '#232840',
      ruleStrong: '#737AA2',
      ink: '#C0CAF5',
      ink2: '#A9B1D6',
      ink3: '#737AA2',
      danger: '#F7768E',
      warning: '#E0AF68',
      success: '#9ECE6A',
      dangerSoft: '#322338',
      warningSoft: '#33301F',
      successSoft: '#26332A',
      scrim: 'rgba(0, 0, 0, 0.6)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.55)',
      devices: devicesDark
    },
    defaultAccent: 'iris',
    licence: 'MIT (Tokyo Night, folke)',
    source: 'https://github.com/folke/tokyonight.nvim'
  },
  dracula: {
    id: 'dracula',
    label: 'Dracula',
    dark: {
      paper: '#282A36',
      paper2: '#21222C',
      paperHover: '#44475A',
      rule: '#34384A',
      ruleStrong: '#6272A4',
      ink: '#F8F8F2',
      ink2: '#DCDCCF',
      ink3: '#6272A4',
      danger: '#FF5555',
      warning: '#F1FA8C',
      success: '#50FA7B',
      dangerSoft: '#351E2B',
      warningSoft: '#4A4614',
      successSoft: '#1C3A26',
      scrim: 'rgba(0, 0, 0, 0.6)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.55)',
      devices: devicesDark
    },
    defaultAccent: 'plum',
    licence: 'MIT (Dracula)',
    source: 'https://spec.draculatheme.com/'
  },
  github: {
    id: 'github',
    label: 'GitHub',
    light: {
      paper: '#FFFFFF',
      paper2: '#F6F8FA',
      paperHover: '#EFF2F5',
      rule: '#D1D9E0',
      ruleStrong: '#6E7781',
      ink: '#1F2328',
      ink2: '#59636E',
      ink3: '#6E7781',
      danger: '#CF222E',
      warning: '#9A6700',
      success: '#1A7F37',
      dangerSoft: '#FFEBE9',
      warningSoft: '#FFF8C5',
      successSoft: '#DAFBE1',
      scrim: 'rgba(140, 149, 158, 0.4)',
      shadow: '0 8px 24px rgba(31, 35, 40, 0.12)',
      devices: devicesLight
    },
    dark: {
      paper: '#0D1117',
      paper2: '#161B22',
      paperHover: '#21262D',
      rule: '#30363D',
      ruleStrong: '#8B949E',
      ink: '#E6EDF3',
      ink2: '#8B949E',
      ink3: '#6E7681',
      danger: '#F85149',
      warning: '#D29922',
      success: '#3FB950',
      dangerSoft: '#2E181D',
      warningSoft: '#2B2410',
      successSoft: '#122B1B',
      scrim: 'rgba(1, 4, 9, 0.7)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.55)',
      devices: devicesDark
    },
    defaultAccent: 'iris',
    licence: 'MIT (GitHub Primer)',
    source: 'https://primer.style/foundations/color'
  },
  harbour: {
    id: 'harbour',
    label: 'Harbour',
    defaultAccent: 'teal',
    licence: 'PeerNotes',
    source: 'packages/shared/src/palette.ts',
    dark: {
      paper: '#162526',
      paper2: '#101B1C',
      paperHover: '#203233',
      rule: '#324445',
      ruleStrong: '#738686',
      ink: '#F2F4EA',
      ink2: '#BACCC8',
      ink3: '#90A8A4',
      danger: '#FF938D',
      warning: '#E8BC76',
      success: '#75D599',
      dangerSoft: '#432927',
      warningSoft: '#383020',
      successSoft: '#173528',
      scrim: 'rgba(0, 0, 0, 0.6)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.5)',
      devices: devicesDark
    },
    accents: { dark: { accent: '#85DCC3', accentHover: '#9CE9D3', onAccent: '#101B1C', selected: '#25413C' } }
  },
  dusk: {
    id: 'dusk',
    label: 'Dusk',
    defaultAccent: 'plum',
    licence: 'PeerNotes',
    source: 'packages/shared/src/palette.ts',
    dark: {
      paper: '#231F2B',
      paper2: '#1B1821',
      paperHover: '#332E3D',
      rule: '#433E4E',
      ruleStrong: '#867E95',
      ink: '#F9F5EE',
      ink2: '#D0C8DB',
      ink3: '#A298B3',
      danger: '#FFA2A6',
      warning: '#F0C67C',
      success: '#8CDAB8',
      dangerSoft: '#432435',
      warningSoft: '#392D24',
      successSoft: '#203431',
      scrim: 'rgba(0, 0, 0, 0.6)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.5)',
      devices: devicesDark
    },
    accents: { dark: { accent: '#C7B3FA', accentHover: '#D4C5FF', onAccent: '#1B1821', selected: '#413653' } }
  },
  oled: {
    id: 'oled',
    label: 'OLED black',
    dark: {
      paper: '#000000',
      paper2: '#0A0A0A',
      paperHover: '#151515',
      rule: '#1E1E1E',
      ruleStrong: '#737373',
      ink: '#F5F5F5',
      ink2: '#B8B8B8',
      ink3: '#8A8A8A',
      danger: '#FF6E6E',
      warning: '#EBCB8B',
      success: '#6BCB77',
      dangerSoft: '#2B1418',
      warningSoft: '#282313',
      successSoft: '#10251A',
      scrim: 'rgba(0, 0, 0, 0.75)',
      shadow: '0 8px 28px rgba(0, 0, 0, 0.9)',
      devices: devicesDark
    },
    defaultAccent: 'graphite',
    licence: 'PeerNotes (own palette)',
    source: 'packages/shared/src/palette.ts'
  },
  'high-contrast': {
    id: 'high-contrast',
    label: 'High contrast',
    light: {
      paper: '#FFFFFF',
      paper2: '#F1F3F6',
      paperHover: '#DDE1E8',
      rule: '#4B5567',
      ruleStrong: '#2B3342',
      ink: '#0B1220',
      ink2: '#232B3B',
      ink3: '#3A4457',
      danger: '#8F1D1D',
      warning: '#6B4200',
      success: '#1A5C32',
      dangerSoft: '#F6DADA',
      warningSoft: '#F5E4C4',
      successSoft: '#D3EBDB',
      scrim: 'rgba(11, 18, 32, 0.7)',
      shadow: '0 0 0 2px #2B3342',
      devices: devicesHighContrastLight
    },
    dark: {
      paper: '#000000',
      paper2: '#0A0A0A',
      paperHover: '#1A1A1A',
      rule: '#E6E6E6',
      ruleStrong: '#FFFFFF',
      ink: '#FFFFFF',
      ink2: '#E6E6E6',
      ink3: '#D4D4D4',
      danger: '#FF7A7A',
      warning: '#FFD400',
      success: '#63F175',
      dangerSoft: '#2A0A0A',
      warningSoft: '#2A2400',
      successSoft: '#052A0E',
      scrim: 'rgba(0, 0, 0, 0.85)',
      shadow: '0 0 0 2px #FFFFFF',
      devices: devicesDark
    },
    defaultAccent: 'teal',
    licence: 'PeerNotes (own palette)',
    source: 'packages/shared/src/palette.ts'
  }
}

/** Families in table order (settings cards and docs use this order). */
export const themeFamilyList: ThemeFamily[] = themeFamilyIds.map((id) => themeFamilies[id])

/** Does `id` have a `mode` variant? */
export function hasVariant(id: ThemeFamilyId, mode: ThemeVariant): boolean {
  return themeFamilies[id][mode] !== undefined
}

/** The variant `mode` resolves to; a family that lacks it uses the one it has. */
export function resolveVariant(id: ThemeFamilyId, mode: ThemeVariant): ThemeColors {
  const family = themeFamilies[id]
  const colors = family[mode] ?? (mode === 'light' ? family.dark : family.light)
  if (colors === undefined) throw new Error(`theme family ${id} has no variants`)
  return colors
}

/** True when `value` is a theme family id. */
export function isThemeFamilyId(value: unknown): value is ThemeFamilyId {
  return typeof value === 'string' && (themeFamilyIds as readonly string[]).includes(value)
}

/** True when `value` is an `appearance.mode` value. */
export function isThemeModeSetting(value: unknown): value is ThemeModeSetting {
  return typeof value === 'string' && (themeModeSettings as readonly string[]).includes(value)
}

/**
 * The four user-selectable accents. The light entries must hold 4.5:1 on the
 * darkest community light surface (Tokyo Night
 * Day bg_dark #D0D5E3), not just on the default theme's paper.
 */
/** The accent sets of each accent name: light, dark and the stronger high-contrast set. */
export type AccentVariant = 'light' | 'dark' | 'high-contrast'

const accentSets: Record<AccentName, Record<AccentVariant, AccentColors>> = {
  teal: {
    light: { accent: '#075E5A', accentHover: '#054B47', onAccent: '#FCFCFD', selected: '#E3F1F0' },
    dark: { accent: '#45C4BB', accentHover: '#66D8CF', onAccent: '#15191F', selected: '#1D3433' },
    'high-contrast': { accent: '#005753', accentHover: '#003D3A', onAccent: '#FFFFFF', selected: '#CFE8E6' }
  },
  iris: {
    light: { accent: '#4737CE', accentHover: '#3A2CB8', onAccent: '#FCFCFD', selected: '#E8E8FB' },
    dark: { accent: '#A1AAFF', accentHover: '#B7BDFF', onAccent: '#15191F', selected: '#262A4B' },
    'high-contrast': { accent: '#2F27B8', accentHover: '#211B8C', onAccent: '#FFFFFF', selected: '#DADCF8' }
  },
  plum: {
    light: { accent: '#8A2C9E', accentHover: '#732284', onAccent: '#FCFCFD', selected: '#F3E6F6' },
    dark: { accent: '#DD97EE', accentHover: '#E8B2F4', onAccent: '#15191F', selected: '#3A2442' },
    'high-contrast': { accent: '#6E1E82', accentHover: '#52155F', onAccent: '#FFFFFF', selected: '#EBD5F0' }
  },
  graphite: {
    light: { accent: '#4A5363', accentHover: '#343B47', onAccent: '#FCFCFD', selected: '#E6E9EE' },
    dark: { accent: '#B4BCC9', accentHover: '#D0D6DF', onAccent: '#15191F', selected: '#2A313C' },
    'high-contrast': { accent: '#2B3340', accentHover: '#1A2029', onAccent: '#FFFFFF', selected: '#D8DCE3' }
  }
}

/** The accent of `family`'s `mode` variant for user accent `user` (internal). */
function familyAccentFor(id: ThemeFamilyId, mode: ThemeVariant, user: AccentName): AccentColors {
  const family = themeFamilies[id]
  if (family.accents !== undefined) {
    const own = family.accents[mode] ?? (mode === 'light' ? family.accents.dark : family.accents.light)
    if (own !== undefined) return own
  }
  // The high-contrast family uses the strong accent set in its light variant
  // and the bright dark-mode set in its dark variant.
  if (id === 'high-contrast') return accentSets[user][mode === 'dark' ? 'dark' : 'high-contrast']
  return accentSets[user][mode]
}

export const accentColors: Record<AccentName, Record<AccentVariant, AccentColors>> = accentSets

export const defaultAccent: AccentName = 'teal'

/**
 * The accent colours of `family`'s `mode` variant: the family-owned accent
 * when the family defines one, otherwise the user-selected accent (or the
 * family's default when the user has not picked one). The high-contrast
 * family always uses the high-contrast accent set.
 */
export function resolveFamilyAccent(
  id: ThemeFamilyId,
  mode: ThemeVariant,
  user: AccentName = themeFamilies[id].defaultAccent
): AccentColors {
  return familyAccentFor(id, mode, user)
}

// ---------- type, space, motion (theme independent) ----------

export const fontStacks = {
  /** UI: Atkinson Hyperlegible Next, Devanagari fallback. */
  ui: '"Atkinson Hyperlegible Next Variable", "Noto Sans Devanagari Variable", "Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif',
  /** Writing, default: Source Serif 4. */
  serif: '"Source Serif 4 Variable", "Noto Serif Devanagari Variable", Georgia, "Times New Roman", serif',
  /** Writing alternative: the UI face. */
  sans: '"Atkinson Hyperlegible Next Variable", "Noto Sans Devanagari Variable", "Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif',
  /** Source mode and code: JetBrains Mono. */
  mono: '"JetBrains Mono Variable", "Noto Sans Devanagari Variable", ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace'
} as const

/** Desktop type scale in px. */
export const typeScale = {
  title: 30,
  h1: 26,
  h2: 21,
  h3: 18,
  body: 17,
  ui: 14,
  small: 12.5
} as const

export const radii = { control: 6, card: 10, popover: 10, dialog: 14 } as const

/** Motion in ms: 120-200 only. */
export const motionMs = { fast: 120, base: 160, slow: 200 } as const

// ---------- contrast helpers ----------

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  const full =
    h.length === 3
      ? h
          .split('')
          .map((c) => c + c)
          .join('')
      : h.slice(0, 6)
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number]
}

/** WCAG relative luminance of a #rrggbb colour. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio (1..21) between two #rrggbb colours. */
export function contrastRatio(a: string, b: string): number {
  const x = relativeLuminance(a)
  const y = relativeLuminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

// ---------- CSS emission ----------

/** Custom properties for the theme-only colours. */
export function themeVars(t: ThemeColors): Record<string, string> {
  const out: Record<string, string> = {
    '--paper': t.paper,
    '--paper-2': t.paper2,
    '--paper-hover': t.paperHover,
    '--rule': t.rule,
    '--rule-strong': t.ruleStrong,
    '--ink': t.ink,
    '--ink-2': t.ink2,
    '--ink-3': t.ink3,
    '--danger': t.danger,
    '--warning': t.warning,
    '--success': t.success,
    '--danger-soft': t.dangerSoft,
    '--warning-soft': t.warningSoft,
    '--success-soft': t.successSoft,
    '--scrim': t.scrim,
    '--shadow': t.shadow
  }
  for (const id of deviceColorIds) out[`--device-${id}`] = t.devices[id]
  return out
}

/** Custom properties for one accent in one theme. */
export function accentVars(a: AccentColors): Record<string, string> {
  return {
    '--accent': a.accent,
    '--accent-hover': a.accentHover,
    '--on-accent': a.onAccent,
    '--selected': a.selected
  }
}

function block(selector: string, vars: Record<string, string>): string {
  const lines = Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`)
  return `${selector} {\n${lines.join('\n')}\n}\n`
}

/** The accents that can be active in `family` (its own, or the four user accents). */
function familyAccentsFor(id: ThemeFamilyId): AccentName[] {
  return themeFamilies[id].accents !== undefined ? [] : [...accentNames]
}

/**
 * One family x mode block plus its `[data-accent]` overrides. `mode` is the
 * data-mode value; `variant` is the variant the colours come from (they
 * differ for dark-only families asked for light, and vice versa).
 */
function emitFamilyMode(id: ThemeFamilyId, mode: 'light' | 'dark' | 'system', variant: ThemeVariant): string {
  const t = resolveVariant(id, variant)
  const accent = resolveFamilyAccent(id, variant)
  const sel = `:root[data-theme="${id}"][data-mode="${mode}"]`
  const base = themeVars(t)
  for (const n of accentNames) base[`--swatch-${n}`] = accentColors[n][variant].accent
  let out = block(sel, { 'color-scheme': variant === 'dark' ? 'dark' : 'light', ...accentVars(accent), ...base })
  for (const n of familyAccentsFor(id)) {
    out += block(`${sel}[data-accent="${n}"]`, accentVars(accentColors[n][variant]))
  }
  return out
}

/** Indent a block for use inside a media query. */
function indented(css: string): string {
  return css.replace(/^/gm, '  ').replace(/\n {2}$/, '\n')
}

/**
 * The full generated stylesheet: custom properties for every family, variant
 * and accent, plus theme-independent tokens. `data-theme` (a family id) and
 * `data-mode` (system/light/dark) live on <html>. `data-mode="system"`
 * follows the OS through a prefers-color-scheme block; with no attributes at
 * all (before settings load) the default family light colours apply, and the
 * dark variant takes over inside `@media (prefers-color-scheme: dark)`.
 * Fixed `--preview-<family>-<mode>-*` variables feed the theme picker cards.
 */
export function themeCss(): string {
  let css = '/* GENERATED by scripts/gen-theme-css.mjs from packages/shared/src/palette.ts. Do not edit. */\n\n'

  // Theme-independent tokens.
  const statics: Record<string, string> = {
    '--font': fontStacks.ui,
    '--font-ui': fontStacks.ui,
    '--font-serif': fontStacks.serif,
    '--font-sans': fontStacks.sans,
    '--mono': fontStacks.mono,
    '--font-mono': fontStacks.mono,
    '--font-write': 'var(--font-serif)',
    '--pn-font': 'var(--font-write)',
    '--text-title': `${typeScale.title}px`,
    '--text-h1': `${typeScale.h1}px`,
    '--text-h2': `${typeScale.h2}px`,
    '--text-h3': `${typeScale.h3}px`,
    '--text-body': `${typeScale.body}px`,
    '--text-ui': `${typeScale.ui}px`,
    '--text-small': `${typeScale.small}px`,
    '--radius': `${radii.control}px`,
    '--radius-control': `${radii.control}px`,
    '--radius-card': `${radii.card}px`,
    '--radius-popover': `${radii.popover}px`,
    '--radius-dialog': `${radii.dialog}px`,
    '--motion-fast': `${motionMs.fast}ms`,
    '--motion-base': `${motionMs.base}ms`,
    '--motion-slow': `${motionMs.slow}ms`,
    '--ease': 'cubic-bezier(0.2, 0, 0, 1)',
    '--focus-width': '2px',
    '--focus-offset': '2px'
  }
  // Fixed previews for the theme cards (they must not follow the live theme).
  for (const id of themeFamilyIds) {
    for (const mode of themeModes) {
      const t = resolveVariant(id, mode)
      const accent = resolveFamilyAccent(id, mode)
      statics[`--preview-${id}-${mode}-paper`] = t.paper
      statics[`--preview-${id}-${mode}-ink`] = t.ink
      statics[`--preview-${id}-${mode}-accent`] = accent.accent
    }
  }
  const defaultLight = resolveVariant('default', 'light')
  const defaultDark = resolveVariant('default', 'dark')

  // Base: the default family's light variant, applied before any data-theme.
  const base = themeVars(defaultLight)
  for (const n of accentNames) base[`--swatch-${n}`] = accentColors[n].light.accent
  css += block(':root', {
    'color-scheme': 'light',
    ...statics,
    ...accentVars(accentColors[defaultAccent].light),
    ...base
  })
  css += '\n'

  // One section per family: explicit light and dark modes, then the system
  // mode (light outside the media query, dark inside it). Families with one
  // variant resolve every mode to it (docs/user/themes.md).
  for (const id of themeFamilyIds) {
    css += `/* ${themeFamilies[id].label} */\n`
    css += emitFamilyMode(id, 'light', hasVariant(id, 'light') ? 'light' : 'dark')
    css += emitFamilyMode(id, 'dark', hasVariant(id, 'dark') ? 'dark' : 'light')
    css += emitFamilyMode(id, 'system', hasVariant(id, 'light') ? 'light' : 'dark')
    css += '@media (prefers-color-scheme: dark) {\n'
    css += indented(emitFamilyMode(id, 'system', hasVariant(id, 'dark') ? 'dark' : 'light'))
    css += '}\n\n'
  }

  // Before the settings load <html> has no data-theme at all; follow the OS
  // anyway so dark-OS users do not get a light flash (main.js's
  // THEME_BACKGROUNDS does the same for the native window itself). No [data-accent]
  // overrides: data-accent arrives with the settings too.
  const preInit = themeVars(defaultDark)
  for (const n of accentNames) preInit[`--swatch-${n}`] = accentColors[n].dark.accent
  css += '/* No data-theme yet: follow the OS until the settings load. */\n'
  css += '@media (prefers-color-scheme: dark) {\n'
  css += indented(
    block(':root:not([data-theme])', {
      'color-scheme': 'dark',
      ...accentVars(accentColors[defaultAccent].dark),
      ...preInit
    })
  )
  css += '}\n\n'

  css += '/* High contrast: stronger focus ring everywhere in the family. */\n'
  css += ':root[data-theme="high-contrast"] {\n  --focus-width: 3px;\n}\n'
  return css
}
