// Tests for scripts/check-dco.mjs: pure fixtures plus one run against a scratch git repo.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findUnsigned, splitLog } from '../check-dco.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.resolve(HERE, '..', 'check-dco.mjs')

test('a commit with a sign-off trailer passes', () => {
  assert.deepEqual(findUnsigned(['fix(core): x\n\nbody\n\nSigned-off-by: Ada Lovelace <ada@example.com>']), [])
})

test('a commit without a sign-off is reported with its subject and position', () => {
  const bad = findUnsigned([
    'feat: a\n\nSigned-off-by: A B <a@example.com>',
    'fix: no signoff\n\nsome body',
    'docs: also none'
  ])
  assert.deepEqual(bad, [
    { index: 1, subject: 'fix: no signoff' },
    { index: 2, subject: 'docs: also none' }
  ])
})

test('the trailer needs a name and an email address', () => {
  for (const trailer of [
    'Signed-off-by:',
    'Signed-off-by: Ada',
    'Signed-off-by: <ada@example.com>',
    'Signed-off-by: Ada <not-an-email>',
    'Signed-off-by: Ada ada@example.com',
    'Signed-off-by: Ada <ada@example.com> trailing text'
  ]) {
    assert.equal(findUnsigned([`fix: x\n\n${trailer}`]).length, 1, trailer)
  }
})

test('the trailer is case-insensitive and may be followed by other trailers', () => {
  assert.deepEqual(findUnsigned(['fix: x\n\nsigned-off-by: A <a@b.co>\nCo-authored-by: B <b@c.co>']), [])
  assert.deepEqual(findUnsigned(['fix: x\n\nSigned-off-by: A <a@b.co>\r\nCo-authored-by: B <b@c.co>']), [])
})

test('a sign-off must start its own line', () => {
  assert.equal(findUnsigned(['fix: x Signed-off-by: A <a@b.co>']).length, 1)
})

test('merge commits are ignored', () => {
  assert.deepEqual(
    findUnsigned([
      "Merge branch 'main' into feature",
      'Merge pull request #12 from a/b\n\nfix: x',
      "Merge remote-tracking branch 'origin/main'"
    ]),
    []
  )
})

test('empty messages are skipped and an empty list is fine', () => {
  assert.deepEqual(findUnsigned([]), [])
  assert.deepEqual(findUnsigned(['', '  \n ']), [])
})

test('splitLog splits git log output on NUL and drops blanks', () => {
  assert.deepEqual(splitLog('a\n\nSigned-off-by: A <a@b.co>\n\0\nb\n\0'), ['a\n\nSigned-off-by: A <a@b.co>', 'b'])
  assert.deepEqual(splitLog(''), [])
})

test('CLI: checks a real commit range', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pn-dco-'))
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' }
    })
  try {
    git('init', '-q', '-b', 'main')
    git('config', 'user.name', 'Test User')
    git('config', 'user.email', 'test@example.com')
    git('config', 'commit.gpgsign', 'false')
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a')
    git('add', '.')
    git('commit', '-q', '--no-verify', '-m', 'chore: base')
    const base = git('rev-parse', 'HEAD').trim()

    fs.writeFileSync(path.join(dir, 'a.txt'), 'b')
    git('commit', '-q', '--no-verify', '-a', '-s', '-m', 'fix: signed')
    const signedHead = git('rev-parse', 'HEAD').trim()
    fs.writeFileSync(path.join(dir, 'a.txt'), 'c')
    git('commit', '-q', '--no-verify', '-a', '-m', 'fix: unsigned')
    const unsignedHead = git('rev-parse', 'HEAD').trim()

    const ok = spawnSync(process.execPath, [SCRIPT, base, signedHead], { cwd: dir, encoding: 'utf8' })
    assert.equal(ok.status, 0, ok.stderr)
    const bad = spawnSync(process.execPath, [SCRIPT, base, unsignedHead], { cwd: dir, encoding: 'utf8' })
    assert.equal(bad.status, 1)
    assert.match(bad.stderr, /fix: unsigned/)
    assert.doesNotMatch(bad.stderr, /fix: signed/)
    const usage = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8' })
    assert.equal(usage.status, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
