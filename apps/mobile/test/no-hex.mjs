import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const mobile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = path.join(mobile, 'src')

const hexRe = /#(?:[0-9a-fA-F]{3}\b|[0-9a-fA-F]{6}\b)/
const excluded = new Set([path.join(src, 'theme'), path.join(src, 'generated')])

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

let failed = false
for (const file of walk(src, [])) {
  const text = fs.readFileSync(file, 'utf8')
  const lines = text.split('\n')
  lines.forEach((line, i) => {
    const m = line.match(hexRe)
    if (m) {
      console.error(`${file}:${i + 1}: hex colour literal ${m[0]}\n    ${line.trim()}`)
      failed = true
    }
  })
}

if (failed) {
  console.error('\nhex colour literals found outside src/theme.')
  process.exit(1)
}
console.log('no-hex check OK')
