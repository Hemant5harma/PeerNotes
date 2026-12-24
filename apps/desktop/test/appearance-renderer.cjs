// Run using Electron after build:renderer. The test uses production assets
// with synthetic notes, a private profile and controlled IPC.
const { app, BrowserWindow, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const output = path.resolve(__dirname, '../../../ui-qa/appearance')
fs.mkdirSync(output, { recursive: true })
app.setPath('userData', path.join(output, 'profile'))
app.disableHardwareAcceleration()
const prefs = {}
const library = new Map()
const note = {
  noteId: 'c'.repeat(32),
  folderId: 'b'.repeat(32),
  name: 'Trip to Lisbon',
  excerpt: 'Take the first ferry.',
  updatedAt: Date.now(),
  seq: 1
}
const results = {
  'account.status': { displayName: 'Maya', phraseSaved: true, account: { state: 'ready' }, devices: [] },
  'spaces.list': [{ spaceId: 'a'.repeat(64), name: 'Personal', kind: 'personal', writable: true, role: 'admin' }],
  'folders.list': [{ folderId: note.folderId, name: 'Lisbon', parentId: null, order: 'a0' }],
  'notes.list': [note],
  'privacy.list': { notes: [], folders: [], blockedFolders: [] },
  'app.getSettings': { startAtLogin: false },
  'link.pending': []
}
let reads = 0
ipcMain.on('peernotes:prefs-sync', (e) => {
  e.returnValue = prefs
})
ipcMain.handle('peernotes:invoke', (_, { method, params }) => {
  let result = results[method] ?? {}
  if (method === 'app.setPref') prefs[params.key] = params.value
  if (method === 'themes.list') {
    reads++
    result = [...library.values()]
  }
  if (method === 'themes.save') {
    const themeId = params.themeId || 'e'.repeat(32)
    library.set(themeId, { ...params, themeId })
    result = { themeId }
  }
  if (method === 'themes.remove') library.delete(params.themeId)
  return { ok: true, result }
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function exercise() {
  const win = new BrowserWindow({
    show: false,
    width: 1340,
    height: 920,
    webPreferences: {
      offscreen: true,
      preload: path.resolve(__dirname, '../main/preload.js'),
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: true
    }
  })
  const wc = win.webContents
  const errors = []
  wc.on('console-message', (d) => {
    if (d.level === 'error') errors.push(d.message)
  })
  let frame
  wc.on('paint', (_event, _dirty, image) => {
    frame = image
  })
  const js = (expression) => wc.executeJavaScript(expression)
  const wait = async (expr) => {
    for (let i = 0; i < 250; i++) {
      if (await js(expr)) return
      await sleep(40)
    }
    throw Error(expr + ' timed out. ' + (await js('document.body.innerText')) + errors.join())
  }
  const open = async () => {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await wait("document.body.innerText.includes('Trip to Lisbon')")
  }
  const shot = async (name) => {
    await sleep(500)
    fs.writeFileSync(path.join(output, name + '.png'), frame.toPNG())
  }
  const click = async (name) => {
    const el =
      '[...document.querySelectorAll("button")].find(b=>(b.querySelector(".studio-card-title")??b).innerText.trim()===' +
      JSON.stringify(name) +
      ')'
    await wait('!!(' + el + ')')
    await js(el + '.click()')
    await sleep(40)
  }
  const show = async () => {
    await js('document.querySelector(\'[aria-label="Settings"]\').click()')
    await click('Appearance')
    await wait('!!document.querySelector(".studio-sample")')
  }
  await open()
  assert.equal(reads, 0)
  await show()
  await shot('gallery')
  await click('Show code & table')
  await wait('!!document.querySelector(".studio-sample table")')
  await shot('detailed')
  await click('Show note')
  await click('Dark')
  await click('Harbour')
  assert.equal(await js('document.querySelector(".studio-sample").style.backgroundColor'), 'rgb(22, 37, 38)')
  await click('Create theme')
  await shot('builder')
  await click('Writing')
  await click('Themes')
  await wait('!!document.querySelector(".studio-controls")')
  assert.equal(await js('document.querySelector(".studio-controls input").value'), 'Harbour copy')
  assert.equal(reads, 1, 'switching tabs reuses the loaded library')
  assert.deepEqual(prefs, {})
  assert.equal(library.size, 0)
  await click('Save & apply')
  await wait('document.body.innerText.includes("Theme applied.")')
  assert.equal(library.size, 1)
  assert.ok(prefs['appearance.theme'].startsWith('custom:'))
  const paper = () => js('getComputedStyle(document.documentElement).getPropertyValue("--paper").trim()')
  assert.equal(await paper(), '#162526')
  await shot('saved')
  await open()
  assert.equal(reads, 1, 'no theme library reads on reload')
  assert.equal(await paper(), '#162526')
  await show()
  await click('Delete')
  assert.equal(library.size, 0)
  assert.notEqual(await paper(), '#162526')
  await click('Undo')
  assert.equal(library.size, 1)
  assert.equal(await paper(), '#162526')
  await click('Light')
  await click('Clay')
  await click('Cancel')
  assert.equal(await paper(), '#162526')
  await click('Light')
  await click('PeerNotes')
  await click('Apply theme')
  assert.equal((await paper()).toUpperCase(), '#FCFCFD')
  await click('Motion')
  await js('document.querySelector(".studio [role=switch]").click()')
  await wait('document.documentElement.dataset.reduceMotion==="on"')
  await click('Themes')
  win.setSize(750, 760)
  await shot('narrow')
  assert.equal(
    await js(
      'document.querySelector(".studio footer").getBoundingClientRect().bottom<=document.querySelector(".settings-dialog").getBoundingClientRect().bottom'
    ),
    true,
    'Apply and Cancel stay inside the dialog'
  )
  assert.equal(
    await js(
      'document.querySelector(".settings-dialog-body").scrollWidth<=document.querySelector(".settings-dialog-body").clientWidth'
    ),
    true
  )
  assert.deepEqual(errors, [])
  console.log('PASS appearance renderer, preview, apply, restart, remove, undo, cancel, motion and narrow window')
}
app
  .whenReady()
  .then(exercise)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error)
      app.exit(1)
    }
  )
