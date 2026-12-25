// Run with Electron after build:renderer. This test uses a temporary profile,
// synthetic spaces and an in-memory clipboard, never the user's connection keys.
const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createClients } = require('../main/mcp-clients.js')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peernotes-mcp-'))
app.setPath('userData', path.join(dir, 'profile'))
app.disableHardwareAcceleration()

const clients = createClients(
  { mcpClients: {} },
  {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'test',
    encryptString: () => Buffer.from('fixture')
  }
)
const space = {
  spaceId: 'a'.repeat(64),
  name: 'Personal',
  kind: 'personal',
  role: 'admin',
  access: 'edit',
  writable: true
}
const folder = { folderId: 'b'.repeat(32), name: 'Lessons', parentId: null, order: 'a', deleted: false }
const helper = 'C:\\Program Files\\PeerNotes\\resources\\app\\main\\assistants\\peernotes-mcp.cjs'
ipcMain.on('peernotes:prefs-sync', (event) => {
  event.returnValue = {}
})
ipcMain.handle('peernotes:invoke', async (_event, { method, params }) => {
  if (method === 'app.mcpClient') assert.ok(clients.configure(params))
  const info = { enabled: true, running: true, helper, clients: clients.info(), activity: [] }
  const replies = {
    'spaces.list': [space],
    'folders.list': [folder],
    'privacy.list': { notes: [], folders: [], blockedFolders: [] },
    'privacy.preview': { notes: [], folders: [] },
    'account.status': { displayName: 'Test owner', phraseSaved: true, account: { state: 'ready' }, devices: [] },
    'app.mcpInfo': info,
    'app.mcpClient': info,
    'notes.list': [],
    'link.pending': [],
    'devices.versions': [],
    'sync.status': []
  }
  return { ok: true, result: replies[method] ?? {} }
})
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 940,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
      preload: path.resolve(__dirname, '../main/preload.js')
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
  const click = async (label) => {
    const button =
      'Array.from(document.querySelectorAll("button")).find(el=>el.textContent.trim()===' +
      JSON.stringify(label) +
      '&&!el.disabled)'
    await wait('!!' + button)
    await js(button + '.click()')
  }
  const shot = async (name) => {
    await win.webContents.capturePage()
    await js('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
    await delay(450)
    fs.writeFileSync(path.join(dir, name + '.png'), (await win.webContents.capturePage()).toPNG())
  }
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await wait('!!document.querySelector(\'[aria-label="Settings"]\')')
    await js(
      'Object.defineProperty(navigator,"clipboard",{value:{writeText:async value=>{window.testCopy=value}}});document.querySelector(\'[aria-label="Settings"]\').click()'
    )
    await click('AI access')
    await js(
      'document.getAnimations().forEach(a=>{if(Number.isFinite(a.effect?.getComputedTiming().endTime))a.finish()})'
    )
    assert.equal(await js('document.querySelector(".pn-assistants").innerText.includes("Codex")'), false)
    await click('Other MCP client')
    await click('Connect MCP')
    const toggle = 'document.querySelector(\'[aria-labelledby="mcp-handwriting-label"]\')'
    await wait(toggle + '?.ariaChecked==="false"')
    assert.deepEqual(clients.info().MCP.spaces, {})
    await js('document.querySelector(".pn-assistants .settings-options").scrollIntoView({block:"start"})')
    await shot('setup')
    await click('Copy helper path')
    const config = await js('window.testCopy')
    assert.equal(config, helper)
    assert.ok(!config.includes(clients.token('MCP')))
    await js(toggle + '.click()')
    await wait(toggle + '.ariaChecked==="true"')
    assert.equal(clients.info().MCP.allowHandwriting, true)
    await js('document.querySelector(".pn-connection").open=false')
    await js(
      '(()=>{const el=document.querySelector(\'[aria-label="MCP access to Lessons"]\');el.value="read";el.dispatchEvent(new Event("change",{bubbles:true}))})()'
    )
    await wait('document.querySelector(\'[aria-label="MCP access to Lessons"]\')?.value==="read"')
    assert.equal(clients.info().MCP.folders[space.spaceId][folder.folderId], 'read')
    await js('document.querySelector(".pn-assistants .settings-options").scrollIntoView({block:"start"})')
    await delay(4000)
    await shot('permissions')
    await click('Claude Desktop')
    await click('Connect Claude')
    await wait('!!document.querySelector(".pn-connection")')
    await wait(toggle + '?.ariaChecked==="false"')
    assert.equal(clients.info().Claude.allowHandwriting, false)
    assert.equal(clients.info().MCP.allowHandwriting, true)
    await click('Other MCP client')
    await click('Disconnect')
    await wait('!' + toggle)
    assert.equal(clients.token('MCP'), undefined)
    assert.ok(clients.token('Claude'))
    console.log('PASS MCP configuration, permissions, isolation and disconnect', dir)
    app.exit(0)
  } catch (error) {
    await shot('failure')
    console.error(error, dir)
    app.exit(1)
  }
})
