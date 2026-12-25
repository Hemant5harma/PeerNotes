// WCAG contrast for every theme family x variant x accent. Thresholds are never weakened; palettes are
// adjusted instead (docs/user/themes.md lists the deviations).
//   cd packages/shared && npm test
import './theme-studio.test.mjs'
import './ink-theme.test.mjs'
import {
  themeFamilyIds,
  themeFamilyList,
  themeFamilies,
  themeModes,
  hasVariant,
  accentColors,
  resolveFamilyAccent,
  accentNames,
  deviceColorIds,
  contrastRatio,
  themeModeSettings
} from '../src/palette.ts'

let failures = 0
const rows = []
function need(label, fg, bg, min) {
  const ratio = contrastRatio(fg, bg)
  const ok = ratio >= min
  if (!ok) {
    failures++
    console.error(`FAIL ${label}: ${fg} on ${bg} = ${ratio.toFixed(2)} (< ${min})`)
  }
  rows.push({ label, ratio: ratio.toFixed(2), min, ok })
}

// ---------- the family table of the theme model ----------
const expectedVariants = {
  default: ['light', 'dark'],
  clay: ['light', 'dark'],
  paper: ['light', 'dark'],
  nord: ['light', 'dark'],
  catppuccin: ['light', 'dark'],
  rosepine: ['light', 'dark'],
  gruvbox: ['light', 'dark'],
  solarized: ['light', 'dark'],
  tokyonight: ['light', 'dark'],
  dracula: ['dark'],
  github: ['light', 'dark'],
  oled: ['dark'],
  harbour: ['dark'],
  dusk: ['dark'],
  'high-contrast': ['light', 'dark']
}
for (const id of themeFamilyIds) {
  const family = themeFamilies[id]
  const variants = themeModes.filter((m) => hasVariant(id, m))
  if (JSON.stringify(variants) !== JSON.stringify(expectedVariants[id])) {
    failures++
    console.error(`FAIL family ${id} has [${variants}] instead of [${expectedVariants[id]}]`)
  }
  if (!family.label || !family.licence || !family.source) {
    failures++
    console.error(`FAIL family ${id} needs label, licence and source`)
  }
  if (family.writingFont !== undefined && !['serif', 'sans'].includes(family.writingFont)) {
    failures++
    console.error(`FAIL family ${id} writingFont must be serif or sans`)
  }
  // no third-party brand names in product strings (the Clay theme is never named after its inspiration)
  if (/anthropic|claude/i.test(family.label)) {
    failures++
    console.error(`FAIL family ${id} label mentions a brand`)
  }
}

// ---------- every variant fills the full ThemeColors ----------
const colorFields = [
  'paper',
  'paper2',
  'paperHover',
  'rule',
  'ruleStrong',
  'ink',
  'ink2',
  'ink3',
  'danger',
  'warning',
  'success',
  'dangerSoft',
  'warningSoft',
  'successSoft',
  'scrim',
  'shadow'
]
for (const family of themeFamilyList) {
  for (const mode of themeModes) {
    const t = family[mode]
    if (t === undefined) continue
    for (const f of colorFields) {
      if (typeof t[f] !== 'string' || t[f].length === 0) {
        failures++
        console.error(`FAIL ${family.id}/${mode} misses ${f}`)
      }
    }
    for (const d of deviceColorIds) {
      if (typeof t.devices[d] !== 'string' || !t.devices[d].startsWith('#')) {
        failures++
        console.error(`FAIL ${family.id}/${mode} misses device colour ${d}`)
      }
    }
  }
}

// ---------- contrast: every family x variant x accent ----------
for (const id of themeFamilyIds) {
  const hc = id === 'high-contrast'
  for (const mode of themeModes) {
    if (!hasVariant(id, mode)) continue
    const t = themeFamilies[id][mode]
    for (const bgName of ['paper', 'paper2']) {
      const bg = t[bgName]
      need(`${id}/${mode}: ink on ${bgName}`, t.ink, bg, 7)
      need(`${id}/${mode}: ink-2 on ${bgName}`, t.ink2, bg, hc ? 7 : 4.5)
      need(`${id}/${mode}: ink-3 on ${bgName}`, t.ink3, bg, hc ? 7 : 3)
      need(`${id}/${mode}: ink on hover`, t.ink, t.paperHover, 7)
      need(`${id}/${mode}: control border on ${bgName}`, t.ruleStrong, bg, 3)
      for (const d of deviceColorIds) need(`${id}/${mode}: device ${d} on ${bgName}`, t.devices[d], bg, hc ? 4.5 : 3)
      for (const s of ['danger', 'warning', 'success']) need(`${id}/${mode}: ${s} on ${bgName}`, t[s], bg, 4.5)
    }
    if (hc) need(`${id}/${mode}: rule on paper`, t.rule, t.paper, 7)
    for (const s of ['danger', 'warning', 'success']) need(`${id}/${mode}: ${s} on ${s}-soft`, t[s], t[s + 'Soft'], 4.5)
    // The accents that can be active in this family: its own when it defines
    // one, otherwise all four user-selectable accents. The high-contrast
    // family pairs its light variant with the strong accent set and its dark
    // variant with the bright dark-mode set.
    const accents =
      themeFamilies[id].accents !== undefined
        ? [resolveFamilyAccent(id, mode)]
        : accentNames.map((a) => accentColors[a][hc ? (mode === 'dark' ? 'dark' : 'high-contrast') : mode])
    for (const c of accents) {
      need(`${id}/${mode}: accent on paper`, c.accent, t.paper, hc ? 7 : 4.5)
      need(`${id}/${mode}: accent on paper-2`, c.accent, t.paper2, hc ? 7 : 4.5)
      need(`${id}/${mode}: on-accent text on accent`, c.onAccent, c.accent, hc ? 7 : 4.5)
      need(`${id}/${mode}: on-accent text on accent-hover`, c.onAccent, c.accentHover, 4.5)
      need(`${id}/${mode}: ink on selected`, t.ink, c.selected, 7)
      need(`${id}/${mode}: accent on selected`, c.accent, c.selected, 3)
    }
  }
}

// ---------- mode settings ----------
const assert = (cond, msg) => {
  if (!cond) {
    failures++
    console.error('FAIL: ' + msg)
  }
}
assert(
  JSON.stringify([...themeModeSettings]) === JSON.stringify(['system', 'light', 'dark']),
  'mode settings are system, light, dark'
)

if (process.env.CONTRAST_TABLE)
  for (const r of rows) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.ratio.padStart(5)} (>= ${r.min})  ${r.label}`)
if (failures) {
  console.error(`${failures} contrast failure(s)`)
  process.exit(1)
}
console.log(`contrast: ${rows.length} checks passed across ${themeFamilyIds.length} families`)
