// Generates the release manifest (default ./releases.json) from a directory of
// release artifacts. The website lives in its own repository and copies it in.
//   node scripts/gen-release-manifest.mjs --dir <artifact dir> --version <x.y.z> [--base-url <url>] [--out <file>]
//
// Walks --dir recursively and matches file names against a fixed pattern table.
// Matched files are streamed through SHA-256 (never readFile: the Android APK
// is ~400 MB) and written to the manifest; every other file (blockmaps, .yml,
// unpacked build folders, ...) is reported on stdout as "skipped: <relative
// path>" and left out. A file whose captured version differs from --version
// aborts the run, naming every mismatch, before anything is written.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_OUT = 'releases.json'
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/
const USAGE =
  'usage: node scripts/gen-release-manifest.mjs --dir <artifact dir> --version <x.y.z> [--base-url <url>] [--out <file>]'

// Fixed artifact pattern table. Row order is also manifest order: platforms run
// windows, linux, android, server, and kinds within a platform follow the table.
// Names follow apps/desktop/electron-builder.yml and scripts/release-manifest.mjs.
export const ARTIFACT_PATTERNS = [
  {
    platform: 'windows',
    kind: 'installer',
    label: 'Windows installer',
    pattern: /^PeerNotes-(\d+\.\d+\.\d+)-x64\.exe$/
  },
  { platform: 'linux', kind: 'appimage', label: 'AppImage', pattern: /^PeerNotes-(\d+\.\d+\.\d+)-x86_64\.AppImage$/ },
  {
    platform: 'linux',
    kind: 'deb',
    label: 'Debian / Ubuntu (.deb)',
    pattern: /^peernotes_(\d+\.\d+\.\d+)_amd64\.deb$/
  },
  { platform: 'linux', kind: 'pacman', label: 'Arch (.pacman)', pattern: /^peernotes-(\d+\.\d+\.\d+)-x86_64\.pacman$/ },
  { platform: 'android', kind: 'apk', label: 'Android APK', pattern: /^PeerNotes-(\d+\.\d+\.\d+)\.apk$/ },
  {
    platform: 'server',
    kind: 'server',
    label: 'Server (tar.gz)',
    pattern: /^peernotes-server-(\d+\.\d+\.\d+)\.tar\.gz$/
  }
]

// Pure helper: recognise an artifact file name. Returns
// { platform, kind, label, version, order } — order being the row's index in
// ARTIFACT_PATTERNS, which drives manifest sorting — or null when the name
// matches no pattern.
export function matchArtifact(name) {
  for (let order = 0; order < ARTIFACT_PATTERNS.length; order++) {
    const row = ARTIFACT_PATTERNS[order]
    const version = name.match(row.pattern)?.[1]
    if (version !== undefined) return { platform: row.platform, kind: row.kind, label: row.label, version, order }
  }
  return null
}

// Every regular file under dir as { absolute, relative, name }, sorted by
// relative path (always forward slashes) so runs are deterministic.
function walk(dir) {
  const files = []
  const visit = (absolute, relative) => {
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      const child = path.join(absolute, entry.name)
      const rel = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) visit(child, rel)
      else if (entry.isFile()) files.push({ absolute: child, relative: rel, name: entry.name })
    }
  }
  visit(path.resolve(dir), '')
  return files.sort((a, b) => (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0))
}

// Streaming SHA-256: artifacts can be hundreds of megabytes and must never be
// read into memory in one piece.
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

// Walks dir and builds the manifest. Returns { manifest, skipped }: manifest is
// exactly the JSON object written to --out, skipped lists the relative paths of
// files that matched no pattern. Throws (so nothing is written) when any
// matched file carries a version other than `version`, or when nothing matches.
export async function buildManifest({ dir, version, baseUrl }) {
  if (!baseUrl) throw new Error('buildManifest requires a baseUrl')
  const skipped = []
  const matched = []
  const mismatches = []
  for (const file of walk(dir)) {
    const info = matchArtifact(file.name)
    if (info === null) skipped.push(file.relative)
    else if (info.version !== version) mismatches.push({ file: file.relative, version: info.version })
    else matched.push({ ...file, ...info })
  }

  if (mismatches.length > 0) {
    const list = mismatches.map((m) => `  ${m.file} (${m.version})`).join('\n')
    throw new Error(`version mismatch: expected ${version}, but these artifacts carry a different version:\n${list}`)
  }
  if (matched.length === 0) throw new Error(`no release artifacts for version ${version} found in ${dir}`)

  const base = baseUrl.replaceAll('{version}', version).replace(/\/+$/, '')
  matched.sort((a, b) => a.order - b.order || (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0))
  const artifacts = []
  for (const file of matched) {
    artifacts.push({
      platform: file.platform,
      kind: file.kind,
      label: file.label,
      file: file.name,
      size: fs.statSync(file.absolute).size,
      sha256: await sha256File(file.absolute),
      url: `${base}/${encodeURIComponent(file.name)}`
    })
  }
  return { manifest: { version, generated: new Date().toISOString(), baseUrl: base, artifacts }, skipped }
}

// Base URL precedence: --base-url, else the GitHub Releases download URL
// derived from the root package.json repository URL (strip `git+` and `.git`). The result may contain a {version} placeholder,
// replaced inside buildManifest.
function resolveBaseUrl(baseUrlArg) {
  if (baseUrlArg) return baseUrlArg
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const repository = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
  const repo = (repository ?? '').replace(/^git\+/, '').replace(/\.git$/, '')
  return `${repo}/releases/download/v{version}`
}

function parseArgs(argv) {
  const values = {}
  const flags = new Set(['--dir', '--version', '--base-url', '--out'])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!flags.has(arg)) throw new Error(`unknown argument "${arg}"\n${USAGE}`)
    const value = argv[++i]
    if (value === undefined || flags.has(value)) throw new Error(`${arg} needs a value\n${USAGE}`)
    values[arg] = value
  }
  if (!values['--dir']) throw new Error(`missing --dir\n${USAGE}`)
  if (!values['--version']) throw new Error(`missing --version\n${USAGE}`)
  if (!VERSION_PATTERN.test(values['--version'])) {
    throw new Error(`invalid --version "${values['--version']}" (expected x.y.z)\n${USAGE}`)
  }
  return values
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const dir = path.resolve(args['--dir'])
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`artifact directory not found: ${args['--dir']}`)
  }
  const baseUrl = resolveBaseUrl(args['--base-url'])
  const { manifest, skipped } = await buildManifest({ dir, version: args['--version'], baseUrl })
  for (const file of skipped) console.log(`skipped: ${file}`)
  const out = args['--out'] ? path.resolve(args['--out']) : path.resolve(DEFAULT_OUT)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n')
  console.log(`wrote ${out} (${manifest.artifacts.length} artifacts, ${skipped.length} skipped)`)
}

// CLI guard: only run when executed directly, so tests can import the helpers.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message)
    process.exitCode = 1
  })
}
