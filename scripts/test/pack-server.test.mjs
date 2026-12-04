// Standalone test for scripts/pack-server.mjs (registered as `test:pack-server`).
//   node scripts/test/pack-server.test.mjs
// Runs the pack script, then checks the bundle: archive contents via `tar -tzf`
// and the `.sha256` sidecar against the actual tarball hash. The release/
// directory is gitignored, so the produced bundle is left in place.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const PACK_SCRIPT = path.join(ROOT, 'scripts', 'pack-server.mjs')
const OUT_DIR = path.join(ROOT, 'release', 'server')

// 1. Run the pack script.
const packed = spawnSync(process.execPath, [PACK_SCRIPT], { cwd: ROOT, encoding: 'utf8' })
assert.equal(packed.status, 0, `pack-server.mjs failed:\n${packed.stderr}`)

const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'server', 'package.json'), 'utf8')).version
const tarName = `peernotes-server-${version}.tar.gz`
const tarball = path.join(OUT_DIR, tarName)
const sidecar = `${tarball}.sha256`

// 2. Both output files exist.
assert.ok(fs.existsSync(tarball), `missing ${tarName}`)
assert.ok(fs.existsSync(sidecar), `missing ${tarName}.sha256`)

// 3. List the archive. bsdtar/GNU tar prefix entries with "./" and list
//    directory entries with a trailing "/"; normalise both away.
// Use a relative archive path so tar on Windows isn't confused by "C:\...".
const listed = spawnSync('tar', ['-tzf', tarName], { cwd: OUT_DIR, encoding: 'utf8' })
assert.equal(listed.status, 0, `tar -tzf failed:\n${listed.stderr}`)
const entries = listed.stdout
  .split(/\r?\n/)
  .map((line) => line.trim().replace(/^\.\//, ''))
  .filter(Boolean)
const files = new Set(entries.filter((entry) => !entry.endsWith('/')))

// Regression: the root entry was 0700 (mkdtemp), so extracting as root left
// /opt/peernotes/app unreadable by the service user. Windows has no modes.
if (process.platform !== 'win32') {
  const verbose = spawnSync('tar', ['-tvzf', tarName], { cwd: OUT_DIR, encoding: 'utf8' })
  const root = verbose.stdout.split(/\r?\n/).find((line) => /\s\.\/?$/.test(line))
  assert.ok(root, 'archive has no root entry')
  assert.match(root, /^drwxr-xr-x/, `bundle root must be 0755 so the service user can read it: ${root}`)
}
assert.ok(files.size > 0, 'archive is empty')

// 4. Required contents: the CLI entry point, the root manifest and lockfile, every
//    workspace manifest (no per-package lockfiles), the installer.
assert.ok(
  files.has('packages/server/bin/peernotes-server.mjs'),
  'archive lacks packages/server/bin/peernotes-server.mjs'
)
for (const f of ['package.json', 'package-lock.json']) assert.ok(files.has(f), `archive lacks ${f}`)
for (const dir of [
  'packages/core',
  'packages/shared',
  'packages/mcp',
  'packages/server',
  'packages/editor',
  'apps/desktop',
  'apps/mobile'
]) {
  assert.ok(files.has(`${dir}/package.json`), `archive lacks ${dir}/package.json`)
}
for (const entry of files) {
  assert.ok(
    !/^(packages|apps)\/[^/]+\/package-lock\.json$/.test(entry),
    `archive ships a per-package lockfile: ${entry}`
  )
}
for (const dir of ['packages/editor', 'apps/desktop', 'apps/mobile']) {
  const extra = [...files].filter((f) => f.startsWith(`${dir}/`) && f !== `${dir}/package.json`)
  assert.deepEqual(extra, [], `${dir} must be manifest-only`)
}
// The installer does one workspace install from the root lockfile.
const installer = fs.readFileSync(path.join(ROOT, 'scripts', 'install-server.sh'), 'utf8')
assert.ok(
  installer.includes('ci --omit=dev -w packages/server --include-workspace-root=false'),
  'installer lacks the single workspace npm ci'
)
assert.ok(files.has('install-server.sh'), 'archive lacks install-server.sh')

// 5. Nothing filtered may ship: no node_modules, tests or spike directories,
//    on any path segment.
const BANNED_SEGMENTS = new Set(['node_modules', 'test', 'tests', 'spike'])
for (const entry of entries) {
  const bad = entry.split('/').find((segment) => BANNED_SEGMENTS.has(segment))
  assert.ok(!bad, `archive contains a "${bad}" path segment: ${entry}`)
}

// 6. The sidecar holds the tarball's hash in `sha256sum -c` format.
const sidecarText = fs.readFileSync(sidecar, 'utf8').trim()
const match = sidecarText.match(/^([0-9a-f]{64})[ \t]+(.+)$/)
assert.ok(match, `sidecar is not in sha256sum -c format: ${JSON.stringify(sidecarText)}`)
assert.equal(match[2], tarName, 'sidecar names a different file than the tarball')
const actual = crypto.createHash('sha256').update(fs.readFileSync(tarball)).digest('hex')
assert.equal(match[1], actual, 'sidecar hash does not match the tarball')

console.log(`pack-server OK: ${tarName} (${entries.length} entries, sha256 verified)`)
