// Run with Electron after build:renderer. Only synthetic strokes and temporary profile data.
const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { HEADER } = require('../../../packages/core/lib/ink')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peernotes-ink-'))
app.setPath('userData', path.join(dir, 'profile'))
app.disableHardwareAcceleration()
const target = { spaceId: 'a'.repeat(64), noteId: 'b'.repeat(32) }
const space = {
  spaceId: target.spaceId,
  name: 'Personal',
  kind: 'personal',
  person: 'owner',
  writable: true,
  role: 'admin'
}
const folder = { folderId: 'c'.repeat(32), name: 'Lessons', order: 'a', parentId: null, deleted: false }
const note = {
  noteId: target.noteId,
  folderId: folder.folderId,
  name: 'Sine wave',
  order: 'a',
  updatedAt: Date.now(),
  seq: 0,
  deleted: false
}
const pen = (id, xy, offset = 0) => ({
  kind: 'draw',
  id,
  page: 'first',
  marker: false,
  width: 5,
  color: 1,
  offset,
  points: xy.flatMap(([x, y]) => [Math.round(x * 4), Math.round(y * 4), 50])
})
const axes = [
  { kind: 'paper', page: 'first', id: 'grid', paper: 'grid' },
  {
    ...pen('x', [
      [85, 380],
      [951, 380],
      [935, 370],
      [951, 380],
      [935, 390]
    ]),
    color: 0,
    width: 3
  },
  {
    ...pen('y', [
      [125, 635],
      [125, 120],
      [115, 136],
      [125, 120],
      [135, 136]
    ]),
    color: 0,
    width: 3
  }
]
let body = HEADER + axes.map((a) => JSON.stringify(a) + '\n').join('')
let reads = 0,
  subscribed = false
ipcMain.on('peernotes:prefs-sync', (event) => {
  event.returnValue = {}
})
ipcMain.handle('peernotes:invoke', async (_event, { method, params }) => {
  if (method === 'notes.inkRead') reads++
  if (method === 'notes.open') subscribed = params.inkPreview
  const replies = {
    'spaces.list': [space],
    'folders.list': [folder],
    'notes.list': [note],
    'notes.get': { ...note, body },
    'notes.inkRead': { body },
    'members.list': { persons: [], devices: [] },
    'privacy.list': { notes: [], folders: [], blockedFolders: [] },
    'notes.backlinks': [],
    'notes.history': [],
    'attachments.list': [],
    'devices.versions': [],
    'sync.status': [],
    'link.pending': [],
    'invites.list': [],
    'account.status': {
      personId: 'owner',
      displayName: 'Presenter',
      phraseSaved: true,
      account: { state: 'ready' },
      devices: []
    }
  }
  return { ok: true, result: replies[method] ?? {} }
})
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 880,
    webPreferences: {
      preload: path.resolve(__dirname, '../main/preload.js'),
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false
    }
  })
  const js = (source) => win.webContents.executeJavaScript(source)
  const wait = async (source) => {
    for (let i = 0; i < 200; i++) {
      if (await js(source)) return
      await delay(50)
    }
    throw Error('Timeout waiting for ' + source)
  }
  const emit = (name, data) => win.webContents.send('peernotes:event', { name, data: { ...target, ...data } })
  const send = (frame, writer = 'alice', extra = {}) =>
    emit('ink.preview', { writer, line: JSON.stringify(frame), ...extra })
  const layer = 'img[alt="Handwritten page 1"] + svg'
  const count = 'document.querySelectorAll(' + JSON.stringify(layer + ' path') + ').length'
  const d = 'document.querySelector(' + JSON.stringify(layer + ' path') + ')?.getAttribute("d")'
  const shot = async (name) => {
    // A hidden window may still hold the previous compositor frame.
    await win.webContents.capturePage()
    await js('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
    fs.writeFileSync(path.join(dir, name + '.png'), (await win.webContents.capturePage()).toPNG())
  }
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await wait('!!document.querySelector(\'[role=treeitem][aria-label="Lessons"]\')')
    await js('document.querySelector(\'[role=treeitem][aria-label="Lessons"]\').click()')
    await wait('!!document.querySelector(".note-item")')
    await js('document.querySelector(".note-item").click()')
    await wait('!!document.querySelector(' + JSON.stringify(layer) + ')')
    await delay(350)
    assert.ok(subscribed && reads)
    const before = reads
    const samples = Array.from({ length: 161 }, (_, i) => [125 + i * 5, 380 - 180 * Math.sin((i * Math.PI) / 80)])
    const frame = pen('sine', samples.slice(0, 8))
    send({ ...frame, points: [-1, 2, 3] })
    send({ ...frame, offset: 3000 })
    send(frame, 'alice', { noteId: 'another' })
    send({ ...frame, page: 'removed' })
    await delay(50)
    assert.equal(await js(count), 0)
    send(frame)
    await wait(count + '===1')
    const initial = await js(d)
    for (let i = 8; i <= 128; i += 8) {
      send(pen('sine', samples.slice(i - 8, i + 8), i - 8))
      await delay(40)
    }
    const during = await js(d)
    assert.ok(during.length > initial.length)
    assert.equal(during.split('L').length, 136, 'overlapping samples paint exactly once')
    assert.equal(reads, before, 'pen motion never refreshes the notebook')
    await shot('writing')
    send(frame, 'bob')
    await wait(count + '===2')
    send({ kind: 'cancel', id: 'sine' }, 'bob')
    await wait(count + '===1')
    assert.equal(await js(d), during)
    body += JSON.stringify(pen('sine', samples)) + '\n'
    emit('note.remoteUpdate', {})
    await wait(count + '===0')
    assert.equal(reads, before + 1)
    send(frame)
    await delay(50)
    assert.equal(await js(count), 0, 'late previews cannot cover a saved stroke')
    await shot('saved')
    send(pen('lost', [[90, 100]]))
    await wait(count + '===1')
    await delay(1650)
    assert.equal(await js(count), 0, 'disconnect expires abandoned ink')
    console.log('Pass: desktop preview, overlap, simultaneous writers, cancellation, save and expiry.', dir)
    app.exit(0)
  } catch (error) {
    await shot('failure')
    console.error(error, dir)
    app.exit(1)
  }
})
