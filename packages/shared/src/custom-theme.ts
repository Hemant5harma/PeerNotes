import {
  contrastRatio,
  deviceColorIds,
  resolveVariant,
  type ThemeVariant,
  type ThemeColors,
  type AccentColors
} from './palette'

export const colourFields = ['paper', 'paper2', 'ink', 'accent'] as const
export type ColourField = (typeof colourFields)[number]
export const fieldLabels = { paper: 'Page', paper2: 'Sidebar', ink: 'Text', accent: 'Accent' }
export type Swatch = Record<ColourField, string>
export type WritingFont = 'serif' | 'sans' | 'mono'
export type PersonalTheme = { themeId: string; name: string; font: WritingFont; light: Swatch; dark: Swatch }
export type ThemeRecord = { themeId?: string; name: string; font: WritingFont; colours: string }

export function isColour(value: string) {
  return /^#[0-9a-f]{6}$/i.test(value)
}
const white = '#FFFFFF'
const black = '#000000'
const end = (mode: ThemeVariant) => (mode === 'light' ? black : white)
function mix(a: string, b: string, t: number) {
  return (
    '#' +
    [1, 3, 5]
      .map((i) =>
        Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)
          .toString(16)
          .padStart(2, '0')
      )
      .join('')
  )
}
function adjust(start: string, target: string, ok: (colour: string) => boolean) {
  if (ok(start)) return start
  let lo = 0,
    hi = 1
  for (let i = 0; i < 9; i++) {
    const mid = (lo + hi) / 2
    if (ok(mix(start, target, mid))) hi = mid
    else lo = mid
  }
  return mix(start, target, hi)
}

export function issue(s: Swatch, mode: ThemeVariant) {
  for (const field of colourFields)
    if (!isColour(s[field])) return fieldLabels[field] + ' needs a six-digit hex colour.'
  for (const bg of ['paper', 'paper2'] as const) {
    if (contrastRatio(end(mode), s[bg]) < 7)
      return fieldLabels[bg] + ' is too ' + (mode === 'light' ? 'dark.' : 'light.')
    for (const key of ['ink', 'accent'] as const) {
      const minimum = key === 'ink' ? 7 : 4.5
      const ratio = contrastRatio(s[key], s[bg])
      if (ratio < minimum)
        return (
          fieldLabels[key] + ' on ' + fieldLabels[bg] + ' is ' + ratio.toFixed(2) + ':1. Aim for ' + minimum + ':1.'
        )
    }
  }
  return ''
}

// Preserve the chosen hues and move just far enough towards a readable tone.
export function repair(s: Swatch, mode: ThemeVariant): Swatch {
  const base = resolveVariant('default', mode)
  const fg = end(mode),
    bg = mode === 'light' ? white : black
  const surface = (colour: string, fallback: string) =>
    adjust(isColour(colour) ? colour : fallback, bg, (c) => contrastRatio(fg, c) >= 7)
  const paper = surface(s.paper, base.paper),
    paper2 = surface(s.paper2, base.paper2)
  const text = (colour: string, min: number) =>
    adjust(
      isColour(colour) ? colour : base.ink,
      fg,
      (c) => contrastRatio(c, paper) >= min && contrastRatio(c, paper2) >= min
    )
  return { paper, paper2, ink: text(s.ink, 7), accent: text(s.accent, 4.5) }
}

export function generateSwatch(accent: string, mode: ThemeVariant): Swatch {
  const base = resolveVariant('default', mode)
  const tint = isColour(accent) ? accent : base.ink
  return repair(
    { paper: mix(base.paper, tint, 0.04), paper2: mix(base.paper2, tint, 0.1), ink: base.ink, accent: tint },
    mode
  )
}

// Called on apply or preview only. Derive the remaining roles from safe inputs,
// including surfaces where selected text and semantic colours need contrast.
export function customPalette(s: Swatch, mode: ThemeVariant): { t: ThemeColors; a: AccentColors } {
  const { paper, paper2, ink, accent } = s
  const base = resolveVariant('default', mode)
  const fg = end(mode)
  const legible = (c: string, min: number) =>
    adjust(c, fg, (x) => contrastRatio(x, paper) >= min && contrastRatio(x, paper2) >= min)
  const t = {
    ...base,
    paper,
    paper2,
    ink,
    devices: { ...base.devices },
    ink2: legible(mix(paper, ink, 0.72), 4.5),
    ink3: legible(mix(paper, ink, 0.54), 3),
    rule: mix(paper, ink, 0.15),
    ruleStrong: legible(mix(paper, ink, 0.4), 3),
    paperHover: adjust(mix(paper, ink, 0.06), paper, (x) => contrastRatio(x, ink) >= 7)
  }
  for (const id of deviceColorIds) t.devices[id] = legible(base.devices[id], 3)
  for (const role of ['danger', 'warning', 'success'] as const) {
    t[role] = legible(base[role], 4.5)
    t[(role + 'Soft') as 'dangerSoft' | 'warningSoft' | 'successSoft'] = adjust(
      mix(paper, t[role], 0.12),
      paper,
      (x) => contrastRatio(x, t[role]) >= 4.5
    )
  }
  const onAccent = contrastRatio(accent, white) >= 4.5 ? white : black
  const a = {
    accent,
    onAccent,
    accentHover: mix(accent, onAccent === white ? black : white, 0.12),
    selected: adjust(
      mix(paper, accent, 0.16),
      paper,
      (x) => contrastRatio(x, ink) >= 7 && contrastRatio(x, accent) >= 3
    )
  }
  return { t, a }
}

// A small snapshot makes first paint independent of Personal space readiness.
// Only fixed-length RGB values cross the boundary into CSS and native colours.
export function recordFor(theme: PersonalTheme): ThemeRecord {
  return {
    themeId: theme.themeId || undefined,
    name: theme.name.trim(),
    font: theme.font,
    colours: [theme.light, theme.dark].flatMap((s) => colourFields.map((k) => s[k].slice(1))).join('')
  }
}
export function encodeTheme(theme: PersonalTheme) {
  const r = recordFor(theme)
  return ['custom', r.themeId, r.colours, r.font, r.name].join(':')
}
export function decodeTheme(value: unknown): PersonalTheme | null {
  if (typeof value !== 'string' || !value.startsWith('custom:') || value.length > 128) return null
  const parts = /^custom:([a-f0-9]{32}):([a-f0-9A-F]{48}):(serif|sans|mono):([^\r\n]{1,36})$/.exec(value)
  if (!parts || !parts[4].trim()) return null
  const swatch = (start: number) =>
    Object.fromEntries(
      colourFields.map((key, i) => [key, '#' + parts[2].slice(start + i * 6, start + i * 6 + 6)])
    ) as Swatch
  const light = swatch(0),
    dark = swatch(24)
  if (issue(light, 'light') || issue(dark, 'dark')) return null
  return { themeId: parts[1], light, dark, font: parts[3] as WritingFont, name: parts[4] }
}
