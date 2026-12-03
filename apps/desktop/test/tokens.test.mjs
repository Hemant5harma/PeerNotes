// Design-token rules: components use tokens only.
//   cd apps/desktop && npm test
//   (a) no hex colour literal in apps/desktop/src/**/*.{css,tsx,ts} outside the
//       theme files listed in ALLOWED;
//   (b) themes.css is exactly what packages/shared/src/palette.ts generates;
//   (c) no all-caps labels (text-transform: uppercase) and no bare
//       `outline: none` in the stylesheets;
//   (d) the scanner is proven to fail on a bad fixture.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { themeCss } from '@peernotes/shared/palette'

const here = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.join(here, '..', 'src')

// Files that may hold colour literals: the generated theme sheet only.
const ALLOWED = new Set(['themes.css'])

const HEX = /(?<![\w&])#[0-9a-fA-F]{3,8}(?![\w-])/g

export function findHex(text) {
  const hits = []
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(HEX)) hits.push({ line: i + 1, text: m[0] })
  })
  return hits
}

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    if (fs.statSync(full).isDirectory()) walk(full, out)
    else if (/\.(css|tsx|ts)$/.test(name)) out.push(full)
  }
  return out
}

const files = walk(srcDir)
  .filter((f) => !path.relative(srcDir, f).split(path.sep).join('/').startsWith('shared/'))
  .map((f) => ({ rel: path.relative(srcDir, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))

// (a)
const offenders = []
for (const f of files) {
  if (ALLOWED.has(f.rel)) continue
  for (const h of findHex(f.text)) offenders.push(`${f.rel}:${h.line} ${h.text}`)
}
assert.deepEqual(
  offenders,
  [],
  'hex colour literals outside the theme files (use var(--token)):\n  ' + offenders.join('\n  ')
)

// (b)
const have = fs.readFileSync(path.join(srcDir, 'themes.css'), 'utf8').replace(/\r\n/g, '\n')
assert.equal(have, themeCss(), 'themes.css is stale: run `npm run gen:theme` in apps/desktop')

// (c)
for (const f of files.filter((x) => x.rel.endsWith('.css'))) {
  assert.ok(!/text-transform:\s*uppercase/.test(f.text), f.rel + ' uses text-transform: uppercase (sentence case only)')
  assert.ok(
    !/outline:\s*none/.test(f.text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/[^{}]*\{\s*outline:\s*none;\s*\}/g, '')),
    f.rel + ' has a bare outline: none (give it a replacement focus style)'
  )
}

// (d) the scanner can fail
assert.equal(findHex('a { color: #fff; }').length, 1)
assert.equal(findHex('a { color: #1B2333; background: #abcd }').length, 2)
assert.equal(findHex('#root { x: 1 } url(#/__ui) "#hello" &#39;').length, 0)

console.log(`tokens: ${files.length} source files scanned, themes.css up to date`)
