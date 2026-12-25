// Run with Electron after build:renderer. Only synthetic strokes and temporary profile data.
const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { HEADER } = require('@peernotes/core/lib/ink')
const { allowPermission } = require('../main/permissions')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peernotes-writing-'))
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
  name: 'Practice',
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
const strokes = [
  pen('ink-42', [
    [240, 125],
    [120, 270],
    [287, 270]
  ]),
  pen('4', [
    [240, 125],
    [240, 350]
  ]),
  pen('2', [
    [320, 170],
    [344, 134],
    [385, 121],
    [425, 139],
    [440, 183],
    [436, 202],
    [326, 338],
    [478, 338]
  ]),
  { kind: 'paper', page: 'first', id: 'grid', paper: 'grid' }
]
const body = HEADER + strokes.map((a) => JSON.stringify(a) + '\n').join('')
let settings = {
  enabled: false,
  provider: 'openai',
  secureStorage: true,
  baseUrl: 'https://api.openai.com/v1',
  model: ''
}
const sent = []
ipcMain.on('peernotes:prefs-sync', (event) => {
  event.returnValue = {}
})
ipcMain.handle('peernotes:invoke', async (_event, { method, params }) => {
  if (method === 'ai.save') settings = { ...settings, ...params }
  if (method === 'ai.signIn')
    settings.chatgpt = { signedIn: true, activeId: '0', accounts: [], email: 'qa@example.org' }
  if (method === 'ai.signOut') settings.chatgpt = { signedIn: false, accounts: [{ id: '0', label: 'QA account' }] }
  if (method === 'ai.transcribe') sent.push(params)
  const replies = {
    'ai.save': settings,
    'ai.info': settings,
    'ai.signIn': { ...settings, chatgpt: { ...settings.chatgpt, firstSignIn: true } },
    'ai.test': { models: ['vision-test'], labels: ['Vision test'] },
    'ai.signOut': settings,
    'ai.transcribe': '42',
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
  win.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(allowPermission(win, contents, permission, details))
  })
  const js = (source) => win.webContents.executeJavaScript(source)
  const wait = async (source) => {
    for (let i = 0; i < 200; i++) {
      if (await js(source)) return
      await delay(50)
    }
    throw Error('Timeout waiting for ' + source)
  }

  const click = async (label) => {
    const button =
      'Array.from(document.querySelectorAll("button")).find(el=>el.textContent.trim()===' +
      JSON.stringify(label) +
      '&&!el.disabled)'
    await wait('!!' + button)
    await js(button + '.click()')
  }
  const select = async (id, value) =>
    js(
      '(()=>{const s=document.getElementById(' +
        JSON.stringify(id) +
        ');s.value=' +
        JSON.stringify(value) +
        ';s.dispatchEvent(new Event("change",{bubbles:true}))})()'
    )
  const shot = async (name) => {
    await win.webContents.capturePage()
    await js('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))')
    await delay(600)
    await win.webContents.capturePage()
    await delay(100)
    fs.writeFileSync(path.join(dir, 'chatgpt-' + name + '.png'), (await win.webContents.capturePage()).toPNG())
  }
  const selector = async (s) => {
    const q = 'document.querySelector(' + JSON.stringify(s) + ')'
    await wait('!!' + q)
    await js(q + '.click()')
  }
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await win.webContents.insertCSS('* { animation: none !important;transition: none !important; }')
    await selector('[aria-label="Settings"]')
    await click('AI writing')
    await selector('.ai-writing-toggle input')
    await select('ai-writing-provider', 'chatgpt')
    await wait('!document.querySelector("#ai-writing-key")')
    await shot('signin')
    await click('Continue with ChatGPT')
    await wait('document.body.innerText.includes("You’re using your ChatGPT plan")')
    await shot('welcome')
    await click('Got it')
    await wait('!!document.querySelector("#ai-writing-model option[value=vision-test]")')
    await select('ai-writing-model', 'vision-test')
    await click('Save settings')
    await wait('document.body.innerText.includes("Settings saved.")')
    await shot('model')
    await js('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))')
    await delay(400)
    await selector('[role=treeitem][aria-label="Lessons"]')
    await selector('.note-item')
    await selector('[aria-label="Transcribe page"]')
    await wait('document.body.innerText.includes("Send page to ChatGPT")')
    assert.equal(sent.length, 0)
    await shot('consent')
    await click('Close')
    assert.equal(sent.length, 0)
    await selector('[aria-label="Transcribe page"]')
    await click('Send page to ChatGPT')
    await wait('document.body.innerText.includes("Copy text")')
    assert.equal(sent.length, 1)
    assert.equal(sent[0].pageNumber, 1)
    assert.equal(sent[0].model, 'vision-test')
    assert.equal(sent[0].confirmed, true)
    assert.equal(sent[0].noteId, target.noteId)
    assert.equal(sent[0].account, '0')
    assert.ok(!('image' in sent[0]))
    await shot('transcribe')
    await click('Close')
    await selector('[aria-label="Settings"]')
    await click('AI writing')
    await click('Sign out')
    await wait('document.body.innerText.includes("Use another account")')
    console.log(
      'PASS ChatGPT desktop mock renderer: connect, model, handwritten page consent, transcribe, sign out',
      dir
    )
    app.exit(0)
  } catch (err) {
    console.error(err)
    console.error('QA output', dir)
    await shot('failure')
    app.exit(1)
  }
})
