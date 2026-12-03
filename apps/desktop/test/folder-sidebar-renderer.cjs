// Run with Electron after build:renderer. Controlled IPC never touches user data.
const { app, BrowserWindow, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'peernotes-folders-'))
app.setPath('userData', path.join(output, 'profile'))
app.disableHardwareAcceleration()
const personal = {
  spaceId: 'a'.repeat(64),
  name: 'Personal',
  kind: 'personal',
  person: 'owner',
  writable: true,
  role: 'admin'
}
const team = { ...personal, spaceId: 'b'.repeat(64), name: 'Team', kind: 'shared', person: 'other', role: 'editor' }
const viewer = { ...team, spaceId: 'c'.repeat(64), name: 'View only', writable: false, role: 'viewer' }
const folder = (folderId, parentId, name, order = 'a0') => ({ folderId, parentId, name, order, deleted: false })
let folders = [
  folder('a', null, 'Projects'),
  folder('b', 'a', 'Planning'),
  folder('c', 'b', 'Research'),
  folder('d', null, 'Journal', 'b0')
]
let notes = [
  {
    noteId: 'note',
    folderId: 'c',
    name: 'Research note',
    excerpt: '',
    order: 'a0',
    deleted: false,
    updatedAt: 1,
    seq: 0
  }
]
let fail = false
let refuse = false
let hold = false
let restore = []
const pending = []
const calls = []
const errors = []
ipcMain.on('peernotes:prefs-sync', (event) => {
  event.returnValue = {}
})
ipcMain.handle('peernotes:invoke', async (_event, { method, params }) => {
  calls.push({ method, params })
  if (method === 'folders.list') {
    const result = structuredClone(folders)
    if (hold) return new Promise((resolve) => pending.push(() => resolve({ ok: true, result })))
    if (fail) return { ok: false, error: { code: 'INTERNAL', message: 'Unavailable' } }
    return { ok: true, result }
  }
  if (method === 'folders.create' || method === 'folders.update') {
    if (refuse) return { ok: false, error: { code: 'NAME_TAKEN', message: 'Duplicate' } }
    if (method === 'folders.create') {
      const folderId = 'new-' + calls.length
      folders.push(folder(folderId, params.parentId, params.name, 'z'))
      return { ok: true, result: { folderId } }
    }
    folders = folders.map((f) => (f.folderId === params.folderId ? { ...f, ...params } : f))
  }
  if (method === 'folders.delete') {
    restore = folders
    const under = (id) =>
      id === params.folderId ||
      (folders.find((f) => f.folderId === id)?.parentId && under(folders.find((f) => f.folderId === id).parentId))
    folders = folders.filter((f) => !under(f.folderId))
    notes = []
  }
  if (method === 'folders.restore') folders = restore
  const results = {
    'spaces.list': [personal, team, viewer],
    'members.list': {
      persons: [
        { personId: 'me', isMe: true, role: params.spaceId === viewer.spaceId ? 'viewer' : 'editor', status: 'active' },
        { personId: 'two', role: 'admin', status: 'active' },
        { personId: 'three', role: 'editor', status: 'active' }
      ],
      devices: []
    },
    'notes.list': notes.filter((n) => !params.folderId || n.folderId === params.folderId),
    'notes.get': { ...notes[0], body: '', ydoc: '' },
    'account.status': {
      personId: 'owner',
      displayName: 'Test owner',
      phraseSaved: true,
      account: { state: 'ready' },
      devices: []
    },
    'app.getSettings': { startAtLogin: false },
    'link.pending': [],
    'invites.list': [],
    'devices.versions': []
  }
  return { ok: true, result: results[method] ?? {} }
})
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 880,
    webPreferences: { preload: path.resolve(__dirname, '../main/preload.js'), contextIsolation: true, sandbox: true }
  })
  const js = (source) => win.webContents.executeJavaScript(source)
  const wait = async (expression) => {
    for (let i = 0; i < 200; i++) {
      if (await js(expression)) return
      await sleep(50)
    }
    throw new Error('Timed out: ' + expression)
  }
  const row = (name) => `[role=treeitem][aria-label="${name}"]`
  const click = (selector) => js(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const key = (name, keyName) =>
    js(
      `document.querySelector(${JSON.stringify(row(name))}).dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(keyName)}, bubbles: true, cancelable: true }))`
    )
  const change = (name) =>
    js(
      `(() => { const el = document.querySelector('.modal input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(name)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`
    )
  const event = (spaceId = personal.spaceId) =>
    win.webContents.send('peernotes:event', { name: 'space.changed', data: { spaceId } })
  // Newer Electron passes one event object ({ level, message }); older versions pass (event, details).
  win.webContents.on('console-message', (event, details) => {
    const msg = details && typeof details === 'object' ? details : event
    if (msg.level === 'error') errors.push(msg.message)
  })
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await wait(`!!document.querySelector(${JSON.stringify(row('Research'))})`)
    // Clicking the space that is already selected keeps its folders.
    await js(
      "[...document.querySelectorAll('.sidebar-space-row')].find((b) => b.classList.contains('selected')).click()"
    )
    await sleep(300)
    assert.ok(
      await js(`!!document.querySelector(${JSON.stringify(row('Projects'))})`),
      're-clicking the selected space keeps its folders'
    )
    // Clicking the folder that is already selected keeps its notes.
    await click(row('Research'))
    await wait("[...document.querySelectorAll('.note-item')].some((n) => n.textContent.includes('Research note'))")
    await click(row('Research'))
    await sleep(300)
    assert.ok(
      await js("[...document.querySelectorAll('.note-item')].some((n) => n.textContent.includes('Research note'))"),
      're-clicking the selected folder keeps its notes'
    )
    // Note rows and sidebar footer rows span the full row, not just their text.
    const fullWidth = (item, list) =>
      js(
        `(() => { const el = document.querySelector(${JSON.stringify(item)}); const box = el.closest(${JSON.stringify(list)}); return Math.abs(el.getBoundingClientRect().width - (box.clientWidth - 16)) <= 1 })()`
      )
    assert.ok(await fullWidth('.note-item', '.notes-list'), 'note rows are full width')
    assert.ok(await fullWidth('.sidebar-footer-item', '.sidebar-footer'), 'sidebar footer rows are full width')
    assert.equal(await js('document.querySelectorAll(\'[role=treeitem][tabindex="0"]\').length'), 1)
    for (const [name, keyName, expected] of [
      ['Projects', 'ArrowRight', 'Planning'],
      ['Planning', 'ArrowDown', 'Research'],
      ['Research', 'Home', 'Projects'],
      ['Projects', 'End', 'Journal'],
      ['Journal', 'ArrowUp', 'Research'],
      ['Research', 'ArrowLeft', 'Planning']
    ]) {
      await key(name, keyName)
      assert.equal(await js('document.activeElement.getAttribute("aria-label")'), expected)
    }
    await key('Planning', 'ArrowLeft')
    await wait(`!document.querySelector(${JSON.stringify(row('Research'))})`)
    await key('Planning', 'ArrowRight')
    await click(row('Research'))
    await key('Research', 'F2')
    await wait("document.querySelector('.modal-title')?.textContent === 'Rename folder'")
    await change('a/b')
    await wait("!!document.querySelector('.modal .error-text')")
    assert.equal(await js("document.querySelector('.modal .button-primary').disabled"), true)
    refuse = true
    await change('Duplicate')
    await click('.modal .button-primary')
    await wait("document.querySelector('.modal .error-text')?.textContent.includes('already exists')")
    assert.equal(await js("document.querySelector('.modal input').value"), 'Duplicate')
    refuse = false
    await click('.modal .button-secondary')
    await click('.sidebar-folders-section button[aria-label="New folder"]')
    await change('At root')
    await click('.modal .button-primary')
    await wait("!document.querySelector('.modal')")
    assert.equal(calls.filter((c) => c.method === 'folders.create').at(-1).params.parentId, null)
    const drag = async (source, target) => {
      await js(
        `(() => { window.__drop = new DataTransfer(); document.querySelector(${JSON.stringify(row(source))}).dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.__drop })); })()`
      )
      await sleep(30)
      for (const type of ['dragover', 'drop'])
        await js(
          `document.querySelector(${JSON.stringify(row(target))}).dispatchEvent(new DragEvent('${type}', { bubbles: true, cancelable: true, dataTransfer: window.__drop }))`
        )
      await sleep(60)
    }
    const before = calls.filter((c) => c.method === 'folders.update').length
    await drag('Projects', 'Research')
    assert.equal(calls.filter((c) => c.method === 'folders.update').length, before)
    await drag('Research', 'Projects')
    assert.equal(calls.filter((c) => c.method === 'folders.update').at(-1).params.parentId, 'a')
    hold = true
    event()
    await sleep(80)
    assert.ok(pending.length)
    folders.push(folder('fresh', null, 'Fresh response', 'y'))
    hold = false
    event()
    await wait(`!!document.querySelector(${JSON.stringify(row('Fresh response'))})`)
    pending.splice(0).forEach((release) => release())
    await sleep(80)
    assert.ok(await js(`!!document.querySelector(${JSON.stringify(row('Fresh response'))})`))
    fail = true
    event()
    await wait('document.body.innerText.includes("Couldn\'t load folders")')
    assert.ok(await js(`!!document.querySelector(${JSON.stringify(row('Fresh response'))})`))
    fail = false
    await js(
      "[...document.querySelectorAll('.sidebar-folders-section button')].find((b) => b.textContent === 'Retry').click()"
    )
    await wait('!document.body.innerText.includes("Couldn\'t load folders")')
    await js("[...document.querySelectorAll('.sidebar-space-row')].find((b) => b.textContent.includes('Team')).click()")
    await wait("document.querySelector('.sidebar-space-row.selected')?.textContent.includes('Shared \u00b7 3 people')")
    assert.equal(calls.filter((c) => c.method === 'members.list' && c.params.spaceId === viewer.spaceId).length, 0)
    fs.writeFileSync(path.join(output, 'shared-sidebar.png'), (await win.webContents.capturePage()).toPNG())
    // One button opens Share & members; there is no second button for the same dialog.
    assert.equal(
      await js(
        'document.querySelectorAll(\'.sidebar-space-actions button[aria-label="Members"], .sidebar-space-actions button[aria-label="Share"]\').length'
      ),
      0
    )
    await click('.sidebar-space-actions button[aria-label="Share & members"]')
    await wait("document.body.innerText.includes('Share & members')")
    await js("document.querySelector('.modal-close')?.click()")
    await js(
      "[...document.querySelectorAll('.sidebar-space-row')].find((b) => b.textContent.includes('View only')).click()"
    )
    await wait("document.querySelector('.sidebar-space-row.selected')?.textContent.includes('Viewer')")
    assert.equal(
      await js('document.querySelector(\'.sidebar-folders-section button[aria-label="New folder"]\').disabled'),
      true
    )
    assert.equal(
      await js(
        'document.querySelector(\'.sidebar-folders-section button[aria-label="New folder"]\').parentElement.title'
      ),
      'You can view this space but not change it'
    )
    const edits = calls.filter((c) => ['folders.update', 'folders.delete'].includes(c.method)).length
    await key('Projects', 'F2')
    await key('Projects', 'Delete')
    assert.equal(calls.filter((c) => ['folders.update', 'folders.delete'].includes(c.method)).length, edits)
    assert.deepEqual(errors, [])
    console.log(
      'PASS folder-sidebar-renderer: keyboard, names/refusal, root create, drag, stale loads, Retry, sharing and viewer gating'
    )
    console.log('Screenshot: ' + path.join(output, 'shared-sidebar.png'))
    app.exit(0)
  } catch (error) {
    fs.writeFileSync(path.join(output, 'failure.png'), (await win.webContents.capturePage()).toPNG())
    console.error(error)
    console.error('Artifacts: ' + output)
    console.error(errors)
    app.exit(1)
  }
})
