/* global document, NodeFilter, getComputedStyle */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const output = process.argv.includes('--screenshots')
const executable =
  process.env.BROWSER_PATH ||
  [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome'
  ].find(existsSync)
assert.ok(executable, 'Set BROWSER_PATH to a Chromium browser')
const inventory = await readFile(join(here, '../mobile/INVENTORY.md'), 'utf8')
const snapshot = JSON.parse(inventory.split('```json')[1].split('```')[0])
const palettes = runInNewContext(await readFile(join(here, 'tokens.js'), 'utf8'))
let variants = 0
for (const [family, modes] of Object.entries(snapshot.themes)) {
  for (const [mode, ref] of Object.entries(modes)) {
    variants++
    const { vars, accents } = palettes[family].modes[mode]
    for (const [key, value] of Object.entries(vars))
      assert.equal(
        value,
        key.startsWith('--device-') ? ref.devices[key.slice(9)] : ref[key.slice(2)],
        family + ' ' + key
      )
    for (const [id, tokens] of Object.entries(accents))
      for (const [key, value] of Object.entries(tokens)) {
        const source =
          family === 'clay'
            ? ref
            : snapshot.accents[id][family === 'high-contrast' && mode === 'light' ? 'high-contrast' : mode]
        assert.equal(value, source[key.slice(2)], family + ' ' + id + ' ' + key)
      }
  }
}
assert.equal(variants, 24)
console.log('Matched 24 variants × 4 accents against the inventory.')

