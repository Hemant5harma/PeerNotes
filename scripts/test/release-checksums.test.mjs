import test from 'node:test'
import { findBash } from './find-bash.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { releaseChecksums } from '../release-checksums.mjs'

const script = fileURLToPath(new URL('../release-checksums.mjs', import.meta.url))

test('writes sorted SHA-256 lines, skips directories and itself, and can run again', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'peernotes-checksums-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(path.join(dir, 'subdirectory'))
  await writeFile(path.join(dir, 'subdirectory', 'ignored'), 'nested')
  const files = { 'z-last.exe': Buffer.alloc(1024 * 1024 + 5, 42), 'a first.zip': 'abc' }
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(dir, name), content)
  await writeFile(path.join(dir, 'SHA256SUMS'), 'stale contents')
  const expected = Object.keys(files)
    .sort()
    .map((name) => `${createHash('sha256').update(files[name]).digest('hex')}  ${name}\n`)
    .join('')
  assert.equal(await releaseChecksums(dir), expected)
  assert.equal(await readFile(path.join(dir, 'SHA256SUMS'), 'utf8'), expected)
  const result = spawnSync(process.execPath, [script, dir], { encoding: 'utf8', timeout: 10000, input: '' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(await readFile(path.join(dir, 'SHA256SUMS'), 'utf8'), expected)

  const check = spawnSync(
    findBash() ?? 'bash',
    ['-c', 'cd "$1" && sha256sum -c SHA256SUMS', 'checksums', dir.replaceAll('\\', '/')],
    { encoding: 'utf8', timeout: 10000, input: '' }
  )
  assert.equal(check.status, 0, check.stderr)
})

test('an empty directory produces an empty manifest', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'peernotes-empty-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  assert.equal(await releaseChecksums(dir), '')
  assert.equal(await readFile(path.join(dir, 'SHA256SUMS'), 'utf8'), '')
})

test('bad CLI arguments fail with usage and never wait for stdin', () => {
  for (const args of [[], ['one', 'two'], [script], [path.join(script, 'absent')]]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 10000, input: '' })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /Usage: node scripts\/release-checksums\.mjs <dir>/)
  }
})
