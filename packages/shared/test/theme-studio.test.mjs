import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contrastRatio, themeModes, themeFamilyIds } from '../src/palette.ts'
import { customPalette, decodeTheme, encodeTheme, generateSwatch, issue, repair } from '../src/custom-theme.ts'
import { settingsSchema, isValidSettingValue } from '../src/settings.ts'
import { ThemeStudio, featured, preview, draftIssue, studioPreview } from '../src/theme-studio.ts'

const start = { theme: 'default', mode: 'system', accent: 'iris', font: 'serif' }
test('theme cards match the chosen variant, including system and fixed dark themes', () => {
  const studio = new ThemeStudio(
    start,
    () => {},
    () => {}
  )
  for (const variant of themeModes) {
    assert.deepEqual(new Set(featured(variant, true, 'default')), new Set(themeFamilyIds))
    assert.equal(studioPreview(studio.state, variant).mode, variant)
    assert.equal(featured(variant, false, 'default').length, 4)
  }
  assert.equal(preview('harbour', 'light', 'iris').mode, 'dark')
  assert.equal(preview('clay', 'light', 'iris').locked, true)
  assert.equal(preview('clay', 'light', 'iris').a.accent, preview('clay', 'light', 'plum').a.accent)
  assert.notEqual(preview('nord', 'light', 'iris').a.accent, preview('nord', 'light', 'plum').a.accent)
})
test('custom palettes repair contrast on both surfaces and keep all derived roles readable', () => {
  for (const mode of themeModes) {
    for (const colour of ['#000000', '#FFFFFF', '#A9ADAC', '#00FF00', '#FF0000', '#17106E', '#008B8B', '#909090']) {
      for (const s of [
        generateSwatch(colour, mode),
        repair({ paper: colour, paper2: '#777777', ink: colour, accent: colour }, mode)
      ]) {
        assert.equal(issue(s, mode), '')
        const { t, a } = customPalette(s, mode)
        for (const bg of [t.paper, t.paper2]) {
          for (const role of ['ink', 'ink2', 'ink3', 'ruleStrong', 'danger', 'warning', 'success']) {
            const min = role === 'ink' ? 7 : role === 'ink3' || role === 'ruleStrong' ? 3 : 4.5
            assert.ok(contrastRatio(t[role], bg) >= min, role + ' on ' + bg)
          }
          for (const chip of Object.values(t.devices)) assert.ok(contrastRatio(chip, bg) >= 3)
          assert.ok(contrastRatio(a.accent, bg) >= 4.5)
        }
        for (const role of ['danger', 'warning', 'success']) assert.ok(contrastRatio(t[role], t[role + 'Soft']) >= 4.5)
        assert.ok(contrastRatio(t.ink, a.selected) >= 7)
        assert.ok(contrastRatio(t.ink, t.paperHover) >= 7)
        assert.ok(contrastRatio(a.accent, a.selected) >= 3)
        assert.ok(contrastRatio(a.accent, a.onAccent) >= 4.5)
        assert.ok(contrastRatio(a.accentHover, a.onAccent) >= 4.5)
      }
    }
  }
})
test('drafts do not persist until apply and library records survive reload and deletion undo', async () => {
  const calls = [],
    writes = [],
    records = new Map()
  const rpc = async (method, p) => {
    calls.push(method)
    if (method === 'themes.list') return [...records.values()]
    if (method === 'themes.remove') return records.delete(p.themeId)
    const themeId = p.themeId || 'a'.repeat(32)
    records.set(themeId, { ...p, themeId })
    return { themeId }
  }
  const studio = new ThemeStudio(start, rpc, (c) => writes.push(c))
  assert.deepEqual(calls, [])
  studio.connect(() => {})
  studio.select('harbour')
  studio.start('dark')
  studio.paint({ accent: '#162526' })
  assert.match(draftIssue(studio.state.draft), /Accent/)
  await studio.apply()
  studio.cancel()
  assert.deepEqual(writes, [])
  assert.deepEqual(calls, ['themes.list'])
  studio.start('light')
  studio.edit({ name: 'Sea: breeze', font: 'mono' })
  studio.generate(true)
  await studio.apply()
  const value = writes.at(-1).theme
  assert.ok(isValidSettingValue(settingsSchema['appearance.theme'], value))
  const theme = decodeTheme(value)
  assert.equal(theme.name, 'Sea: breeze')
  assert.equal(theme.font, 'mono')
  assert.equal(encodeTheme(theme), value)
  const longest = { ...theme, font: 'serif', name: 'x'.repeat(36) }
  assert.deepEqual(decodeTheme(encodeTheme(longest)), longest)
  assert.equal(decodeTheme(encodeTheme(longest) + 'x'), null)
  for (const v of [
    'custom:bad',
    value.replace(':mono:', ':url(a):'),
    value.replace(theme.themeId, 'a'),
    value + 'x'.repeat(100)
  ]) {
    assert.equal(decodeTheme(v), null)
    assert.equal(isValidSettingValue(settingsSchema['appearance.theme'], v), false)
  }
  const next = new ThemeStudio(writes.at(-1), rpc, (c) => writes.push(c))
  next.connect(() => {})
  await Promise.resolve()
  assert.deepEqual(next.state.library, [theme])
  next.start('dark', false)
  next.edit({ name: 'Cove' })
  await next.apply()
  assert.equal(records.size, 1)
  assert.equal(next.state.library[0].name, 'Cove')
  await next.undo()
  assert.equal(next.state.library[0].name, 'Sea: breeze')
  assert.equal(records.get(theme.themeId).name, 'Sea: breeze')
  await next.remove()
  assert.equal(writes.at(-1).theme, 'default')
  assert.equal(records.size, 0)
  await next.undo()
  assert.equal(records.size, 1)
  assert.equal(decodeTheme(writes.at(-1).theme).name, 'Sea: breeze')
})
