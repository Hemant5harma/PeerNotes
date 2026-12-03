// Banned-API lint. Fails the build when any source
// file uses a native dialog that Electron does not support, or references a
// mobile route that is not in the router.
//
//   node scripts/qa/check-banned.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findUnroutedNavNames } from './route-coverage.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const targets = [
  { dir: path.join(root, 'apps', 'desktop', 'src'), exts: ['.ts', '.tsx'] },
  { dir: path.join(root, 'apps', 'mobile', 'src'), exts: ['.ts', '.tsx'], exclude: ['generated'] }
]

const banned = [
  // Desktop native dialogs — Electron does not support them.
  { pattern: /window\.(prompt|confirm|alert)\s*\(/, name: 'window.prompt/confirm/alert' },
  // React Native prompt — iOS-only, never Android; use a real input screen.
  { pattern: /Alert\.prompt\s*\(/, name: 'Alert.prompt' },
  // A bare global prompt/confirm/alert call (not window.*, not Alert.alert,
  // and no space before the paren, so prose like "three-button alert (…)" is ignored).
  { pattern: /(?<![.\w])(prompt|confirm|alert)\(/, name: 'bare prompt/confirm/alert call' }
]

function walk(dir, exts, exclude, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    if (exclude.includes(name) && fs.statSync(full).isDirectory()) continue
    const stat = fs.statSync(full)
    if (stat.isDirectory()) walk(full, exts, exclude, out)
    else if (exts.includes(path.extname(name))) out.push(full)
  }
  return out
}

let failed = false
for (const { dir, exts, exclude = [] } of targets) {
  if (!fs.existsSync(dir)) continue
  for (const file of walk(dir, exts, exclude, [])) {
    const text = fs.readFileSync(file, 'utf8')
    const lines = text.split('\n')
    for (const { pattern, name } of banned) {
      lines.forEach((line, i) => {
        if (pattern.test(line)) {
          const snippet = line.trim().slice(0, 200)
          console.error(`${file}:${i + 1}: banned API — ${name}\n    ${snippet}`)
          failed = true
        }
      })
    }
  }
}

// Mobile: every nav call in files reachable from App.tsx must name a routed screen.
function checkMobileRoutes() {
  const { bad } = findUnroutedNavNames()
  for (const b of bad) {
    console.error(`${b.file}:${b.line}: nav to unrouted name '${b.name}'`)
    failed = true
  }
}
checkMobileRoutes()

// Mobile user-facing copy: banned jargon.
function checkMobileBannedWords() {
  const mobileSrc = path.join(root, 'apps', 'mobile', 'src')
  const bannedWords = ['notebook', 'core', 'autobase', 'hypercore']
  const stringRe = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g
  const jsxTextRe = />\s*([^<\n]{2,200})\s*</g

  function* getUserFacingFragments(line) {
    // Strip single-line JS/TS comments before scanning anything.
    const code = line.replace(/\/\/.*$/, '')
    // Normal string literals.
    for (const m of code.matchAll(stringRe)) {
      yield m[0]
    }
    // JSX text nodes like <Text>some text</Text>.
    for (const m of code.matchAll(jsxTextRe)) {
      yield m[1]
    }
  }

  for (const file of walk(mobileSrc, ['.ts', '.tsx'], ['generated'], [])) {
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    lines.forEach((line, i) => {
      if (/^\s*\/\//.test(line)) return
      for (const fragment of getUserFacingFragments(line)) {
        for (const word of bannedWords) {
          const re = new RegExp(`\\b(${word})\\b`, 'gi')
          if (re.test(fragment)) {
            const snippet = line.trim().slice(0, 200)
            console.error(`${file}:${i + 1}: banned word — ${word}\n    ${snippet}`)
            failed = true
          }
        }
      }
    })
  }
}
checkMobileBannedWords()

if (failed) {
  console.error('\nbanned APIs or words found.')
  process.exit(1)
}
console.log('banned-API check OK')
