// Style-token discipline for the mobile app.
// Like no-hex.mjs, this scans App.tsx and src/**/*.tsx (skipping src/theme and
// src/generated) and fails when a screen or component sets type, weight,
// corner radius, shadow colour, spacing or an all-caps transform by hand
// instead of reading theme tokens (theme.type, theme.weight, theme.space,
// theme.radii, theme.elevation).
//
// A line may opt out with `// tokens-ignore: <reason>`; the reason is required
// and every opt-out is printed.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const mobile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = path.join(mobile, 'src')

const excluded = new Set([path.join(src, 'theme'), path.join(src, 'generated')])

// Spacing literals that are on the scale (tokens.ts `space`), plus 0.
const SPACE_OK = new Set([0, 2, 4, 8, 12, 16, 24, 32, 48])

const RULES = [
  { re: /\bfontSize:\s*\d/g, msg: 'raw font size (use theme.type)' },
  { re: /\bfontWeight:\s*['"]/g, msg: 'raw font weight (use theme.weight)' },
  { re: /\bborder\w*Radius:\s*[1-9]/g, msg: 'raw corner radius (use theme.radii)' },
  { re: /\bshadowColor:\s*['"]/g, msg: 'raw shadow colour (use theme.elevation)' },
  { re: /\btextTransform:\s*['"]uppercase['"]/g, msg: 'all-caps label (use sentence case)' }
]
const SPACING_RE =
  /\b(?:(?:padding|margin)(?:Top|Bottom|Left|Right|Horizontal|Vertical|Start|End)?|gap|rowGap|columnGap):\s*(-?\d+(?:\.\d+)?)\b/g

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    if (excluded.has(full)) continue
    const stat = fs.statSync(full)
    if (stat.isDirectory()) walk(full, out)
    else if (full.endsWith('.tsx')) out.push(full)
  }
  return out
}

/** Problems in one file's text: [{ line, msg, text }]. Exported shape is used by the self-test below. */
export function scan(text) {
  const problems = []
  const ignores = []
  text.split('\n').forEach((line, i) => {
    const ignore = /\/\/\s*tokens-ignore:(.*)$/.exec(line)
    if (ignore !== null) {
      if (ignore[1].trim() === '')
        problems.push({ line: i + 1, msg: 'tokens-ignore needs a reason', text: line.trim() })
      else ignores.push({ line: i + 1, reason: ignore[1].trim() })
      return
    }
    for (const { re, msg } of RULES) {
      re.lastIndex = 0
      if (re.test(line)) problems.push({ line: i + 1, msg, text: line.trim() })
    }
    SPACING_RE.lastIndex = 0
    let m
    while ((m = SPACING_RE.exec(line)) !== null) {
      const v = Math.abs(Number(m[1]))
      if (!SPACE_OK.has(v))
        problems.push({ line: i + 1, msg: `off-grid spacing ${m[1]} (use theme.space)`, text: line.trim() })
    }
  })
  return { problems, ignores }
}

// Self-test: the scanner must catch what it claims to.
{
  const probe = scan(
    [
      "a: { fontSize: 15, fontWeight: '700' },",
      "b: { borderRadius: 10, shadowColor: 'black', textTransform: 'uppercase' },",
      'c: { paddingVertical: 10, marginTop: -6, gap: 3 },',
      'ok: { fontSize: theme.type.body, padding: 16, gap: 2, borderRadius: 0, shadowRadius: 6 },',
      'x: { fontSize: 13 }, // tokens-ignore:',
      'y: { fontSize: 13 }, // tokens-ignore: matches the WebView editor'
    ].join('\n')
  )
  const msgs = probe.problems.map((p) => `${p.line}:${p.msg}`)
  const expect = [
    '1:raw font size',
    '1:raw font weight',
    '2:raw corner radius',
    '2:raw shadow colour',
    '2:all-caps label',
    '3:off-grid spacing 10',
    '3:off-grid spacing -6',
    '3:off-grid spacing 3',
    '5:tokens-ignore needs a reason'
  ]
  for (const e of expect) {
    if (!msgs.some((m) => m.startsWith(e))) {
      console.error(`style-tokens self-test: expected "${e}", got:\n  ${msgs.join('\n  ')}`)
      process.exit(1)
    }
  }
  if (probe.problems.length !== expect.length || probe.ignores.length !== 1) {
    console.error(`style-tokens self-test: unexpected results:\n  ${msgs.join('\n  ')}`)
    process.exit(1)
  }
}

const files = [path.join(mobile, 'App.tsx'), ...walk(src, [])]
let failed = false
for (const file of files) {
  const rel = path.relative(mobile, file).split(path.sep).join('/')
  const { problems, ignores } = scan(fs.readFileSync(file, 'utf8'))
  for (const ig of ignores) console.log(`${rel}:${ig.line}: tokens-ignore: ${ig.reason}`)
  for (const p of problems) {
    console.error(`${rel}:${p.line}: ${p.msg}\n    ${p.text}`)
    failed = true
  }
}

if (failed) {
  console.error('\nhand-set style values found; use the theme tokens (src/theme/tokens.ts).')
  process.exit(1)
}
console.log(`style-tokens check OK (${files.length} files checked)`)
