import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import noteFile from '../main/note-file.js'

const { createNoteFile, noteFileName, validNoteFile } = noteFile
const sample = '  café\r\n東京\n\n'

async function fixture(t, overrides = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pn-note-file-test-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const shareRoot = path.join(root, 'shared-notes')
  const clipboardWrites = []
  const saves = []
  const shown = []
  const file = createNoteFile({
    app: { getPath: () => root, getLocale: () => 'en-US' },
    platform: 'linux',
    clipboard: { writeBuffer: (...args) => clipboardWrites.push(args) },
    dialog: {
      showSaveDialog: async (_win, options) => {
        saves.push(options)
        return { canceled: false, filePath: options.defaultPath }
      }
    },
    shell: { showItemInFolder: (target) => shown.push(target) },
    ...overrides
  })
  return { file, root, shareRoot, clipboardWrites, saves, shown }
}

test('filenames keep title dots and avoid duplicate extensions', () => {
  assert.equal(noteFileName('v1.2', 'pdf'), 'v1.2.pdf')
  assert.equal(noteFileName('a.md', 'md'), 'a.md')
  assert.equal(noteFileName('a.MD', 'md'), 'a.md')
  assert.equal(noteFileName('a.md', 'pdf'), 'a.md.pdf')
  assert.equal(noteFileName(' . ', 'txt'), 'Untitled.txt')
  assert.equal(noteFileName('NUL', 'md'), '_NUL.md')
  assert.equal(noteFileName('..\\a/b:c?', 'pdf'), '.._a_b_c_.pdf')
  assert.ok(Buffer.byteLength(noteFileName('界'.repeat(150), 'md')) <= 255)
})

test('validates the action, format, name and format-specific content', async (t) => {
  const { file } = await fixture(t)
  const params = { action: 'copy', format: 'md', name: 'Note', content: '' }
  assert.ok(validNoteFile(params))
  assert.ok(validNoteFile({ ...params, format: 'pdf', content: undefined }))
  for (const invalid of [
    null,
    [],
    { ...params, action: 'open' },
    { ...params, format: '__proto__' },
    { ...params, format: 'PDF' },
    { ...params, name: 42 },
    { ...params, content: undefined },
    { ...params, content: false },
    { ...params, format: 'pdf' }
  ]) {
    assert.ok(!validNoteFile(invalid))
    await assert.rejects(file.write(invalid), TypeError)
  }
})

test('saves exact UTF-8 bytes and reveals only the saved file', async (t) => {
  const { file, saves, root, shown } = await fixture(t)
  file.showSaved()
  assert.deepEqual(shown, [])
  for (const [format, label] of [
    ['md', 'Markdown'],
    ['txt', 'Plain text']
  ]) {
    const fileName = 'Q1.' + format
    assert.deepEqual(await file.write({ action: 'save', format, name: 'Q1', content: sample }), { fileName })
    const expected = path.join(root, fileName)
    assert.deepEqual(saves.at(-1), { defaultPath: expected, filters: [{ name: label, extensions: [format] }] })
    assert.deepEqual(await fs.readFile(expected), Buffer.from(sample, 'utf8'))
    file.showSaved()
    assert.equal(shown.at(-1), expected)
  }
})

test('cancelling the save dialog leaves no file to reveal', async (t) => {
  const { file, root, shown } = await fixture(t, {
    dialog: { showSaveDialog: async () => ({ canceled: true }) }
  })
  assert.deepEqual(await file.write({ action: 'save', format: 'md', name: 'Q1', content: sample }), { canceled: true })
  assert.deepEqual(await fs.readdir(root), [])
  file.showSaved()
  assert.deepEqual(shown, [])
})

test('cleans stale shares, replaces previous copies and cleans up at quit', async (t) => {
  const { file, shareRoot, clipboardWrites } = await fixture(t)
  await fs.mkdir(shareRoot)
  await fs.writeFile(path.join(shareRoot, 'old.md'), 'stale note')
  file.cleanupShared()
  await assert.rejects(fs.stat(shareRoot), { code: 'ENOENT' })

  await file.write({ action: 'copy', format: 'txt', name: 'Café #1', content: sample })
  const [type, bytes] = clipboardWrites[0]
  assert.equal(type, 'text/uri-list')
  assert.match(bytes.toString(), /Caf%C3%A9%20%231\.txt\r\n$/)
  const firstFile = fileURLToPath(bytes.toString().trim())
  assert.deepEqual(await fs.readFile(firstFile), Buffer.from(sample, 'utf8'))

  await file.write({ action: 'copy', format: 'md', name: 'Café #1', content: sample })
  const nextFile = fileURLToPath(clipboardWrites[1][1].toString().trim())
  assert.notEqual(path.dirname(firstFile), path.dirname(nextFile))
  assert.deepEqual(await fs.readFile(nextFile), Buffer.from(sample, 'utf8'))
  await assert.rejects(fs.stat(firstFile), { code: 'ENOENT' })
  file.close()
  await assert.rejects(fs.stat(shareRoot), { code: 'ENOENT' })
})

