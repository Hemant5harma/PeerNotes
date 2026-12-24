// The apps consume packages/* through workspace links, not copies: the sync
// scripts and the copied directories are gone and the wiring is declared.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getFileInfo } from 'prettier'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const json = (...p) => JSON.parse(read(...p))

test('the copy scripts and copied directories no longer exist', () => {
  for (const rel of [
    'scripts/sync-core.js',
    'scripts/sync-shared.js',
    'apps/mobile/backend/core',
    'apps/desktop/core',
    'apps/desktop/src/shared',
    'apps/mobile/src/shared'
  ]) {
    assert.ok(!fs.existsSync(path.join(ROOT, rel)), `${rel} must not exist`)
  }
})

test('no package.json script mentions sync-core or sync-shared', () => {
  for (const rel of ['package.json', 'apps/desktop/package.json', 'apps/mobile/package.json']) {
    for (const [name, cmd] of Object.entries(json(rel).scripts ?? {})) {
      assert.ok(!/sync-(core|shared)/.test(cmd) && !/sync-(core|shared)/.test(name), `${rel} script ${name}`)
    }
  }
})

test('both apps depend on the internal packages with the workspace specifier', () => {
  for (const app of ['desktop', 'mobile']) {
    const deps = json('apps', app, 'package.json').dependencies
    assert.equal(deps['@peernotes/core'], '*', `${app} @peernotes/core`)
    assert.equal(deps['@peernotes/shared'], '*', `${app} @peernotes/shared`)
  }
  assert.equal(json('apps/desktop/package.json').dependencies['@peernotes/editor'], '*')
})

test('desktop main and the mobile worklet require @peernotes/core', () => {
  assert.match(read('apps/desktop/main/main.js'), /require\('@peernotes\/core'\)/)
  assert.match(read('apps/mobile/backend/worklet.js'), /require\('@peernotes\/core'\)/)
})

test('the generated editor bundle is not tracked', () => {
  assert.match(read('.gitignore'), /^apps\/mobile\/src\/generated\/$/m)
})

test('formatting checks this checkout without traversing nested Git worktrees', async () => {
  const options = { ignorePath: path.join(ROOT, '.prettierignore'), resolveConfig: false }
  const source = 'packages/core/lib/core.js'
  assert.equal((await getFileInfo(path.join(ROOT, source), options)).ignored, false)
  assert.equal((await getFileInfo(path.join(ROOT, '.claude/worktrees/other', source), options)).ignored, true)
})

test('removed dead code stays removed', () => {
  for (const rel of [
    'packages/core/spike',
    'apps/desktop/src/hooks/useAutosave.ts',
    'apps/desktop/src/theme-shared.ts',
    'scripts/cdp-screenshots.mjs'
    // apps/mobile/assets/splash-icon.png is a real asset again since
    // add-brand-identity; scripts/test/brand-assets.test.mjs keeps the Expo
    // template version out by hash.
  ]) {
    assert.ok(!fs.existsSync(path.join(ROOT, rel)), `${rel} must not exist`)
  }
  assert.ok(!('gate0' in (json('packages/core/package.json').scripts ?? {})), 'core has no gate0 script')
  assert.ok(!/fixture/.test(read('packages/core/index.js')), 'core index does not export test fixtures')
})

test('core modules have plain names', () => {
  const suffixed = fs.readdirSync(path.join(ROOT, 'packages/core/lib')).filter((f) => /2\.js$/.test(f))
  assert.deepEqual(suffixed, [], 'no numbered module copies in packages/core/lib')
})

// fix-mobile-test-script: root `npm test` runs every mobile suite. The root
// test:mobile delegates to the mobile `test` script, and that script runs
// every test:* script the mobile workspace defines.
test('root test:mobile runs every mobile test:* script', () => {
  assert.equal(json('package.json').scripts['test:mobile'], 'npm run test -w peernotes-mobile')
  const scripts = json('apps/mobile/package.json').scripts
  const run = new Set([...scripts.test.matchAll(/npm run (test:[\w-]+)/g)].map((m) => m[1]))
  const missing = Object.keys(scripts).filter((name) => name.startsWith('test:') && !run.has(name))
  assert.deepEqual(missing, [], `apps/mobile "test" leaves out: ${missing.join(', ')}`)
})
