// Run with Electron after build:renderer. Controlled IPC never touches user data.
const { app, BrowserWindow, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const Y = require('yjs')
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
// Saved note bodies, so a reopened or reloaded note shows what the app really sent.
const docs = new Map()
const docFor = (noteId) => docs.get(noteId) ?? docs.set(noteId, new Y.Doc()).get(noteId)
const b64 = (bytes) => Buffer.from(bytes).toString('base64')
let holdSave = null
const rejectedNames = new Set()
const delayed = []
const failure = (code = 'INTERNAL') => ({ ok: false, error: { code, message: 'Unavailable' } })
function defer(method, matches) {
  const call = { method, matches, started: false }
  call.result = new Promise((resolve) => (call.release = resolve))
  delayed.push(call)
  return call
}
function deferredReply(method, params) {
  const call = delayed.find((call) => !call.started && call.method === method && call.matches(params))
  if (!call) return null
  call.started = true
  return call.result
}
let historyText = 'Restored Plan text'
const version = { versionId: 'version', kind: 'named', label: 'Earlier version', createdAt: 1, size: 12 }
const hash = 'a'.repeat(64)
const imageData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDVQAAAAASUVORK5CYII='
function setSavedText(noteId, text) {
  const body = docFor(noteId).getText('md')
  body.delete(0, body.length)
  body.insert(0, text)
}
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
  if (method === 'notes.update') {
    if (holdSave) await holdSave
    Y.applyUpdate(docFor(params.noteId), Buffer.from(params.update, 'base64'))
  }
  if (method === 'notes.diff') {
    const update = Y.encodeStateAsUpdate(docFor(params.noteId), Buffer.from(params.stateVector, 'base64'))
    return { ok: true, result: { update: b64(update) } }
  }
  if (method === 'notes.get') {
    const note = notes.find((n) => n.noteId === params.noteId)
    const result = note && {
      ...note,
      body: docFor(params.noteId).getText('md').toString(),
      ydoc: b64(Y.encodeStateAsUpdate(docFor(params.noteId)))
    }
    const reply = await deferredReply(method, params)
    return reply ?? (result ? { ok: true, result } : failure('NOT_FOUND'))
  }
  if (method === 'notes.rename') {
    const reply = await deferredReply(method, params)
    if (reply || rejectedNames.has(params.name)) return reply ?? failure()
    const note = notes.find((n) => n.noteId === params.noteId)
    note.name = params.name
    _event.sender.send('peernotes:event', { name: 'space.changed', data: { spaceId: params.spaceId } })
  }
  if (method === 'notes.restoreVersion') setSavedText(params.noteId, historyText)
  if (method === 'notes.updateText') {
    if (params.expectedText !== undefined && params.expectedText !== docFor(params.noteId).getText('md').toString())
      return failure('CONFLICT')
    setSavedText(params.noteId, params.text)
  }
  if (method === 'notes.move') notes.find((n) => n.noteId === params.noteId).folderId = params.folderId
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
    'privacy.list': { notes: [], folders: [], blockedFolders: [] },
    'notes.history': [version],
    'notes.historySummary': { recent: [version], oldestCreatedAt: version.createdAt },
    'notes.version': { ...version, text: historyText, noteId: params.noteId },
    'notes.backlinks': [],
    'attachments.list': [{ hash, name: 'pixel.png', mime: 'image/png', size: 68, w: 1, h: 1 }],
    'attachments.metadata': [{ hash, name: 'pixel.png', mime: 'image/png', size: 68 }],
    'attachment.put': { hash, w: 1, h: 1 },
    'attachment.get': { data: imageData, mime: 'image/png', name: 'pixel.png' },
    'sync.status': [],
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
    webPreferences: {
      preload: path.resolve(__dirname, '../main/preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  })
  const js = async (source) => {
    const failed = new Error('Page script failed: ' + source)
    return win.webContents.executeJavaScript(source).catch(() => Promise.reject(failed))
  }
  const until = async (predicate, label) => {
    for (let i = 0; i < 200; i++) {
      if (await predicate()) return
      await sleep(50)
    }
    throw new Error('Timed out: ' + label)
  }
  const wait = (expression) => until(() => js(expression), expression)
  const rendererTurn = async () => {
    await new Promise((resolve) => setImmediate(resolve))
    await js('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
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
    // Note rows span the full row, not just their text.
    const fullWidth = (item, list) =>
      js(
        `(() => { const el = document.querySelector(${JSON.stringify(item)}); const box = el.closest(${JSON.stringify(list)}); return Math.abs(el.getBoundingClientRect().width - (box.clientWidth - 16)) <= 1 })()`
      )
    assert.ok(await fullWidth('.note-item', '.notes-list'), 'note rows are full width')
    assert.ok(
      await js(
        "(() => { const box = document.querySelector('.sidebar-footer').getBoundingClientRect(); const buttons = [...document.querySelectorAll('.sidebar-footer button')].map((b) => b.getBoundingClientRect()); const middle = (r) => r.top + r.height / 2; return buttons.length === 3 && buttons.every((r) => r.left >= box.left && r.right <= box.right && Math.abs(middle(r) - middle(buttons[0])) <= 1) })()"
      ),
      'account, Devices and Settings share one footer row inside the sidebar'
    )
    // The note's path shows only while the sidebar is closed.
    const shot = async (name) =>
      fs.writeFileSync(path.join(output, name), (await win.webContents.capturePage()).toPNG())
    const notePath = () => js("document.querySelector('.note-path')?.textContent ?? null")
    const openNote = async (folderName, noteName) => {
      await click(row(folderName))
      const note = `[...document.querySelectorAll('.note-item')].find((n) => n.textContent.includes(${JSON.stringify(noteName)}))`
      await wait('!!' + note)
      await js(note + '.click()')
      await wait(`document.querySelector('.editor-title-input')?.value === ${JSON.stringify(noteName)}`)
    }
    const closeSidebar = async () => {
      await click('button[aria-label="Collapse sidebar"]')
      await wait("!document.querySelector('.sidebar') && !!document.querySelector('.note-path')")
      await sleep(300)
    }
    await openNote('Research', 'Research note')
    await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'O', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true
    }))`)
    await wait("!!document.querySelector('.split-picker')")
    assert.equal(await js("document.querySelector('.split-picker h2').textContent"), 'Choose a note')
    await js("[...document.querySelectorAll('.split-picker button')].find((e) => e.textContent === 'Cancel').click()")
    assert.equal(await notePath(), null, 'no path while the sidebar shows the location')
    await closeSidebar()
    assert.equal(await notePath(), 'Personal\u203aProjects\u203aPlanning\u203aResearch')
    await shot('path-deep.png')
    await js("[...document.querySelectorAll('.note-path-folder')].at(-1).click()")
    await wait("!!document.querySelector('.sidebar')")
    assert.equal(await notePath(), null)
    assert.equal(
      await js("document.querySelector('.editor-title-input')?.value"),
      'Research note',
      'the note stays open'
    )
    notes.push({ ...notes[0], noteId: 'plan', folderId: 'b', name: 'Plan note' })
    event()
    await openNote('Planning', 'Plan note')
    await closeSidebar()
    assert.equal(await notePath(), 'Personal\u203aProjects\u203aPlanning')
    await shot('path-short.png')
    // A drag can join the open note and another note into one strip item.
    await click('button[aria-label="Show sidebar"]')
    await openNote('Research', 'Research note')
    await click(row('Planning'))
    const itemByTitle = (selector, name) =>
      `[...document.querySelectorAll(${JSON.stringify(selector)})].find((n) => n.title === ${JSON.stringify(name)})`
    const currentPlan = () => notes.find((n) => n.noteId === 'plan')
    const planRow = () => itemByTitle('.note-item', currentPlan().name)
    await wait('!!' + planRow())
    const menu = async (target, label) => {
      await wait('!!' + target)
      await js(
        target +
          ".dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 300 }))"
      )
      const item = `[...document.querySelectorAll('[role=menuitem]')].find((n) => n.textContent.includes(${JSON.stringify(label)}))`
      await wait('!!' + item)
      await js(item + '.click()')
      await wait("!document.querySelector('[role=menu]')")
    }
    const titles = () => js("[...document.querySelectorAll('.editor-title-input')].map((e) => e.value).join(' | ')")
    const texts = () => js("[...document.querySelectorAll('.editor-column .cm-content')].map((e) => e.textContent)")
    const savedTo = (method) => [...new Set(calls.filter((c) => c.method === method).map((c) => c.params.noteId))]
    const press = (key, mods = {}) =>
      js(
        `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key, ctrlKey: true, bubbles: true, cancelable: true, ...mods })}))`
      )
    const saves = async (method, count) => {
      for (let i = 0; i < 60 && savedTo(method).length < count; i++) await sleep(50)
      return savedTo(method)
    }
    const left = '.panel-main '
    const right = '.panel-side '
    const zone = '.split-drop-zone.drop-right'
    const element = (selector) => `document.querySelector(${JSON.stringify(selector)})`
    const exists = (selector) => '!!' + element(selector)
    const noZone = () => wait('!' + element(zone))
    const startDrag = async (target) => {
      await wait('!!' + target)
      await js(`
      window.splitDrag = new DataTransfer();
      ${target}.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.splitDrag }))
    `)
    }
    const dragTo = (target, type = 'drop') =>
      js(`
      ${target}.dispatchEvent(new DragEvent(${JSON.stringify(type)}, { bubbles: true, cancelable: true, dataTransfer: window.splitDrag }))
    `)
    const waitRight = (name) => wait(`${element(right + '.editor-title-input')}?.value === ${JSON.stringify(name)}`)
    const focus = (selector) => js(`${element(selector)}.focus()`)
    const focusedRight = () => js("document.activeElement.closest('.panel-side') !== null")
    const button = (label, scope = 'button') =>
      `[...document.querySelectorAll(${JSON.stringify(scope)})].find((e) => e.textContent.trim() === ${JSON.stringify(label)})`
    const clickButton = async (label, scope) => {
      const target = button(label, scope)
      await wait('!!' + target)
      await js(target + '.click()')
    }
    const inputTitle = (pane, name) =>
      js(`(() => {
      const input = ${element(pane + '.editor-title-input')};
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(name)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    const rpcCount = (method, matches = () => true) =>
      calls.filter((c) => c.method === method && matches(c.params)).length
    const waitDeferred = (call) => until(() => call.started, call.method + ' started')
    assert.equal(await titles(), 'Research note', 'picking a folder keeps the open note')
    await startDrag(planRow())
    await wait(exists(zone))
    assert.equal(await js(`${element(zone)}.textContent`), 'Open on the right')
    assert.equal(await js(`${element('.split-drop-zone.drop-left')}.textContent`), 'Open on the left')
    assert.ok(
      await js(`(() => {
      const zone = ${element(zone)}.getBoundingClientRect();
      const editor = ${element('.panel-editor')}.getBoundingClientRect();
      return zone.left > editor.left + editor.width / 2 && zone.right <= editor.right
    })()`)
    )
    await dragTo(element(zone), 'dragover')
    await dragTo(element(zone))
    await noZone()
    await waitRight('Plan note')
    await until(focusedRight, 'an explicit drop focuses the right editor')
    assert.ok(await js(exists('[role=separator][aria-label="Resize note panes"]')))
    assert.equal(await titles(), 'Research note | Plan note')
    assert.equal(await js("document.querySelectorAll('.tab-strip-item.joined .tab-select').length"), 2)
    assert.equal(await js("document.querySelectorAll('.tab-strip-item.joined .tab-close').length"), 2)
    assert.ok(await js(exists('.panel-side.pane-active')))
    win.webContents.focus()
    await js(`document.querySelector('${right}.cm-content').focus()`)
    await js("document.execCommand('insertText', false, 'right text')")
    await until(() => docFor('plan').getText('md').toString() === 'right text', 'right body saved')
    assert.deepEqual(savedTo('notes.update'), ['plan'], 'typing on the right saves the right note only')
    await js(`document.querySelector('${left}.cm-content').focus()`)
    await js("document.execCommand('insertText', false, 'left text')")
    await until(() => docFor('note').getText('md').toString() === 'left text', 'left body saved')
    assert.deepEqual(savedTo('notes.update'), ['plan', 'note'])
    assert.deepEqual(await texts(), ['left text', 'right text'])
    await rendererTurn()
    await shot('split.png')
    const remote = new Y.Doc()
    remote.getText('md').insert(0, 'REMOTE')
    win.webContents.send('peernotes:event', {
      name: 'note.remoteUpdate',
      data: {
        spaceId: personal.spaceId,
        noteId: 'plan',
        update: b64(Y.encodeStateAsUpdate(remote))
      }
    })
    await wait(`document.querySelector('${right}.cm-content').textContent.includes('REMOTE')`)
    assert.equal((await texts())[0], 'left text', 'a live edit reaches only its own pane')
    // A full reload while an edit is still being saved keeps that edit.
    Y.applyUpdate(docFor('plan'), Y.encodeStateAsUpdate(remote))
    let releaseSave
    holdSave = new Promise((resolve) => (releaseSave = resolve))
    await js(`document.querySelector('${right}.cm-content').focus()`)
    const updatesBeforeReload = rpcCount('notes.update')
    await js("document.execCommand('insertText', false, 'UNSAVED')")
    await until(() => rpcCount('notes.update') > updatesBeforeReload, 'right body held before reload')
    docFor('plan').getText('md').insert(0, 'RELOADED')
    win.webContents.send('peernotes:event', {
      name: 'note.reload',
      data: { spaceId: personal.spaceId, noteIds: ['plan'] }
    })
    await wait(`document.querySelector('${right}.cm-content').textContent.includes('RELOADED')`)
    for (const part of ['right text', 'REMOTE', 'UNSAVED']) assert.ok((await texts())[1].includes(part), part)
    assert.equal((await texts())[0], 'left text')
    releaseSave()
    holdSave = null
    await until(() => docFor('plan').getText('md').toString().includes('UNSAVED'), 'held update committed')
    assert.equal(docFor('plan').getText('md').toString(), (await texts())[1], 'the screen matches what was saved')
    // Commands act on the pane in use.
    await js(`document.querySelector('${right}.cm-content').focus()`)
    await rendererTurn()
    await press('p')
    assert.deepEqual(await saves('notes.pin', 1), ['plan'])
    await press('f')
    await wait(exists(right + '.note-find'))
    assert.deepEqual(
      await js(`['${left}', '${right}'].map((p) => document.querySelectorAll(p + '.note-find').length)`),
      [0, 1],
      'Find opens in the pane in use only'
    )
    await js(`document.querySelector('${left}.cm-content').focus()`)
    await rendererTurn()
    await press('p')
    assert.deepEqual(await saves('notes.pin', 2), ['plan', 'note'])
    // A title edit still waiting to save is not lost when the pane closes.
    await js(
      `(() => { const el = document.querySelector('${right}.editor-title-input'); el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'Plan B'); el.dispatchEvent(new Event('input', { bubbles: true })) })()`
    )
    await press('w')
    await wait(`!document.querySelector('.panel-side')`)
    assert.deepEqual(
      calls.filter((c) => c.method === 'notes.rename').map((c) => c.params.name),
      ['Plan B']
    )
    assert.deepEqual(savedTo('notes.rename'), ['plan'])
    assert.equal(await titles(), 'Research note')
    assert.equal((await texts())[0], 'left text', 'closing the split keeps the left editor mounted')
    // The note on the right is never opened twice: picking it goes to it.
    const tab = (name) =>
      `[...document.querySelectorAll('.tab-select')].find((e) => e.title === ${JSON.stringify(name)})`
    const clickTab = async (name) => {
      await wait('!!' + tab(name))
      await js(tab(name) + '.click()')
    }
    const waitLeft = (name) => wait(`${element(left + '.editor-title-input')}?.value === ${JSON.stringify(name)}`)
    // The folder list follows the note that is left.
    await click(row('Planning'))
    await wait('!!' + planRow())
    await menu(planRow(), 'Open in new tab')
    await waitLeft('Plan B')
    const extra = { ...currentPlan(), noteId: 'extra', name: 'Extra note' }
    notes.push(extra)
    setSavedText(extra.noteId, 'Extra text')
    event()
    const extraRow = itemByTitle('.note-item', extra.name)
    await wait('!!' + extraRow)
    await menu(extraRow, 'Open in new tab')
    await waitLeft(extra.name)
    await clickTab('Research note')
    await waitLeft('Research note')
    await click(row('Planning'))
    await wait('!!' + planRow())
    await menu(planRow(), 'Open to the side')
    await wait(`!!document.querySelector('${right}.cm-content')`)
    assert.equal((await texts())[1], docFor('plan').getText('md').toString(), 'a reopened note shows its saved text')
    await js(`document.querySelector('${left}.cm-content').focus()`)
    await js(planRow() + '.click()')
    await wait(`document.querySelector('.panel-side').contains(document.activeElement)`)
    assert.equal(await titles(), 'Research note | Plan B')
    // Hide and remount while the backend is still holding a body update.
    const sentSave = rpcCount('notes.update', (p) => p.noteId === 'plan')
    holdSave = new Promise((resolve) => (releaseSave = resolve))
    await focus(right + '.cm-content')
    await js("document.execCommand('insertText', false, 'DURING RESIZE')")
    await until(() => rpcCount('notes.update', (p) => p.noteId === 'plan') > sentSave, 'right update in flight')
    win.setSize(620, 880)
    await wait('!' + element('.panel-main'))
    assert.equal(await titles(), 'Plan B', 'narrow shows the focused right half')
    win.setSize(1280, 880)
    await waitLeft('Research note')
    await focus(left + '.cm-content')
    win.setSize(620, 880)
    await wait('!' + element('.panel-side'))
    await startDrag(tab('Plan B'))
    await rendererTurn()
    assert.equal(await js(exists(zone)), false, 'no drop zone in a narrow window')
    await dragTo(tab('Plan B'), 'dragend')
    await focus(left + '.cm-content')
    const remountRead = defer('notes.get', (p) => p.noteId === 'plan')
    win.setSize(1280, 880)
    await waitDeferred(remountRead)
    releaseSave()
    holdSave = null
    await until(() => docFor('plan').getText('md').toString().includes('DURING RESIZE'), 'body save released')
    await rendererTurn()
    remountRead.release()
    await waitRight('Plan B')
    assert.ok((await texts())[1].includes('DURING RESIZE'), 'the remount includes the edit absent from the held read')
    assert.equal(await focusedRight(), false, 'resizing back leaves focus outside the right editor')

    // Switching to a normal tab waits for saves and leaves the joined tab intact.
    const leftSaves = rpcCount('notes.update', (p) => p.noteId === 'note')
    holdSave = new Promise((resolve) => (releaseSave = resolve))
    await focus(left + '.cm-content')
    await js("document.execCommand('insertText', false, 'ACTIVATION')")
    await until(() => rpcCount('notes.update', (p) => p.noteId === 'note') > leftSaves, 'left update in flight')
    await clickTab(extra.name)
    await rendererTurn()
    assert.equal(await titles(), 'Research note | Plan B')
    releaseSave()
    holdSave = null
    await waitLeft(extra.name)
    assert.equal(await js(exists('.panel-side')), false)
    await clickTab('Research note')
    await waitLeft('Research note')
    await waitRight('Plan B')
    assert.ok((await texts())[0].includes('ACTIVATION'))

    const divider = '[aria-label="Resize note panes"]'
    const ratio = () => js(`Number(document.querySelector('${divider}').getAttribute('aria-valuenow'))`)
    await focus(divider)
    await press('ArrowRight', { ctrlKey: false })
    await until(async () => (await ratio()) > 50, 'keyboard resizes the divider')
    const resized = await ratio()
    await clickTab(extra.name)
    await waitLeft(extra.name)
    await clickTab('Research note')
    await waitRight('Plan B')
    assert.equal(await ratio(), resized)
    await js(`${element(divider)}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
    await until(async () => (await ratio()) === 50, 'double click resets the divider')
    await focus('button[aria-label="Split options"]')
    await press('Enter', { ctrlKey: false })
    await clickButton('Swap sides', '[role=menuitem]')
    await waitLeft('Plan B')
    await waitRight('Research note')
    await menu(tab('Plan B'), 'Swap sides')
    await waitLeft('Research note')
    await waitRight('Plan B')
    await clickTab('Research note')

    // A transient read failure stays in the right pane and can be retried there.
    win.setSize(620, 880)
    await wait('!' + element('.panel-side'))
    const blockedLoad = defer('notes.get', (p) => p.noteId === 'plan')
    win.setSize(1280, 880)
    await waitDeferred(blockedLoad)
    blockedLoad.release(failure())
    await wait(exists('.panel-side [role=alert]'))
    assert.equal(await js(exists('.modal')), false)
    await clickButton('Retry', '.panel-side button')
    await waitRight('Plan B')
    assert.equal(await focusedRight(), false)

    await click(row('Planning'))
    await wait('!!' + extraRow)
    const openExtra = async () => {
      await click(row('Planning'))
      await wait('!!' + extraRow)
      await menu(extraRow, 'Open to the side')
      await waitRight(extra.name)
    }
    const openPlan = async (name = currentPlan().name) => {
      await click(row('Planning'))
      await wait('!!' + planRow())
      await menu(planRow(), 'Open to the side')
      await waitRight(name)
    }

    // The zone covers the open split and clears on Escape, dragend and tab reorder.
    await startDrag(extraRow)
    await wait(exists('.panel-side ' + zone))
    await press('Escape', { ctrlKey: false })
    await noZone()
    await startDrag(extraRow)
    await wait(exists(zone))
    await dragTo(extraRow, 'dragend')
    await noZone()
    await startDrag(element(row('Planning')))
    await rendererTurn()
    assert.equal(await js(exists(zone)), false, 'folder drags have no split target')
    await dragTo(element(row('Planning')), 'dragend')
    const tabOrder = () =>
      js("[...document.querySelectorAll('.tab-strip-item')].map((e) => e.querySelector('.tab-title').textContent)")
    const beforeOrder = await tabOrder()
    await startDrag(tab('Research note'))
    await wait(exists('.panel-side ' + zone))
    await dragTo(tab(extra.name), 'dragover')
    await dragTo(tab(extra.name))
    await noZone()
    assert.deepEqual(await tabOrder(), beforeOrder.toReversed(), 'reordering moves the joined tab as one item')
    await openExtra()
    await startDrag(tab('Plan B'))
    await wait(exists('.panel-side ' + zone))
    await dragTo(element(zone), 'dragover')
    await dragTo(element(zone))
    await noZone()
    await waitRight('Plan B')

    // Older reads cannot roll back newer metadata or a saved title.
    const oldRead = defer('notes.get', (p) => p.noteId === 'plan')
    event()
    await waitDeferred(oldRead)
    currentPlan().name = 'Plan refreshed'
    event()
    await waitRight('Plan refreshed')
    oldRead.release()
    await rendererTurn()
    assert.equal(await titles(), 'Research note | Plan refreshed')
    const beforeRename = defer('notes.get', (p) => p.noteId === 'plan')
    event()
    await waitDeferred(beforeRename)
    const firstRename = defer('notes.rename', (p) => p.name === 'Plan intermediate')
    await inputTitle(right, 'Plan intermediate')
    await waitDeferred(firstRename)
    await wait(exists('.status-note-receipt .status-dot.saving'))
    await inputTitle(right, 'Plan latest')
    await focus(left + '.cm-content')
    await rendererTurn()
    assert.equal(
      rpcCount('notes.rename', (p) => p.name === 'Plan latest'),
      0,
      'one in-flight rename per note'
    )
    firstRename.release()
    await until(() => currentPlan().name === 'Plan latest', 'latest title saved')
    beforeRename.release()
    await rendererTurn()
    await waitRight('Plan latest')
    assert.equal(currentPlan().name, 'Plan latest')

    // A failed draft is still visible after changing the split, and Retry sends it.
    rejectedNames.add('Plan draft')
    await inputTitle(right, 'Plan draft')
    await wait(exists('.status-retry'))
    await openExtra()
    await openPlan('Plan draft')
    rejectedNames.delete('Plan draft')
    await click('.status-retry')
    await until(() => currentPlan().name === 'Plan draft', 'status bar retries the draft')
    await wait('!' + element('.status-retry'))

    // A successful left rename supersedes a failed draft for that same note.
    rejectedNames.add('Stale split draft')
    await inputTitle(right, 'Stale split draft')
    await wait(exists('.status-retry'))
    await menu(tab('Plan draft'), 'Swap sides')
    await waitLeft('Stale split draft')
    await inputTitle(left, 'Plan renamed left')
    await focus(left + '.cm-content')
    await until(() => currentPlan().name === 'Plan renamed left', 'left title saved')
    rejectedNames.delete('Stale split draft')
    const staleCount = rpcCount('notes.rename', (p) => p.name === 'Stale split draft')
    await menu(tab('Plan renamed left'), 'Swap sides')
    await waitLeft('Research note')
    await waitRight('Plan renamed left')
    assert.equal(
      rpcCount('notes.rename', (p) => p.name === 'Stale split draft'),
      staleCount
    )

    // A left title that failed to save stays with its note when another note opens.
    const researchId = notes.find((n) => n.name === 'Research note').noteId
    const researchName = () => notes.find((n) => n.noteId === researchId).name
    const quitAnswer = async () => {
      const before = calls.filter((c) => c.method === 'app.flushed').length
      win.webContents.send('peernotes:event', { name: 'app.flush', data: {} })
      await until(() => calls.filter((c) => c.method === 'app.flushed').length > before, 'Quit gets an answer')
      return calls.filter((c) => c.method === 'app.flushed').at(-1).params.unsaved
    }
    await click(row('Planning'))
    await openExtra()
    await clickTab('Research note')
    await waitLeft('Research note')
    rejectedNames.add('Research draft')
    await inputTitle(left, 'Research draft')
    await wait(exists('.status-retry'))
    await clickTab('Plan renamed left')
    await waitLeft('Plan renamed left')
    await wait(exists('.status-retry'))
    assert.equal(await quitAnswer(), true, 'Quit knows about the title of a note that is no longer open')
    await clickTab('Research note')
    await waitLeft('Research draft')
    rejectedNames.delete('Research draft')
    await click('.status-retry')
    await until(() => researchName() === 'Research draft', 'Retry saves the kept title')
    assert.equal(await quitAnswer(), false)
    // The same when no note is open on the left; the cleared title box must never be saved.
    rejectedNames.add('Research note')
    await inputTitle(left, 'Research note')
    await wait(exists('.status-retry'))
    await press('w')
    await wait(exists('.status-retry'))
    rejectedNames.delete('Research note')
    assert.equal(await quitAnswer(), false)
    assert.equal(researchName(), 'Research note', 'the title is saved after its note closed')
    await wait('!' + element('.status-retry'))
    assert.equal(
      rpcCount('notes.rename', (p) => p.name === ''),
      0
    )

    await openNote('Research', 'Research note')
    await openPlan('Plan renamed left')
    rejectedNames.add('Stale dialog draft')
    await inputTitle(right, 'Stale dialog draft')
    await wait(exists('.status-retry'))
    await wait('!!' + planRow())
    await menu(planRow(), 'Rename')
    await change('Plan renamed in dialog')
    await click('.modal .button-primary')
    await waitRight('Plan renamed in dialog')
    rejectedNames.delete('Stale dialog draft')
    await openExtra()
    await openPlan()
    assert.equal(currentPlan().name, 'Plan renamed in dialog')

    const openHistory = async (pane = right, name = currentPlan().name) => {
      const actions = element(pane + 'button[aria-label="Note actions"]')
      await js(
        `${actions}.focus(); ${actions}.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}))`
      )
      await clickButton('History', '[role=menuitem]')
      await wait(`document.querySelector('.modal')?.textContent.includes(${JSON.stringify('History: ' + name)})`)
      await wait('!!' + button('Restore this version'))
    }
    const restoreVersion = async () => {
      await clickButton('Restore this version', '.modal button')
      await clickButton('Restore', '.modal button')
    }
    // Close over Plan, then replace its pane while the restored document is in flight.
    await openHistory()
    const restoredRead = defer('notes.get', (p) => p.noteId === 'plan')
    await restoreVersion()
    await waitDeferred(restoredRead)
    await startDrag(extraRow)
    await wait(exists('.panel-side ' + zone))
    await dragTo(element(zone), 'dragover')
    await dragTo(element(zone))
    await waitRight(extra.name)
    restoredRead.release()
    await wait('!' + element('.modal'))
    assert.deepEqual((await texts()).slice(1), ['Extra text'], 'Plan’s restored state never reaches Extra')

    // Hiding the split leaves the History dialog attached to its original note.
    await openPlan()
    historyText = 'Restored while hidden'
    await openHistory()
    await clickTab('Research note')
    win.setSize(620, 880)
    await wait('!' + element('.panel-side'))
    assert.ok(
      await js(
        `document.querySelector('.modal')?.textContent.includes(${JSON.stringify('History: ' + currentPlan().name)})`
      )
    )
    await restoreVersion()
    await wait('!' + element('.modal'))
    assert.deepEqual(
      calls.filter((c) => c.method === 'notes.restoreVersion').map((c) => c.params),
      [
        { spaceId: personal.spaceId, noteId: 'plan', versionId: version.versionId },
        { spaceId: personal.spaceId, noteId: 'plan', versionId: version.versionId }
      ]
    )
    win.setSize(1280, 880)
    await wait(`${element(right + '.cm-content')}?.textContent === 'Restored while hidden'`)

    // The active tab can change before its editor replaces the one still rendered.
    await openExtra()
    historyText = 'Restored Research text'
    await openHistory(left, 'Research note')
    await clickTab(currentPlan().name)
    await waitLeft(currentPlan().name)
    const leftTextBeforeRestore = (await texts())[0]
    const leftRestore = defer('notes.get', (p) => p.noteId === 'note')
    await restoreVersion()
    await waitDeferred(leftRestore)
    const leftNavigation = defer('notes.get', (p) => p.noteId === 'note')
    await clickTab('Research note')
    await waitDeferred(leftNavigation)
    const leftRefresh = defer('notes.get', (p) => p.noteId === 'note')
    leftRestore.release()
    await waitDeferred(leftRefresh)
    assert.equal((await texts())[0], leftTextBeforeRestore, 'the restore leaves the old left editor alone')
    leftRefresh.release()
    leftNavigation.release()
    await wait('!' + element('.modal'))
    await waitLeft('Research note')
    await click(row('Planning'))

    // The picker uses the initiating pane, and an old picker cannot target its replacement note.
    const picker = (pane) => element(pane + '.format-toolbar input[type=file]')
    const preparePicker = async (pane) => {
      const insert = element(pane + 'button[aria-label="Image"]')
      await wait(`${insert} && !${insert}.disabled`)
      await js(`window.imagePicker = ${picker(pane)}; window.imagePicker.click = () => {}; ${insert}.click()`)
    }
    const deliverImage = () =>
      js(`(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const blob = await new Promise((resolve) => canvas.toBlob(resolve));
      const data = new DataTransfer();
      data.items.add(new File([blob], 'pixel.png', {type: 'image/png'}));
      window.imagePicker.files = data.files;
      window.imagePicker.dispatchEvent(new Event('change', {bubbles: true}));
    })()`)
    await openExtra()
    await preparePicker(left)
    await clickTab(currentPlan().name)
    await waitLeft(currentPlan().name)
    assert.ok(await js(`window.imagePicker === ${picker(left)}`), 'the late file reaches the same toolbar input')
    const uploads = rpcCount('attachment.put')
    await deliverImage()
    await clickTab('Research note')
    await waitLeft('Research note')
    await click(row('Planning'))
    await openPlan()
    await preparePicker(right)
    await focus(left + '.cm-content')
    const leftBeforeImage = docFor('note').getText('md').toString()
    await deliverImage()
    await until(
      () =>
        docFor('plan')
          .getText('md')
          .toString()
          .includes('attachment:' + hash),
      'right image saved'
    )
    assert.equal(rpcCount('attachment.put'), uploads + 1, 'only the valid picker uploads')
    assert.equal(docFor('note').getText('md').toString(), leftBeforeImage)

    // A stale saved read must not replace text after a competing edit.
    await focus(right + '.cm-content')
    const fullHistory = rpcCount('notes.history')
    await click(right + 'button[aria-label="Note info"]')
    const attachment = '.right-panel-attachment'
    await wait(exists(attachment))
    await wait(exists('.right-panel-history-row'))
    assert.ok(rpcCount('notes.historySummary', (p) => p.noteId === 'plan') > 0)
    assert.equal(rpcCount('notes.history'), fullHistory, 'Note Info renders without reading full history')
    await rendererTurn()
    await sleep(300)
    await shot('note-info.png')
    const removalRead = defer('notes.get', (p) => p.noteId === 'plan' && p.commitPending)
    const replacements = rpcCount('notes.updateText')
    await menu(element(attachment), 'Remove from note')
    await waitDeferred(removalRead)
    await focus(right + '.cm-content')
    await js("document.execCommand('insertText', false, 'COMPETING EDIT')")
    await until(() => docFor('plan').getText('md').toString().includes('COMPETING EDIT'), 'competing edit saved')
    removalRead.release()
    await wait("document.querySelector('.modal')?.textContent.includes('The note changed or has unsaved edits')")
    assert.equal(rpcCount('notes.updateText'), replacements)
    await press('Escape', { ctrlKey: false })
    await wait('!' + element('.modal'))

    const unmountedRead = defer('notes.get', (p) => p.noteId === 'plan' && p.commitPending)
    const expectedText = docFor('plan').getText('md').toString()
    await menu(element(attachment), 'Remove from note')
    await waitDeferred(unmountedRead)
    await focus(left + '.cm-content')
    win.setSize(620, 880)
    await wait('!' + element('.panel-side'))
    unmountedRead.release()
    await until(
      () =>
        !docFor('plan')
          .getText('md')
          .toString()
          .includes('attachment:' + hash),
      'guarded removal saved'
    )
    const guarded = calls.filter((c) => c.method === 'notes.updateText').at(-1).params
    assert.equal(guarded.expectedText, expectedText)
    assert.equal(guarded.noteId, 'plan')
    assert.equal(guarded.spaceId, personal.spaceId)
    assert.ok(guarded.text.includes('COMPETING EDIT'))
    win.setSize(1280, 880)
    await waitRight(currentPlan().name)
    await focus(right + '.cm-content')
    await click(right + 'button[aria-label="Note info"]')

    // Reloading the renderer restores the split from storage without taking focus.
    assert.equal(await js("localStorage.getItem('peernotes.split.v1')"), null)
    const savedPair = `JSON.parse(localStorage.getItem('peernotes.tabs.v1'))[${JSON.stringify(personal.spaceId)}].pairs[0]`
    assert.equal(await js(savedPair + '.left'), 'note')
    assert.equal(await js(savedPair + '.right'), 'plan')
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await waitLeft('Research note')
    await waitRight(currentPlan().name)
    assert.equal(await focusedRight(), false, 'restored split does not take focus')
    const space = (name) =>
      `[...document.querySelectorAll('.sidebar-space-row')].find((e) => e.textContent.includes(${JSON.stringify(name)}))`
    await js(space('Team') + '.click()')
    await wait("document.querySelector('.sidebar-space-row.selected')?.textContent.includes('Team')")
    assert.equal(await js(exists('.panel-side')), false, 'another space hides the split')
    await js(space('Personal') + '.click()')
    await waitRight(currentPlan().name)
    assert.equal(await focusedRight(), false, 'returning to the split space does not take focus')
    await menu(tab(currentPlan().name), 'Separate tabs')
    await wait('!' + element('.panel-side'))
    await clickTab('Research note')
    await waitLeft('Research note')
    await wait(exists(row('Planning')))
    await click(row('Planning'))
    await openPlan()
    await wait('!!' + extraRow)
    await startDrag(extraRow)
    await wait(exists(zone))
    await dragTo(element(row('Journal')), 'dragover')
    await dragTo(element(row('Journal')))
    await noZone()
    await until(() => extra.folderId === 'd', 'a dragged row can still move to a folder')
    notes = notes.filter((n) => n.noteId !== 'extra')
    event()
    // Deleted on another device: the pane closes by itself.
    const kept = notes
    notes = notes.filter((n) => n.noteId !== 'plan')
    event()
    await wait("!document.querySelector('.panel-side')")
    assert.equal(await titles(), 'Research note')
    notes = kept
    event()
    await openNote('Planning', currentPlan().name)
    await closeSidebar()
    await js("document.querySelector('.note-path-folder').click()")
    await wait("document.querySelector('.folder-item.selected')?.getAttribute('aria-label') === 'Projects'")
    notes.pop()
    event()
    await click(row('Research'))
    await sleep(200)
    // Folding Folders leaves only the open folder, so the current place is always visible.
    const toggleFolders = () => click('.sidebar-folders-section .sidebar-section-toggle')
    const shownFolders = () => js("[...document.querySelectorAll('.folder-item')].map((e) => e.textContent).join()")
    const allFolders = await shownFolders()
    await toggleFolders()
    await sleep(60)
    assert.equal(await shownFolders(), 'Research')
    assert.equal(await js('document.querySelectorAll(\'[role=treeitem][tabindex="0"]\').length'), 1)
    await toggleFolders()
    await sleep(60)
    assert.equal(await shownFolders(), allFolders)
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
    await wait("document.querySelector('.sidebar-space-row.selected')?.title.includes('Shared \u00b7 3 people')")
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
      'PASS folder-sidebar-renderer: keyboard, names/refusal, root create, drag, stale loads, Retry, split view, sharing and viewer gating'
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