test('another profile starting, copying and quitting keeps the copied file', async (t) => {
  const first = await fixture(t)
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'pn-note-file-temp-'))
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const paths = (root) => ({
    app: { getPath: (name) => (name === 'userData' ? root : temp), getLocale: () => 'en-US' }
  })
  const one = await fixture(t, paths(first.root))
  const two = await fixture(t, paths((await fixture(t)).root))
  await one.file.write({ action: 'copy', format: 'md', name: 'Q1', content: sample })
  const copied = fileURLToPath(one.clipboardWrites[0][1].toString().trim())
  two.file.cleanupShared()
  await two.file.write({ action: 'copy', format: 'md', name: 'Q2', content: sample })
  two.file.close()
  assert.deepEqual(await fs.readFile(copied), Buffer.from(sample, 'utf8'))
})

test('macOS uses a native file URL', async (t) => {
  const { file, shareRoot, clipboardWrites } = await fixture(t, { platform: 'darwin' })
  await file.write({ action: 'copy', format: 'md', name: 'Café #1', content: sample })
  const [directory] = await fs.readdir(shareRoot)
  assert.deepEqual(clipboardWrites, [
    ['public.file-url', Buffer.from(pathToFileURL(path.join(shareRoot, directory, 'Café #1.md')).href)]
  ])
})

test('Windows gives PowerShell the path only through its environment and cleans up on failure', async (t) => {
  const systemRoot = 'C:\\Windows'
  const name = "a' & $env USERNAME [1]"
  let invocation
  const { file, shareRoot } = await fixture(t, {
    platform: 'win32',
    env: { SystemRoot: systemRoot },
    run: async (...args) => {
      invocation = args
      assert.deepEqual(await fs.readFile(args[2].env.PN_FILE), Buffer.from(sample, 'utf8'))
      throw new Error('exit 1')
    }
  })
  await assert.rejects(file.write({ action: 'copy', format: 'md', name, content: sample }), /exit 1/)
  const [exe, args, options] = invocation
  assert.equal(exe, path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'))
  assert.deepEqual(args, [
    '-NoProfile',
    '-NonInteractive',
    '-STA',
    '-Command',
    "$ErrorActionPreference = 'Stop'; Set-Clipboard -LiteralPath $env:PN_FILE"
  ])
  assert.equal(path.basename(options.env.PN_FILE), name + '.md')
  assert.equal(options.windowsHide, true)
  assert.ok(options.timeout > 0)
  await assert.rejects(fs.stat(shareRoot), { code: 'ENOENT' })
})

test('prints with the locale paper size, accessibility metadata and unzoomed layout', async (t) => {
  const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x80])
  for (const [locale, size] of [
    ['en-US', 'Letter'],
    ['fr-CA', 'Letter'],
    ['es-MX', 'Letter'],
    ['en-GB', 'A4']
  ]) {
    const { file, root } = await fixture(t, { app: { getPath: () => root, getLocale: () => locale } })
    const zoom = []
    const webContents = {
      getZoomFactor: () => 1.5,
      setZoomFactor: (value) => zoom.push(value),
      isDestroyed: () => false,
      printToPDF: async (options) => {
        assert.deepEqual(zoom, [1])
        assert.equal(options.pageSize, size)
        assert.equal(options.printBackground, true)
        assert.equal(options.preferCSSPageSize, false)
        assert.equal(options.generateTaggedPDF, true)
        assert.equal(options.generateDocumentOutline, true)
        assert.equal(options.margins.top, 18 / 25.4)
        return pdf
      }
    }
    await file.write({ action: 'save', format: 'pdf', name: 'v1.2' }, { webContents })
    assert.deepEqual(zoom, [1, 1.5])
    assert.deepEqual(await fs.readFile(path.join(root, 'v1.2.pdf')), pdf)
  }
})
