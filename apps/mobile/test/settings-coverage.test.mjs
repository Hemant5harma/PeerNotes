import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const mobile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sharedSettings = path.join(mobile, '..', '..', 'packages', 'shared', 'src', 'settings.ts')
const appliersSource = path.join(mobile, 'src', 'settings.tsx')

function extractMobileKeys(source) {
  const text = fs.readFileSync(source, 'utf8')
  // Each schema entry is a top-level object value inside `settingsSchema`.
  const keys = []
  const blockRe = /^ {2}'([^']+)':\s*\{[\s\S]*?^ {2}\}/gm
  let m
  while ((m = blockRe.exec(text)) !== null) {
    const block = m[0]
    const platforms = block.match(/platforms:\s*\[([^\]]*)\]/)?.[1] ?? ''
    if (/'mobile'/.test(platforms)) {
      const key = block.match(/key:\s*'([^']+)'/)?.[1]
      if (key) keys.push(key)
    }
  }
  return keys
}

function extractApplierKeys(source) {
  const text = fs.readFileSync(source, 'utf8')
  const keys = []
  const re = /registerApplier\s*\(\s*['"]([^'"]+)['"]/g
  let m
  while ((m = re.exec(text)) !== null) {
    keys.push(m[1])
  }
  return keys
}

const mobileKeys = extractMobileKeys(sharedSettings)
const applierKeys = new Set(extractApplierKeys(appliersSource))
const missing = mobileKeys.filter((k) => !applierKeys.has(k))

if (missing.length > 0) {
  console.error(`settings-coverage: missing appliers for ${missing.join(', ')}`)
  process.exit(1)
}
console.log(`settings-coverage OK (${mobileKeys.length} mobile settings, ${applierKeys.size} appliers)`)
