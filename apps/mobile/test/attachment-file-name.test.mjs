// Opening a non-image attachment from Note info (audit 0.1.1): the shared file is
// named after the attachment, never a fixed .jpg, and the name is safe to use as a
// cache file name.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { attachmentFileName } from '../src/components/noteinfo/attachmentFileName.ts'

const H = 'abcdef0123456789'

// The real name and extension are kept.
assert.equal(attachmentFileName('Report 2026 (final).pdf', 'application/pdf', H), 'Report 2026 (final).pdf')
assert.equal(attachmentFileName('archive.tar.gz', 'application/gzip', H), 'archive.tar.gz')
assert.equal(attachmentFileName('Отчёт.DOCX', 'application/octet-stream', H), 'Отчёт.docx')

// Path separators, traversal and control / format characters are stripped.
assert.equal(attachmentFileName('../../etc/passwd', 'text/plain', H), 'passwd.txt')
assert.equal(attachmentFileName('C:\\Users\\x\\notes.md', 'text/markdown', H), 'notes.md')
assert.equal(attachmentFileName('evil\u202Etxt.exe', 'application/pdf', H), 'evil_txt.exe')
assert.equal(attachmentFileName('a\nb\u0000c.txt', 'text/plain', H), 'a_b_c.txt')
assert.equal(attachmentFileName('..', 'application/pdf', H), 'attach-abcdef01.pdf')

// No usable extension: from the MIME type, else 'bin' (was always 'jpg').
assert.equal(attachmentFileName('notes', 'text/plain', H), 'notes.txt')
assert.equal(attachmentFileName('', 'application/pdf', H), 'attach-abcdef01.pdf')
assert.equal(attachmentFileName('', 'application/x-unknown', H), 'attach-abcdef01.bin')
assert.equal(attachmentFileName('data', 'application/x-unknown', H), 'data.bin')

// Long names are cut, keeping the extension.
assert.equal(attachmentFileName('x'.repeat(300) + '.pdf', 'application/pdf', H), 'x'.repeat(80) + '.pdf')

// useNoteInfo builds the shared file's name with it (the hook imports React Native: source check).
const src = readFileSync(new URL('../src/components/noteinfo/useNoteInfo.ts', import.meta.url), 'utf8')
assert.match(
  src,
  /new File\(cache, attachmentFileName\(a\.name, a\.mime, info\.hash\)\)/,
  'useNoteInfo names the file with attachmentFileName'
)
assert.match(
  src,
  /new Directory\(Paths\.cache, `attach-\$\{info\.hash\}`\)/,
  'each attachment has its own cache directory'
)

console.log('attachment-file-name.test: ok')
