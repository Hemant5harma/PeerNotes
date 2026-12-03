// Tests for scripts/check-pr-title.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkPrTitle, TYPES } from '../check-pr-title.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.resolve(HERE, '..', 'check-pr-title.mjs')

test('every allowed type is accepted, with and without a scope', () => {
  for (const type of TYPES) {
    assert.deepEqual(checkPrTitle(`${type}: do the thing`), { ok: true }, type)
    assert.deepEqual(checkPrTitle(`${type}(core): do the thing`), { ok: true }, `${type}(core)`)
  }
})

test('the allowed types are the documented ones', () => {
  assert.deepEqual(TYPES, ['feat', 'fix', 'docs', 'chore', 'build', 'ci', 'refactor', 'test', 'perf', 'revert'])
})

test('a breaking-change marker is accepted before the colon', () => {
  assert.equal(checkPrTitle('feat!: drop the v1 format').ok, true)
  assert.equal(checkPrTitle('refactor(core)!: rename the dispatcher').ok, true)
})

test('scopes may contain dashes, dots, slashes and digits', () => {
  assert.equal(checkPrTitle('fix(mobile-app): crash on start').ok, true)
  assert.equal(checkPrTitle('docs(adr/0004): fix typo').ok, true)
  assert.equal(checkPrTitle('chore(deps.dev): bump eslint').ok, true)
})

test('an unknown type is rejected', () => {
  for (const title of ['feature: add x', 'Fix: add x', 'wip: add x', 'style: tidy', 'update the readme']) {
    assert.equal(checkPrTitle(title).ok, false, title)
  }
})

test('a missing or malformed colon is rejected', () => {
  for (const title of [
    'fix core: x',
    'fix(core) x',
    'fix:x',
    'fix :x',
    'fix(core):x',
    'fix(core) : x',
    'fix(core)!x'
  ]) {
    assert.equal(checkPrTitle(title).ok, false, title)
  }
})

test('an empty subject is rejected', () => {
  for (const title of ['fix: ', 'fix(core): ', 'fix:', 'feat!:   ']) {
    assert.equal(checkPrTitle(title).ok, false, JSON.stringify(title))
  }
})

test('an empty or malformed scope is rejected', () => {
  for (const title of ['fix(): x', 'fix(a b): x', 'fix((core)): x', 'fix(core: x']) {
    assert.equal(checkPrTitle(title).ok, false, title)
  }
})

test('empty, blank, non-string and padded titles are rejected', () => {
  for (const title of ['', '   ', undefined, null, 42, ' fix: x', 'fix: x ']) {
    assert.equal(checkPrTitle(title).ok, false, JSON.stringify(title))
  }
})

test('a rejection carries a reason', () => {
  const r = checkPrTitle('nope')
  assert.equal(r.ok, false)
  assert.match(r.reason, /type\(scope\)/)
})

test('CLI: reads PR_TITLE from the environment and sets the exit code', () => {
  const ok = spawnSync(process.execPath, [SCRIPT], {
    env: { ...process.env, PR_TITLE: 'fix(core): x' },
    encoding: 'utf8'
  })
  assert.equal(ok.status, 0)
  const bad = spawnSync(process.execPath, [SCRIPT], { env: { ...process.env, PR_TITLE: 'oops' }, encoding: 'utf8' })
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /Conventional Commits/)
})

test('CLI: a title with shell metacharacters is treated as plain text', () => {
  const r = spawnSync(process.execPath, [SCRIPT], {
    env: { ...process.env, PR_TITLE: 'fix: $(touch pwned) `id` "quoted"; echo hi' },
    encoding: 'utf8'
  })
  assert.equal(r.status, 0)
})
