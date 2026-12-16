// Tests for scripts/check-versions.js, driven by fixture manifests and lockfiles.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { checkVersions, lockedVersions, findCopyImports } = require('../check-versions.js')

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.resolve(HERE, '..', 'check-versions.js')

function fixture() {
  const root = { name: 'peernotes', version: '1.0.0' }
  const packages = {
    core: {
      name: '@peernotes/core',
      version: '1.0.0',
      dependencies: { yjs: '1.0.0', 'sodium-native': '2.0.0', 'isomorphic-git': '3.0.0' }
    },
    server: {
      name: '@peernotes/server',
      version: '1.0.0',
      dependencies: { '@peernotes/core': '*', '@peernotes/mcp': '*', 'sodium-native': '2.0.0' }
    },
    mcp: { name: '@peernotes/mcp', version: '1.0.0', dependencies: {} },
    desktop: {
      name: 'peernotes-desktop',
      version: '1.0.0',
      dependencies: { '@peernotes/core': '*', yjs: '1.0.0' }
    },
    mobile: { name: 'peernotes-mobile', version: '1.0.0', dependencies: { '@peernotes/core': '*' } }
  }
  const lock = {
    packages: {
      '': {},
      'node_modules/yjs': { version: '1.0.0' },
      'node_modules/sodium-native': { version: '2.0.0' },
      'node_modules/isomorphic-git': { version: '3.0.0' },
      'node_modules/@peernotes/core': { resolved: 'packages/core', link: true }
    }
  }
  return { packages, lock, root }
}

test('a consistent workspace passes', () => {
  assert.deepEqual(checkVersions(fixture()), [])
})

test('an internal dependency that is not the workspace specifier is flagged', () => {
  const f = fixture()
  f.packages.server.dependencies['@peernotes/core'] = 'file:../core'
  f.packages.server.dependencies['@peernotes/mcp'] = '1.2.3'
  const problems = checkVersions(f)
  assert.ok(problems.includes('server @peernotes/core: want * got file:../core'), problems.join('\n'))
  assert.ok(problems.includes('server @peernotes/mcp: want * got 1.2.3'), problems.join('\n'))
})

test('an app that only lists the internal packages passes (no copy of core dependencies needed)', () => {
  const f = fixture()
  f.packages.desktop.dependencies = { '@peernotes/core': '*', '@peernotes/shared': '*' }
  f.packages.mobile.dependencies = { '@peernotes/core': '*' }
  assert.deepEqual(checkVersions(f), [])
})

test('the server must pin the same sodium-native as core', () => {
  const f = fixture()
  f.packages.server.dependencies['sodium-native'] = '2.0.1'
  assert.deepEqual(checkVersions(f), ['server sodium-native: want 2.0.0 got 2.0.1'])
})

test('relative imports into packages/ or a shared copy are flagged', () => {
  const found = findCopyImports({
    'apps/desktop/src/a.ts': [
      "import { x } from '../../../packages/shared/src/settings'",
      "import y from './shared/palette'"
    ].join('\n'),
    'apps/mobile/backend/worklet.js': ["const core = require('./core')", "const z = require('../../shared/x')"].join(
      '\n'
    ),
    'apps/mobile/src/ok.ts': [
      "import { x } from '@peernotes/shared/palette'",
      "import q from './local'",
      "const w = await import('../hooks/useX')"
    ].join('\n')
  })
  assert.deepEqual(found, [
    'apps/desktop/src/a.ts: ../../../packages/shared/src/settings',
    'apps/desktop/src/a.ts: ./shared/palette',
    'apps/mobile/backend/worklet.js: ../../shared/x'
  ])
})

test('a package resolved twice in the lockfile is flagged', () => {
  const f = fixture()
  f.lock.packages['node_modules/foo/node_modules/yjs'] = { version: '1.0.5' }
  assert.deepEqual(lockedVersions(f.lock, 'yjs'), ['1.0.0', '1.0.5'])
  const problems = checkVersions(f)
  assert.deepEqual(problems, ['lockfile resolves yjs more than once: 1.0.0, 1.0.5'])
})

test('a lockfile version that differs from core, or a missing entry, is flagged', () => {
  const f = fixture()
  f.lock.packages['node_modules/yjs'].version = '1.0.9'
  delete f.lock.packages['node_modules/isomorphic-git']
  const problems = checkVersions(f)
  assert.ok(problems.includes('lockfile yjs: want 1.0.0 got 1.0.9'), problems.join('\n'))
  assert.ok(problems.includes('lockfile does not resolve isomorphic-git'), problems.join('\n'))
})

test('a shared package that differs from the root version, or an app without one, is flagged', () => {
  const f = fixture()
  f.packages.core.version = '0.9.0'
  delete f.packages.mobile.version
  assert.deepEqual(checkVersions(f), ['core version: want 1.0.0 got 0.9.0', 'mobile package.json has no version'])
})

test('each app may have its own version, but app.json must match the mobile package', () => {
  const f = fixture()
  f.packages.desktop.version = '1.0.1'
  f.packages.mobile.version = '1.2.0'
  f.packages.server.version = '1.0.3'
  f.mobileConfig = { expo: { version: '1.2.0' } }
  assert.deepEqual(checkVersions(f), [])
  f.mobileConfig.expo.version = '1.0.0'
  assert.deepEqual(checkVersions(f), ['mobile app.json version: want 1.2.0 got 1.0.0'])
})

test('a root package without a version is flagged', () => {
  const f = fixture()
  delete f.root.version
  assert.deepEqual(checkVersions(f), ['root package.json has no version'])
})

test('the real tree passes', () => {
  const res = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
})
