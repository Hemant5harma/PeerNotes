// Unit tests for the mobile design tokens (src/theme/tokens.ts), change
// refactor-mobile-design-tokens: scale limits, shared radii, and theme-tinted shadows
// for every theme family and variant ("Shadows follow the theme tint").
import assert from 'node:assert/strict'
import { nativeElevation, radii, space, type, weight } from '../src/theme/tokens.ts'
import { radii as sharedRadii, themeFamilyIds, themeModes, hasVariant, resolveVariant } from '@peernotes/shared/palette'

// At most 5 sizes and 2 weights.
assert.ok(Object.keys(type).length <= 5, 'at most 5 text sizes')
assert.equal(new Set(Object.values(type)).size, Object.keys(type).length, 'sizes are distinct')
assert.deepEqual(Object.values(weight).sort(), ['400', '600'])

// Spacing on the 4-pt grid, except the 2 px stacked-text step.
for (const [name, v] of Object.entries(space)) {
  if (name === 'tight') assert.equal(v, 2)
  else assert.equal(v % 4, 0, `space.${name} (${v}) is on the 4-pt grid`)
}

// Radii are the shared desktop radii plus pill.
for (const [k, v] of Object.entries(sharedRadii)) assert.equal(radii[k], v, `radii.${k} matches the shared palette`)
assert.ok(radii.pill >= 999)

// Every family/variant: blur shadows give a tinted, non-black colour; rings give none.
let tinted = 0
let rings = 0
for (const family of themeFamilyIds) {
  for (const mode of themeModes) {
    if (!hasVariant(family, mode)) continue
    const t = resolveVariant(family, mode)
    const ring = /^\s*0(px)?\s+0(px)?\s+0(px)?\s+\d/.test(t.shadow)
    for (const level of ['raised', 'overlay']) {
      const e = nativeElevation(t.shadow, level)
      if (ring) {
        assert.equal(e.shadowOpacity, 0, `${family}/${mode} ${level}: ring theme has no drop shadow`)
        assert.equal(e.elevation, 0)
      } else {
        assert.match(e.shadowColor, /^rgb\(\d+, \d+, \d+\)$/, `${family}/${mode} ${level}: colour parsed`)
        assert.notEqual(e.shadowColor.toLowerCase(), 'black')
        assert.ok(e.shadowOpacity > 0 && e.shadowOpacity <= 1, `${family}/${mode} ${level}: opacity in range`)
        assert.ok(e.elevation > 0)
      }
    }
    if (ring) rings++
    else tinted++
  }
}
assert.ok(tinted > 10, 'most variants have a tinted blur shadow')
assert.equal(rings, 2, 'both high-contrast variants use a ring')

// The tint is the theme's own colour, not grey: Default light is rgb(21, 25, 31).
const light = nativeElevation(resolveVariant('default', 'light').shadow, 'raised')
assert.equal(light.shadowColor, 'rgb(21, 25, 31)')
assert.equal(light.shadowOpacity, 0.18)

// Garbage gives no shadow.
assert.equal(nativeElevation('none', 'overlay').elevation, 0)
assert.equal(nativeElevation('', 'raised').shadowOpacity, 0)

console.log('theme-tokens OK')
