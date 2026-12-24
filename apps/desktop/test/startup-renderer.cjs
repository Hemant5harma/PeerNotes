// Run after build:renderer with Electron, not Node. Uses the production preload
// and renderer against controlled IPC; all test state stays in ui-qa/.
const { app, BrowserWindow, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')

const output = path.resolve(__dirname, '../../../ui-qa/startup-renderer')
fs.mkdirSync(output, { recursive: true })
app.setPath('userData', path.join(output, 'profile'))
app.disableHardwareAcceleration()
const space = { spaceId: 'a'.repeat(64), name: 'Personal', kind: 'personal', writable: true, role: 'admin' }
const folder = { folderId: 'b'.repeat(32), name: 'Existing folder', parentId: null, order: 'a0', deleted: false }
const note = {
  noteId: 'c'.repeat(32),
  folderId: folder.folderId,
  name: 'Existing note before restart',
  excerpt: 'Saved before this app was opened',
  order: 'a0',
  pinned: false,
  favorite: false,
  deleted: false,
  updatedAt: Date.now(),
  updatedBy: 'test-device',
  seq: 1
}
let release
let pending = new Promise((resolve) => {
  release = resolve
})
let failure = false
let reads = 0
const errors = []
ipcMain.on('peernotes:prefs-sync', (event) => {
  event.returnValue = {}
})
ipcMain.handle('peernotes:invoke', async (_event, { method }) => {
  if (method === 'spaces.list') {
    reads++
    await pending
    if (failure) return { ok: false, error: { code: 'INTERNAL', message: 'Storage unavailable' } }
    return { ok: true, result: [space] }
  }
  const results = {
    'account.status': { displayName: 'Test owner', phraseSaved: true, account: { state: 'ready' }, devices: [] },
    'folders.list': [folder],
    'notes.list': [note],
    'privacy.list': { notes: [note.noteId], folders: [], blockedFolders: [] },
    'app.getSettings': { startAtLogin: false },
    'link.pending': []
  }
  return { ok: true, result: results[method] ?? {} }
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(win, expression) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    if (await win.webContents.executeJavaScript(expression)) return
    await sleep(50)
  }
  throw new Error('Renderer condition timed out: ' + expression)
}

app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      show: false,
      width: 1200,
      height: 800,
      webPreferences: { preload: path.resolve(__dirname, '../main/preload.js'), contextIsolation: true, sandbox: true }
    })
    win.webContents.on('console-message', (_event, details) => {
      if (details.level === 'error') errors.push(details.message)
    })
    const load = async () => {
      await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
      await waitFor(win, "document.body.innerText.includes('Loading…')")
    }
    try {
      await load()
      await waitFor(win, '!!window.__peernotesSettings')
      assert.equal(await win.webContents.executeJavaScript("!!document.querySelector('.app')"), false)
      release()
      await waitFor(win, "document.body.innerText.includes('Existing note before restart')")
      await waitFor(win, `!!document.querySelector('.note-item [aria-label="Private from AI"]')`)
      assert.equal(reads, 1, 'initial data appears without creating a space or note')
      assert.equal(
        await win.webContents.executeJavaScript(
          "document.querySelector('.notes-column .notes-count').textContent.trim()"
        ),
        '1'
      )
      fs.writeFileSync(path.join(output, 'existing-data.png'), (await win.webContents.capturePage()).toPNG())

      // A full renderer reload simulates reopening with the same stored notes.
      pending = new Promise((resolve) => {
        release = resolve
      })
      await load()
      release()
      await waitFor(win, "document.body.innerText.includes('Existing note before restart')")
      assert.equal(reads, 2)

      failure = true
      pending = new Promise((resolve) => {
        release = resolve
      })
      await load()
      release()
      await waitFor(win, "document.body.innerText.includes('Couldn’t load your notes')")
      assert.equal(await win.webContents.executeJavaScript("!!document.querySelector('.app')"), false)
      failure = false
      await win.webContents.executeJavaScript("document.querySelector('[role=alert] button').click()")
      await waitFor(win, "document.body.innerText.includes('Existing note before restart')")
      failure = true
      win.webContents.send('peernotes:event', { name: 'spaces.changed', data: {} })
      await waitFor(win, "document.body.innerText.includes('Couldn’t refresh your spaces')")
      assert.equal(
        await win.webContents.executeJavaScript("document.body.innerText.includes('Existing note before restart')"),
        true,
        'a failed refresh keeps the last successful data visible'
      )
      assert.deepEqual(errors, [], 'no renderer console errors')
      console.log('PASS startup-renderer (delayed startup, existing data, reload, failed read, Retry, failed refresh)')
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, reads, errors }, null, 2))
      app.exit(0)
    } catch (error) {
      fs.writeFileSync(
        path.join(output, 'result.json'),
        JSON.stringify({ passed: false, error: error.stack, errors }, null, 2)
      )
      console.error(error)
      app.exit(1)
    }
  })
  .catch((error) => {
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: false, error: error.stack }, null, 2))
    app.exit(1)
  })
