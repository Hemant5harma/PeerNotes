// Run with Electron after build:renderer. Only synthetic strokes and temporary profile data.
const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { HEADER } = require('../../../packages/core/lib/ink')
const { allowPermission } = require('../main/permissions')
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
    const theme = (family, mode) =>
      js('Object.assign(document.documentElement.dataset,' + JSON.stringify({ theme: family, mode }) + ');true')
    const background = 'getComputedStyle(document.querySelector(".ink-scroll")).backgroundColor'
    const liveColour = 'getComputedStyle(document.querySelector(".ink-page img + svg path")).stroke'
    const saved = 'decodeURIComponent(document.querySelector(".ink-page img").src).toLowerCase()'
    const choose = (mode) =>
      js(`(() => {
      const picker=document.querySelector(".ink-appearance select")
      picker.value=${JSON.stringify(mode)}
      picker.dispatchEvent(new Event('change',{bubbles:true}))
    })()`)
    const click = (label) =>
      win.webContents.executeJavaScript(
        'document.querySelector(' + JSON.stringify('[aria-label="' + label + '"]') + ').click()',
        true
      )
    await theme('default', 'dark')
    await wait(background + '==="rgb(21, 25, 31)"')
    await wait(saved + '.includes("#e6e9ee")')
    send(frame)
    await wait(count + '===1')
    const penDown = await js(d)
    assert.equal(await js(liveColour), 'rgb(156, 191, 255)')
    await choose('white')
    await wait(background + '==="rgb(255, 254, 250)"')
    assert.equal(await js(liveColour), 'rgb(32, 88, 176)')
    await theme('paper', 'light')
    await delay(40)
    assert.equal(await js(background), 'rgb(255, 254, 250)')
    await choose('theme')
    await wait(background + '==="rgb(250, 245, 233)"')
    assert.equal(await js(d), penDown, 'appearance changes keep the active path')
    send({ kind: 'cancel', id: 'sine' })
    await wait(count + '===0')
    send({ ...frame, id: 'highlighter', color: 6, marker: true })
    await wait(count + '===1')
    assert.equal(await js(liveColour), 'rgb(232, 181, 32)')
    assert.equal(await js('getComputedStyle(document.querySelector(".ink-page img + svg path")).opacity'), '0.36')
    send({ kind: 'cancel', id: 'highlighter' })
    await wait(count + '===0')
    await js(
      'document.documentElement.style.setProperty("--paper","#234567");document.documentElement.style.setProperty("--ink","#f3efe2")'
    )
    await wait(background + '==="rgb(35, 69, 103)"')
    await wait(saved + '.includes("#f3efe2")')
    await js(
      'document.documentElement.style.removeProperty("--paper");document.documentElement.style.removeProperty("--ink")'
    )
    // Exercise the bundled CSS, including shorthand colours produced by minification.
    const families = await js(`Array.from(new Set(Array.from(document.styleSheets).flatMap(sheet=>
      Array.from(sheet.cssRules,rule=>rule.selectorText?.match(/data-theme="([^"]+)"/)?.[1])).filter(Boolean)))`)
    assert.ok(families.includes('default') && families.includes('high-contrast') && families.includes('oled'))
    for (const family of families) {
      for (const mode of ['light', 'dark']) {
        await theme(family, mode)
        await delay(50)
        assert.equal(
          await js(background),
          await js('getComputedStyle(document.documentElement).backgroundColor'),
          family + ' ' + mode
        )
        const ink = await js(
          'getComputedStyle(document.documentElement).getPropertyValue("--ink").trim().toLowerCase()'
        )
        assert.ok(
          (await js(saved)).includes(ink.length === 4 ? ink.replace(/[a-f0-9]/g, '$&$&') : ink),
          family + ' ' + mode
        )
      }
    }
    console.log('Matched', families.length, 'theme families in light and dark modes')
    await theme('default', 'system')
    nativeTheme.themeSource = 'light'
    await wait(background + '==="rgb(252, 252, 253)"')
    nativeTheme.themeSource = 'dark'
    await wait(background + '==="rgb(21, 25, 31)"')
    await theme('default', 'dark')
    await wait(background + '==="rgb(21, 25, 31)"')
    assert.equal(reads, before, 'appearance is local')
    await click('Present in full screen')
    await wait('document.fullscreenElement===document.querySelector(".ink-reader")')
    await wait('document.querySelector(".ink-reader").dataset.idle==="true"')
    assert.equal(await js('getComputedStyle(document.querySelector(".ink-tools")).display'), 'none')
    send(frame)
    await wait(count + '===1')
    assert.equal(await js(liveColour), 'rgb(156, 191, 255)')
    await shot('presentation')
    await js(
      'document.querySelector(".ink-scroll").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))'
    )
    await wait('!document.fullscreenElement')
    send({ kind: 'cancel', id: 'sine' })
    await wait(count + '===0')
    assert.equal(reads, before, 'presentation leaves the note subscription open')
    // Busy tablets can skip a whole 16-point window between two previews.
    // The pen is still down. The next window must extend the same line.
    send(pen('fast', [[100, 100]]))
    await wait(count + '===1')
    send(
      pen(
        'fast',
        [
          [160, 120],
          [170, 130]
        ],
        30
      )
    )
    await wait(d + '.endsWith("170 130")')
    const joined = await js(d)
    assert.equal(joined.split('M').length, 2, 'one continuous path even when samples are missing')
    assert.ok(joined.endsWith('L160 120L170 130'))
    send(pen('fast', [[120, 110]], 8))
    send(
      pen(
        'fast',
        [
          [170, 130],
          [180, 140]
        ],
        31
      )
    )
    await wait(d + '.endsWith("180 140")')
    assert.equal(await js(d), joined + 'L180 140', 'stale and overlapping samples never backtrack')
    send(
      pen(
        'fast',
        [
          [188, 140],
          [192, 136]
        ],
        34
      )
    )
    await wait(d + '.endsWith("192 136")')
    assert.match(await js(d), /C[^ML]+188 140L192 136$/, 'short gaps follow the incoming and outgoing directions')
    send(
      pen(
        'fast',
        [
          [610, 220],
          [614, 222]
        ],
        150
      )
    )
    await wait(d + '.endsWith("614 222")')
    assert.ok((await js(d)).endsWith('L610 220L614 222'), 'a long gap cannot overshoot the next point')
    send({ kind: 'cancel', id: 'fast' })
    await wait(count + '===0')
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
    await click('Present in full screen')
    await wait('document.fullscreenElement===document.querySelector(".ink-reader")')
    await wait('document.querySelector(".ink-reader").dataset.idle==="true"')
    await shot('presenting-saved')
    await click('Exit presentation (Esc)')
    await wait('!document.fullscreenElement')
    await theme('paper', 'light')
    await wait(background + '==="rgb(250, 245, 233)"')
    await shot('paper')
    await choose('white')
    await wait(background + '==="rgb(255, 254, 250)"')
    await shot('original')
    await choose('theme')
    await theme('default', 'light')
    await wait(background + '==="rgb(252, 252, 253)"')
    await shot('light')
    send(pen('lost', [[90, 100]]))
    await wait(count + '===1')
    await delay(1650)
    assert.equal(await js(count), 0, 'disconnect expires abandoned ink')
    for (const paper of ['dotted', 'ruled', 'plain']) {
      body += JSON.stringify({ kind: 'page', id: 'new-' + paper, page: paper, paper }) + '\n'
    }
    emit('note.remoteUpdate', {})
    const counter = 'document.querySelector(".ink-counter").textContent.trim()'
    await wait(counter + '==="Page 1 of 4"')
    await click('Next page')
    await wait(counter + '==="Page 2 of 4"')
    const scrollPos =
      'document.querySelector(".ink-scroll").scrollTop/document.querySelector(".ink-sheet").getBoundingClientRect().height'
    await click('Present in full screen')
    await wait('document.fullscreenElement===document.querySelector(".ink-reader")')
    await delay(250)
    assert.ok(Math.abs((await js(scrollPos)) - 1) < 0.01, 'fullscreen keeps the page position')
    await js(
      'document.querySelector(".ink-scroll").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}))'
    )
    await wait(counter + '==="Page 3 of 4"')
    await click('Next page')
    await wait(counter + '==="Page 4 of 4"')
    await click('Exit presentation (Esc)')
    await wait('!document.fullscreenElement')
    await delay(250)
    assert.ok(Math.abs((await js(scrollPos)) - 3) < 0.01, 'exit keeps the last page position')
    await click('Previous page')
    await wait(counter + '==="Page 3 of 4"')
    assert.equal(reads, before + 2, 'viewing never requests another copy of the note')
    console.log(
      'Pass: desktop preview, themes, presentation, navigation, overlap, simultaneous writers, cancellation, save and expiry.',
      dir
    )
    app.exit(0)
  } catch (error) {
    await shot('failure')
    console.error(error, dir)
    app.exit(1)
  }
})
