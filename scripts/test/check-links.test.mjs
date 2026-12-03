// Tests for scripts/check-links.mjs, driven by fixture files.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractLinks, findBrokenLinks } from '../check-links.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.resolve(HERE, '..', 'check-links.mjs')

const existing = new Set(['README.md', 'docs/a.md', 'docs/img/x.png'])
const exists = (p) => existing.has(p)

test('a link to an existing file is fine, relative to the linking file', () => {
  const broken = findBrokenLinks(
    {
      'README.md': '[a](docs/a.md) and ![x](docs/img/x.png)',
      'docs/b.md': '[up](../README.md) [sibling](a.md) [self](./a.md)'
    },
    exists
  )
  assert.deepEqual(broken, [])
})

test('a link to a missing file is reported with file, line and target', () => {
  const broken = findBrokenLinks(
    {
      'docs/b.md': 'intro\n\nsee [gone](missing.md) and [ok](a.md)'
    },
    exists
  )
  assert.deepEqual(broken, [{ file: 'docs/b.md', line: 3, target: 'missing.md' }])
})

test('external links, mailto and pure anchors are ignored', () => {
  const text = [
    '[w](https://example.com/nope.md)',
    '[h](http://example.com/x)',
    '[m](mailto:a@example.com)',
    '[top](#heading)',
    '[proto](//example.com/x)'
  ].join('\n')
  assert.deepEqual(extractLinks(text), [])
  assert.deepEqual(findBrokenLinks({ 'README.md': text }, exists), [])
})

test('a #fragment is stripped before the file is checked', () => {
  assert.deepEqual(findBrokenLinks({ 'README.md': '[a](docs/a.md#section) [b](docs/nope.md#x)' }, exists), [
    { file: 'README.md', line: 1, target: 'docs/nope.md' }
  ])
})

test('code spans and fenced blocks are not links', () => {
  const text = 'use `[x](nope.md)`\n```\n[y](nope2.md)\n```\n'
  assert.deepEqual(findBrokenLinks({ 'README.md': text }, exists), [])
})

test('the real tree has no broken links', () => {
  const res = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
})
