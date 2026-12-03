// Bundles the Bare worklet exactly as `npm run bundle:backend` does (into a temp
// file) and inspects the module table. Git backup is desktop-only: the bundle
// must hold core's stub, never lib/backup, isomorphic-git or child_process code.
// Every module path must stay inside the bundle: with npm workspaces the
// dependencies live in the repo-root node_modules, and a path like
// /../../node_modules/x escapes the bundle once bare-kit mounts it, so the
// worklet aborts on start (fix-android-bundle-paths).
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const mobileDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(mobileDir, 'package.json'))
const barePackBin = path.join(path.dirname(require.resolve('bare-pack')), 'bin.js')

function bundleModules() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pn-bare-'))
  const out = path.join(tmp, 'app.bundle.mjs')
  try {
    const res = spawnSync(
      process.execPath,
      [
        barePackBin,
        '--base',
        '../..',
        '--host',
        'android-arm64',
        '--host',
        'android-x64',
        '--linked',
        '--imports',
        'backend/imports.cjs',
        '--out',
        out,
        'backend/worklet.js'
      ],
      { cwd: mobileDir, encoding: 'utf8' }
    )
    assert.equal(res.status, 0, res.stderr)
    // The wrapper is `export default "<length>\n<json header>\n..."`.
    const src = fs.readFileSync(out, 'utf8')
    const body = JSON.parse(src.slice(src.indexOf('"'), src.lastIndexOf('"') + 1))
    const start = body.indexOf('\n') + 1
    const header = JSON.parse(body.slice(start, body.indexOf('\n', start)))
    return { modules: Object.keys(header.resolutions), header }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

test('the Bare bundle holds the backup stub and no desktop-only backup code', { timeout: 120000 }, () => {
  const { modules } = bundleModules()
  assert.ok(
    modules.some((m) => m.endsWith('/packages/core/lib/shim/backup-unavailable.js')),
    'backup stub present'
  )
  assert.ok(
    modules.some((m) => m.endsWith('/packages/core/index.js')),
    'core is bundled from the workspace package'
  )
  assert.deepEqual(
    modules.filter((m) => m.includes('/lib/backup/')),
    [],
    'lib/backup must not be bundled'
  )
  assert.deepEqual(
    modules.filter((m) => m.includes('node_modules/isomorphic-git/')),
    [],
    'isomorphic-git must not be bundled'
  )
  for (const dep of ['sodium-native', 'corestore', 'hyperswarm']) {
    assert.ok(
      modules.some((m) => m.includes(`/node_modules/${dep}/`)),
      `${dep} present`
    )
  }
})

test('every module path in the Bare bundle stays inside the bundle', { timeout: 120000 }, () => {
  const { header } = bundleModules()
  const pkg = JSON.parse(fs.readFileSync(path.join(mobileDir, 'package.json'), 'utf8'))
  assert.match(pkg.scripts['bundle:backend'], /--base \.\.\/\.\. /, 'bundle:backend packs from the repo root')
  assert.equal(header.main, '/apps/mobile/backend/worklet.js')
  const paths = [...Object.keys(header.files), ...Object.keys(header.resolutions)]
  for (const r of Object.values(header.resolutions)) {
    for (const v of Object.values(r)) if (typeof v === 'string') paths.push(v)
  }
  assert.deepEqual(
    paths.filter((p) => p.includes('/../') || p.startsWith('..')),
    [],
    'no path may climb out of the bundle'
  )
  assert.ok(
    Object.keys(header.files).includes('/node_modules/bare-path/index.js'),
    'bare-path is bundled at the root path'
  )
})

// The Bare runtime compiled into react-native-bare-kit 0.16.0 (the version string
// in its libbare-kit.so). An addon whose `engines.bare` asks for more needs
// symbols this runtime lacks, and the worklet aborts with CANNOT_LOAD on start:
// bare-type 1.6.0 (bare >=1.37.0) did exactly that (fix-android-bundle-paths).
// When react-native-bare-kit is upgraded, update both values together.
const BARE_KIT_VERSION = '0.16.0'
const BARE_RUNTIME = '1.33.4'

function atLeast(have, want) {
  const a = have.split('.').map(Number)
  const b = want.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return true
}

test('every native addon in the Bare bundle runs on the bare-kit runtime', { timeout: 120000 }, () => {
  const kit = JSON.parse(fs.readFileSync(require.resolve('react-native-bare-kit/package.json'), 'utf8'))
  assert.equal(kit.version, BARE_KIT_VERSION, 'bare-kit changed: update BARE_RUNTIME to the runtime it ships')
  const { header } = bundleModules()
  assert.ok(header.addons.length > 0, 'the bundle lists its linked addons')
  const tooNew = []
  for (const addon of header.addons) {
    const m = /^linked:lib(.+)\.(\d+\.\d+\.\d+)\.so$/.exec(addon)
    assert.ok(m, `unexpected addon name ${addon}`)
    const [, name, version] = m
    // Bundle paths are relative to the repo root (--base ../..).
    const pkgPath = `/node_modules/${name}/package.json`
    assert.ok(pkgPath in header.files, `${name} is bundled from the root node_modules`)
    const pkg = JSON.parse(fs.readFileSync(path.join(mobileDir, '..', '..', pkgPath), 'utf8'))
    assert.equal(pkg.version, version, `${name} resolves to the bundled version`)
    const want = pkg.engines && pkg.engines.bare
    if (!want) continue
    const min = /^>=\s*(\d+\.\d+\.\d+)$/.exec(want.trim())
    assert.ok(min, `${name}: unsupported engines.bare range ${want}`)
    if (!atLeast(BARE_RUNTIME, min[1])) tooNew.push(`${name}@${version} needs bare ${want}`)
  }
  assert.deepEqual(tooNew, [], `addons need a newer Bare than ${BARE_RUNTIME}`)
})
