// Export path safety (main/export-utils.js): names come from notes, so they are untrusted.
//
//   node apps/desktop/test/export-utils.test.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { sanitizeSegment, sanitizeExportPath, planExport, writeExport } = require('../main/export-utils.js')

// normal names keep their folders
assert.equal(sanitizeExportPath('Work/Plans/Q3.md'), 'Work/Plans/Q3.md')
assert.equal(sanitizeExportPath('नोट्स/आज.md'), 'नोट्स/आज.md')
// traversal and absolute paths cannot escape
assert.equal(sanitizeExportPath('../../etc/passwd'), 'etc/passwd')
assert.equal(sanitizeExportPath('a/../../b.md'), 'a/b.md')
assert.equal(sanitizeExportPath('/abs/olute.md'), 'abs/olute.md')
assert.equal(sanitizeExportPath('\\\\server\\share\\x.md'), 'server/share/x.md')
assert.equal(sanitizeExportPath('C:\\Windows\\win.ini'), 'C_/Windows/win.ini')
assert.equal(sanitizeExportPath('..'), '')
assert.equal(sanitizeExportPath('.'), '')
assert.equal(sanitizeExportPath(''), '')
// characters Windows rejects
assert.equal(sanitizeSegment('a<b>c:d"e|f?g*h.md'), 'a_b_c_d_e_f_g_h.md')
assert.equal(sanitizeSegment('tab\there\u0000.md'), 'tab_here_.md')
// trailing dots / spaces are stripped, reserved names are prefixed (with or without extension)
assert.equal(sanitizeSegment('notes. . '), 'notes')
assert.equal(sanitizeSegment('CON'), '_CON')
assert.equal(sanitizeSegment('con.md'), '_con.md')
assert.equal(sanitizeSegment('Lpt1.txt'), '_Lpt1.txt')
assert.equal(sanitizeSegment('COM0'), '_COM0')
assert.equal(sanitizeSegment('console.md'), 'console.md')
// long names are cut but keep the extension
const long = sanitizeSegment('x'.repeat(300) + '.md')
assert.ok(long.length <= 120 && long.endsWith('.md'))

// duplicates (case-insensitive) get a counter
const plan = planExport([
  { name: 'A.md', content: '1' },
  { name: 'a.md', content: '2' },
  { name: 'A.md', content: '3' },
  { name: '../', content: 'dropped' },
  { name: 7, content: 'bad' }
])
assert.deepEqual(
  plan.map((p) => p.rel),
  ['A.md', 'a (2).md', 'A (3).md']
)

// real writes stay inside the chosen folder and never overwrite
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pn-export-'))
try {
  fs.writeFileSync(path.join(root, 'Existing.md'), 'keep me')
  const out = writeExport(root, [
    { name: 'Existing.md', content: 'new' },
    { name: 'Work/../../escape.md', content: 'x' },
    { name: 'Work/Plan.md', content: 'plan' },
    { name: 'peernotes-export.json', content: '{}' },
    {
      name: 'attachments/abc.png',
      content: Buffer.from([0x89, 0x50, 0x00, 0xff, 0x0a]).toString('base64'),
      encoding: 'base64'
    }
  ])
  assert.equal(out.notes, 3, 'attachments are not counted as notes')
  assert.equal(out.written, 5)
  // base64 entries are written as their raw bytes
  assert.deepEqual([...fs.readFileSync(path.join(root, 'attachments', 'abc.png'))], [0x89, 0x50, 0x00, 0xff, 0x0a])
  assert.equal(fs.readFileSync(path.join(root, 'Existing.md'), 'utf8'), 'keep me')
  assert.equal(fs.readFileSync(path.join(root, 'Existing (2).md'), 'utf8'), 'new')
  assert.equal(fs.readFileSync(path.join(root, 'Work', 'Plan.md'), 'utf8'), 'plan')
  assert.equal(fs.readFileSync(path.join(root, 'Work', 'escape.md'), 'utf8'), 'x')
  assert.ok(!fs.existsSync(path.join(root, '..', 'escape.md')))
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

console.log('PASS export-utils.test.mjs')
