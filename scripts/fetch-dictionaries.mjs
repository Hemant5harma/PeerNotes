// Fetches the spell-check dictionaries bundled with the Linux build. Build-time only: the app itself never
// downloads dictionaries (see setupSpellDictionaries in apps/desktop/main/main.js).
//
//   node scripts/fetch-dictionaries.mjs          download + verify against the pinned SHA-256 values
//   node scripts/fetch-dictionaries.mjs --pin    download and (re)write scripts/dictionaries.sha256.json
//
// Files go to apps/desktop/resources/dictionaries/ (gitignored) and are
// packaged by electron-builder (linux.extraResources in electron-builder.yml).
// A file without a pinned hash is an error, never silently accepted; --pin is
// the one deliberate way to record hashes (review the manifest diff before commit).
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const outDir = path.join(here, '..', 'apps', 'desktop', 'resources', 'dictionaries')
const manifestPath = path.join(here, 'dictionaries.sha256.json')

// ---- UPSTREAM NAMES: the one place to fix if a file is not found -----------
// Chromium's hunspell dictionaries are published as `<lang>-<major>-<minor>.bdic`
// on the CDN Chromium itself downloads from, where the file names are lower
// case (https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-1.bdic). The
// version suffix is baked into each Chromium release and differs per language;
// the values below are NOT confirmed offline. If a download answers 404, look
// the language up in https://chromium.googlesource.com/chromium/deps/hunspell_dictionaries/
// and correct `version`. (The app serves a dictionary by language, whatever the
// version suffix, so a stale suffix cannot break spell checking at runtime.)
const BASE_URL = 'https://redirector.gvt1.com/edgedl/chrome/dict/'
const DICTIONARIES = [
  { lang: 'en-US', version: '10-1' },
  { lang: 'en-GB', version: '10-1' },
  { lang: 'hi-IN', version: '3-0' },
  { lang: 'de-DE', version: '3-0' },
  { lang: 'fr-FR', version: '3-0' },
  { lang: 'es-ES', version: '3-0' },
  { lang: 'pt-BR', version: '3-0' }
]
// ----------------------------------------------------------------------------

const MAX_BYTES = 20 * 1024 * 1024
const fileNameOf = (d) => `${d.lang.toLowerCase()}-${d.version}.bdic`
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

function readManifest() {
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

async function download(url) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length === 0 || buf.length > MAX_BYTES) throw new Error(`Unexpected size (${buf.length} bytes) for ${url}`)
  // Chromium's binary dictionary format starts with the magic "BDic".
  if (buf.subarray(0, 4).toString('latin1') !== 'BDic') throw new Error(`Not a .bdic file: ${url}`)
  return buf
}

function writeAtomic(file, buf) {
  const tmp = file + '.part'
  fs.writeFileSync(tmp, buf)
  fs.renameSync(tmp, file)
}

async function main() {
  const pin = process.argv.includes('--pin')
  const manifest = pin ? {} : readManifest()
  const problems = []
  fs.mkdirSync(outDir, { recursive: true })

  for (const dict of DICTIONARIES) {
    const name = fileNameOf(dict)
    const target = path.join(outDir, name)
    const pinned = manifest[name]
    if (!pin && !(typeof pinned === 'string' && /^[0-9a-f]{64}$/.test(pinned))) {
      problems.push(
        `${name}: no pinned SHA-256 in ${path.basename(manifestPath)} (run with --pin once, then review and commit the manifest)`
      )
      continue
    }
    if (!pin && fs.existsSync(target) && sha256(fs.readFileSync(target)) === pinned) {
      console.log(`ok       ${name} (already present)`)
      continue
    }
    try {
      const buf = await download(BASE_URL + name)
      const digest = sha256(buf)
      if (pin) {
        manifest[name] = digest
        writeAtomic(target, buf)
        console.log(`pinned   ${name} ${digest}`)
      } else if (digest !== pinned) {
        problems.push(`${name}: SHA-256 mismatch (expected ${pinned}, got ${digest}); file not written`)
      } else {
        writeAtomic(target, buf)
        console.log(`fetched  ${name}`)
      }
    } catch (err) {
      problems.push(`${name}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  if (pin && problems.length === 0) {
    const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)))
    fs.writeFileSync(manifestPath, JSON.stringify(sorted, null, 2) + '\n')
    console.log(`wrote ${path.relative(process.cwd(), manifestPath)}`)
  }
  if (problems.length > 0) {
    console.error('Dictionary fetch failed:\n  ' + problems.join('\n  '))
    process.exit(1)
  }
}

await main()
