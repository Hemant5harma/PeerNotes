import assert from 'node:assert/strict'
import { contrastRatio, resolveVariant, themeFamilyIds, themeModes } from '../src/palette.ts'
import { generateSwatch } from '../src/custom-theme.ts'
import { inkLayer, inkPrintHtml, inkSvg, originalInk, colors, darkColors } from '../src/ink.ts'
import { inkTheme } from '../src/ink-theme.ts'

const page = { id: 'sheet', paper: 'grid', strokes: new Map() }
for (const [color] of colors.entries()) {
  for (const marker of [false, true]) {
    const id = color + '-' + marker
    page.strokes.set(id, { id, page: page.id, points: [0, 0, 20, 24, 20, 75], color, marker, width: 3 })
  }
}
const source = JSON.stringify([...page.strokes])
const printed = inkPrintHtml([page])
function check(theme, highContrast = false) {
  const { paper, ink } = theme
  const palette = inkTheme(paper, ink, highContrast)
  assert.equal(palette.paper, paper)
  assert.equal(palette.pens[0], ink)
  assert.notEqual(palette.guides, paper)
  assert.equal(new Set(palette.pens).size, colors.length)
  const layer = inkLayer(page, palette)
  assert.ok(!layer.includes('<rect'))
  for (const colour of palette.pens) {
    assert.ok(contrastRatio(colour, paper) >= (highContrast ? 7 : 4.5), colour + ' on ' + paper)
    assert.ok(layer.includes('stroke="' + colour + '" stroke-width="3" opacity="1"'))
  }
  for (const colour of palette.markers)
    assert.ok(layer.includes('stroke="' + colour + '" stroke-width="3" opacity="0.36"'))
}
for (const mode of themeModes) {
  for (const family of themeFamilyIds) check(resolveVariant(family, mode), family === 'high-contrast')
  check(generateSwatch('#996f96', mode))
}
assert.equal(inkTheme('invalid', 'invalid'), originalInk)
assert.throws(() => inkLayer(page, { ...originalInk, pens: ['" onload="bad()'] }), /Invalid ink colour/)
assert.equal(JSON.stringify([...page.strokes]), source)
assert.equal(inkPrintHtml([page]), printed)
assert.ok(inkSvg(page, true).includes(darkColors[0]))
assert.ok(inkSvg(page).includes(originalInk.paper))
for (const colour of colors) assert.ok(inkLayer(page, originalInk).includes('stroke="' + colour + '"'))
console.log('PASS themed ink, personal palettes, original paper and unchanged exports')