const scratch = join(here, 'node_modules', '.verification')
await mkdir(scratch, { recursive: true })
const profile = await mkdtemp(join(scratch, 'browser-'))
const browser = spawn(
  executable,
  [
    '--headless',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-extensions',
    '--disable-breakpad',
    '--remote-debugging-port=0',
    '--user-data-dir=' + profile,
    'about:blank'
  ],
  { stdio: 'ignore', windowsHide: true }
)
const exited = new Promise((r) => browser.once('exit', r))
let sock, server
try {
  let port
  for (let i = 0; i < 200 && !port; i++) {
    try {
      port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim()
    } catch {
      await delay(100)
    }
  }
  assert.ok(port, 'Browser did not expose DevTools')
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
  sock = new WebSocket(pages.find((p) => p.type === 'page').webSocketDebuggerUrl)
  await new Promise((ok, fail) => {
    sock.onopen = ok
    sock.onerror = fail
  })
  let id = 0
  const pending = new Map(),
    errors = [],
    remote = []
  sock.onmessage = (event) => {
    const m = JSON.parse(event.data)
    if (m.id && pending.has(m.id)) {
      const { ok, fail } = pending.get(m.id)
      pending.delete(m.id)
      if (m.error) fail(Error(m.error.message))
      else ok(m.result)
    }
    if (m.method === 'Runtime.exceptionThrown')
      errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)
    if (
      m.method === 'Network.requestWillBeSent' &&
      /^https?:/.test(m.params.request.url) &&
      !m.params.request.url.startsWith('http://127.0.0.1:')
    )
      remote.push(m.params.request.url)
  }
  const send = (method, params = {}) =>
    new Promise((ok, fail) => {
      const key = ++id
      pending.set(key, { ok, fail })
      sock.send(JSON.stringify({ id: key, method, params }))
    })
  async function js(expression) {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result.value
  }
  await Promise.all(['Runtime.enable', 'Page.enable', 'Network.enable'].map((k) => send(k)))
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1030, deviceScaleFactor: 1, mobile: false })
  const base = pathToFileURL(join(here, 'index.html')).href
  async function visit(url) {
    await send('Page.navigate', { url })
    for (let i = 0; i < 180; i++) {
      if (
        await js(
          'location.href===' +
            JSON.stringify(url) +
            " && document.readyState==='complete' && Boolean(document.querySelector('.phone .surface'))"
        )
      )
        break
      if (errors.length) throw Error(errors.join('\n'))
      await delay(30)
    }
    assert.ok(await js("Boolean(document.querySelector('.phone .surface'))"), 'Page failed to render: ' + url)
    await js('document.fonts.ready.then(()=>true)')
    if (errors.length) throw Error(errors.join('\n'))
  }
  async function click(action, value) {
    const sel = '[data-act="' + action + '"]' + (value === undefined ? '' : '[data-value="' + value + '"]')
    const ok = await js(
      `(()=>{const el=Array.from(document.querySelectorAll(${JSON.stringify(sel)})).find(b=>!b.closest('[inert]')&&!b.disabled&&!b.hidden);if(!el)return false;el.click();return true})()`
    )
    assert.ok(ok, 'Missing action ' + action + ' ' + (value ?? ''))
  }
  const route = async (id) => {
    assert.equal(await js("document.querySelector('.phone').dataset.screen"), id)
    assert.equal(await js("new URLSearchParams(location.search).get('screen')"), id, 'Shareable route')
  }
  function textContrast() {
    const issues = new Set()
    function luminance(color) {
      const rgb = color
        .match(/[\d.]+/g)
        .slice(0, 3)
        .map((v) => Number(v) / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722
    }
    for (const phone of document.querySelectorAll('.phone')) {
      const walker = document.createTreeWalker(phone, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode,
          el = node.parentElement
        if (!node.textContent.trim() || el.closest('[inert],svg,select') || !el.offsetHeight) continue
        let bg = el
        while (bg && getComputedStyle(bg).backgroundColor === 'rgba(0, 0, 0, 0)') bg = bg.parentElement
        if (!bg) continue
        const a = luminance(getComputedStyle(el).color),
          b = luminance(getComputedStyle(bg).backgroundColor)
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
        if (ratio < 4.5) issues.add(phone.id + ' ' + node.textContent.trim().slice(0, 32) + ' ' + ratio.toFixed(2))
      }
    }
    return [...issues]
  }
  const cases = [
    ['default', 'light', 'home'],
    ['default', 'dark', 'editor-writing'],
    ['paper', 'light', 'reading'],
    ['nord', 'dark', 'details-links'],
    ['oled', 'dark', 'plus-panel'],
    ['high-contrast', 'light', 'settings-appearance']
  ]
  if (output) await mkdir(join(here, 'previews'), { recursive: true })
  for (const [theme, mode, screen] of cases) {
    await visit(base + '?theme=' + theme + '&mode=' + mode + '&accent=teal&view=board&w=360')
    const audit = await js(`(()=>{
      const phones=[...document.querySelectorAll('.phone')],issues=[]
      for(const f of phones){const r=f.getBoundingClientRect(),tablet=f.id==='tablet';if(r.width!==(tablet?1280:360)||r.height!==800)issues.push(f.id+' size')
        if(tablet){const widths=['.drawer','.system-tablet-note','.system-tablet-details'].map(sel=>f.querySelector(sel)?.getBoundingClientRect().width)
          if(widths.join(',')!=='320,640,320')issues.push(f.id+' pane widths '+widths.join(','))
        }
        for(const el of f.querySelectorAll('button:not([hidden]), input, select, .body-blocks a')){
          const b=el.getBoundingClientRect();if(!b.height||el.closest('[inert]'))continue
          if(b.width<47.99||b.height<47.99)issues.push(f.id+' '+(el.getAttribute('aria-label')||el.textContent)+' '+b.width+'×'+b.height)
        }
        for(const el of f.querySelectorAll('.scroll,.surface'))if(el.scrollWidth>el.clientWidth+1)issues.push(f.id+' overflow '+el.className)
      }
      return {count:phones.length,issues,fonts:[...document.fonts].filter(f=>f.status==='loaded').map(f=>f.family)}
    })()`)
    const metrics = await js(
      "(()=>{const rect=(id,css)=>document.getElementById(id).querySelector(css).getBoundingClientRect();const filter=document.querySelector('#search .filter-row');return [rect('home','.statusbar').height,rect('home','.gesture').height,rect('drawer','.drawer').width,rect('details-outline','.details-sheet').height,rect('editor-writing','.keyboard-tools').height,rect('editor-writing','.keyboard').height,rect('plus-panel','.plus-panel').height,filter.scrollWidth<=filter.clientWidth+1]})()"
    )
    assert.deepEqual(metrics, [24, 24, 306, 400, 48, 304, 304, true], 'Exact native dimensions')
    assert.equal(audit.count, await js('Object.keys(PN.screens).length'))
    assert.deepEqual(audit.issues, [], theme + ' geometry: ' + JSON.stringify(audit.issues))
    assert.deepEqual(await js('(' + textContrast.toString() + ')()'), [], theme + ' text contrast')
    assert.ok(audit.fonts.includes('Atkinson') && audit.fonts.includes('Source Serif'), 'Local font loading')
    if (theme === 'default' && mode === 'light' && process.argv.includes('--review')) {
      const review = join(scratch, 'frames')
      await mkdir(review, { recursive: true })
      const frames = await js(
        "[...document.querySelectorAll('.phone')].map(el=>{const {x,y,width,height}=el.getBoundingClientRect();return {id:el.id,clip:{x:x+scrollX,y:y+scrollY,width,height,scale:1}}})"
      )
      for (const frame of frames) {
        const shot = await send('Page.captureScreenshot', {
          format: 'png',
          clip: frame.clip,
          captureBeyondViewport: true
        })
        await writeFile(join(review, frame.id + '.png'), Buffer.from(shot.data, 'base64'))
      }
    }
    if (output) {
      await visit(base + '?screen=' + screen + '&theme=' + theme + '&mode=' + mode + '&accent=teal&w=360')
      const clip = await js(
        "(()=>{const {x,y,width,height}=document.querySelector('.phone').getBoundingClientRect();return {x:x+scrollX,y:y+scrollY,width,height,scale:1}})()"
      )
      const shot = await send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true })
      await writeFile(
        join(here, 'previews', theme + '-' + mode + '-' + screen + '.png'),
        Buffer.from(shot.data, 'base64')
      )
    }
    console.log('Rendered all ' + audit.count + ' frames: ' + theme + ' ' + mode)
  }
  await visit(base + '?screen=home&w=412')
  assert.equal(await js("document.querySelector('.phone').offsetWidth"), 412)
  await click('drawer')
  await route('drawer')
  await click('folder', 'Travel/Portugal')
  await route('folder')
  await click('new')
  await route('editor-writing')
  assert.ok(
    await js("document.activeElement.matches('.editable') && !!document.querySelector('.keyboard')"),
    'Body-first capture'
  )
  await js("document.execCommand('insertText',false,'Meet at the station.')")
  await click('destination')
  await click('pick', 'Travel')
  await click('commit-move')
  await route('editor-writing')
  assert.ok(
    await js("document.querySelector('.editable').textContent.includes('Meet at the station.')"),
    'Draft preserved on move'
  )
  await click('read')
  await route('reading')
  await click('details')
  await route('details-outline')
  await click('detail-tab', 'history')
  await route('details-history')
  await click('expand')
  assert.ok(await js("!!document.querySelector('.details-sheet.expanded')"))
  await click('back')
  await route('reading')
  await click('type-sheet')
  await click('font', 'Mono')
  await click('note-mode', 'Source')
  await route('editor-writing')
  assert.ok(await js("document.querySelector('.source-body').value.includes('Meet at the station.')"))
  await visit(base + '?screen=home')
  await click('tab', 'search')
  await route('search')
  assert.ok(await js("!!document.querySelector('[data-act=query]')"))
  await click('query', 'ferry')
  await click('search-hit', 'ferry')
  await click('back')
  await route('search')
  assert.equal(await js("document.querySelector('[data-field=query]').value"), 'ferry')
  await visit(base + '?screen=reading')
  await click('details')
  await click('jump', await js("document.querySelector('[data-act=jump]:last-child').dataset.value"))
  await route('reading')
  assert.ok(await js("document.querySelector('.document').scrollTop>0"))
  await visit(base + '?screen=multiselect')
  await click('bulk-move')
  await click('pick', 'Kitchen')
  await click('commit-move')
  await route('folder')
  await visit(base + '?screen=editor-selection')
  await click('tool', 'Bold')
  assert.ok(await js("!!document.querySelector('.editable b')"))
  await visit(base + '?screen=editor-writing')
  await click('read')
  await route('reading')
  assert.equal(
    await js("document.querySelector('.receipt').textContent.trim()"),
    'Saved here',
    'Changing view preserves the receipt'
  )
  await visit(base + '?screen=reading&sync=failed')
  await click('sync')
  assert.equal(await js("document.querySelector('.receipt').textContent.trim()"), 'Saved here', 'Local retry')
  await visit(base + '?screen=note-actions')
  await click('note-action', 'delete')
  await click('commit-delete')
  await click('undo-delete')
  assert.ok(await js("Boolean(document.querySelector('[data-act=resume][data-value=trip]'))"))
  await visit(base + '?screen=plus-panel')
  await click('insert', 'Heading 2')
  assert.ok(await js("document.querySelector('.editable').textContent.includes('Heading')"))
  await visit(base + '?screen=settings-appearance&theme=clay')
  assert.ok(await js("[...document.querySelectorAll('.swatch-btn')].every(b=>b.disabled)"))
  await click('theme', 'oled')
  assert.ok(await js("document.querySelector('[data-control=mode] option[value=light]').disabled"))
  assert.equal(
    await js("getComputedStyle(document.documentElement).getPropertyValue('--paper').trim().toLowerCase()"),
    '#000000'
  )
  const types = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.woff2': 'font/woff2',
    '.jpg': 'image/jpeg'
  }
  server = createServer(async (req, res) => {
    try {
      const file = resolve(here, '.' + decodeURIComponent(new URL(req.url, 'http://localhost').pathname))
      if (!file.startsWith(here + sep) || !types[extname(file)]) throw Error()
      res.setHeader('Content-Type', types[extname(file)])
      res.end(await readFile(file))
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  await visit('http://127.0.0.1:' + server.address().port + '/index.html?screen=reading')
  assert.ok(await js("document.querySelector('.photo-hit img').naturalWidth>0"))
  assert.deepEqual(errors, [])
  assert.deepEqual(remote, [])
  console.log(
    'File and HTTP entry, navigation, capture, move, source, formatting, search, themes and local assets passed.'
  )
} finally {
  server?.close()
  sock?.close()
  browser.kill()
  await Promise.race([exited, delay(1500)])
  if (resolve(profile).startsWith(resolve(scratch) + sep + 'browser-'))
    await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
}
