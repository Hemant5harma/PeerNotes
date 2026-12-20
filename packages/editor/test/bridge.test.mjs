// Bridge protocol tests.
//
// Exercises only the pure, DOM-free parts of the bridge: JSON message parsing
// and the typed dispatch. Node ≥ 23.6 strips TypeScript types natively.

import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { computeContext } from '../src/context.ts'
import * as Y from 'yjs'
import { applyTypography } from '../src/mobile-typography.ts'
import { CALLOUT_ALIASES, CALLOUT_KINDS } from '../src/live-preview-blocks.ts'
import { findMarks, NoteFind } from '../src/note-find.ts'
import { readingLineAtTop, watchReadingScroll } from '../src/reading-scroll.ts'
import { renderMarkdown } from '../src/markdown.ts'
import { readFileSync } from 'node:fs'
import { copyReadingCode, Editor, toggleReadingTask } from '../src/editor.ts'

test('Reading Copy writes the original code through the browser or host and resets its feedback', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const source = '  a < b && b > c\n\n'
  const status = { textContent: '' }
  const button = { dataset: { pnCopyCode: JSON.stringify(source) }, nextElementSibling: status }
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  t.after(() => {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
    else delete navigator.clipboard
  })
  const writes = []
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text) => writes.push(text) }
  })
  await copyReadingCode(button)
  assert.deepEqual(writes, [source])
  assert.equal(button.textContent, 'Copied')
  assert.equal(status.textContent, 'Copied')
  t.mock.timers.tick(1499)
  assert.equal(button.textContent, 'Copied')
  t.mock.timers.tick(1)
  assert.equal(button.textContent, 'Copy')
  assert.equal(status.textContent, '')

  delete navigator.clipboard
  await copyReadingCode(button, async (text) => {
    writes.push(text)
    return true
  })
  assert.deepEqual(writes, [source, source])
  assert.equal(button.textContent, 'Copied')
  t.mock.timers.tick(1500)
  await copyReadingCode(button, async () => false)
  assert.equal(button.textContent, 'Copy failed')
  assert.equal(status.textContent, 'Copy failed')
})

test('Reading styles the same callout types and aliases as Live', () => {
  const css = readFileSync(new URL('../src/reading.css', import.meta.url), 'utf8')
  assert.match(css, /\.callout\s*\{[^}]*--co-icon:/, 'unknown callouts use the note icon')
  for (const type of [...CALLOUT_KINDS.filter((kind) => kind !== 'note'), ...Object.keys(CALLOUT_ALIASES)]) {
    assert.ok(css.includes('.callout-' + type), type)
  }
})

test('Android Reading code controls restore wrapping per block and keep Copy inside the block', () => {
  const markdown = '```js\nlet first = 1\n```\n\n```\nsecond\n```'
  const mobile = renderMarkdown(markdown, { mobileReading: true, wrappedCodeLines: new Set([5]) }).html
  assert.match(mobile, /data-pn-wrap-code="1" aria-pressed="false">Wrap<\/button>/)
  assert.match(mobile, /data-pn-wrap-code="5" aria-pressed="true">Wrap<\/button>/)
  assert.match(mobile, /class="pn-code-block pn-code-wrapped"/)
  assert.match(mobile, /Copy<\/button><span class="pn-code-copy-status" role="status"><\/span><\/div>/)
  assert.doesNotMatch(renderMarkdown(markdown).html, /pn-code-toolbar|pn-code-wrap/)
  const css = readFileSync(new URL('../src/mobile-editor.css', import.meta.url), 'utf8')
  assert.match(css, /\.pn-code-toolbar\s*\{[^}]*inset-block-start: 4px;[^}]*inset-inline-end: 4px/)
  assert.match(css, /:has\(> \.pn-code-toolbar\) pre\s*\{[^}]*padding-block-start: 56px/)
  assert.match(css, /\.pn-code-wrapped pre\s*\{[^}]*white-space: pre-wrap;[^}]*overflow-wrap: anywhere/)
})

test('Android task controls have 48 px targets with 22 px visuals and style completed text', () => {
  const html = renderMarkdown('- [x] Parent\n  - [ ] Child', { mobileReading: true }).html
  assert.match(html, /<\/label><span class="pn-reading-task-text"> Parent<\/span>/)
  const css = readFileSync(new URL('../src/mobile-editor.css', import.meta.url), 'utf8')
  assert.match(css, /\.peernotes-checkbox-target\)\s*\{[^}]*min-width: 48px;[^}]*min-height: 48px/)
  for (const box of ['task-list-item-checkbox', 'peernotes-checkbox']) {
    assert.match(css, new RegExp('\\.' + box + '\\s*\\{[^}]*width: 22px;[^}]*height: 22px'))
  }
  assert.match(css, /\.peernotes-checkbox-checked\)\s*\{[^}]*text-decoration: line-through/)
  assert.match(css, /input:checked\) \+ \.pn-reading-task-text,?\s*\n/)
})

test('a tap that shows the Reading toolbar allows the next scroll in the same direction to hide it', (t) => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pane = Object.assign(new EventTarget(), { scrollTop: 0, clientHeight: 600 })
  const directions = []
  const watcher = watchReadingScroll(pane, (dir) => directions.push(dir))
  const scrollTo = (top) => {
    pane.scrollTop = top
    pane.dispatchEvent(new Event('scroll'))
  }
  try {
    scrollTo(80)
    scrollTo(70)
    pane.dispatchEvent(new Event('click'))
    now = 150
    t.mock.timers.tick(150)
    assert.deepEqual(directions, ['down'])
    scrollTo(90)
    assert.deepEqual(directions, ['down', 'down'])
  } finally {
    watcher.destroy()
  }
})

test('Android Reading wraps sized table cells and gives Copy a visible 48 px target', () => {
  const html = renderMarkdown('<!-- table cols=48,48 -->\n| A | B |\n| --- | ---: |\n| alongword | 42 |', {
    mobileReading: true
  }).html
  assert.match(html, /<table[^>]*style="table-layout:fixed;width:96px">/)
  assert.match(html, /<td style="text-align:right">42<\/td>/)
  const css = readFileSync(new URL('../src/mobile-editor.css', import.meta.url), 'utf8')
  const reading = readFileSync(new URL('../src/reading.css', import.meta.url), 'utf8')
  assert.match(reading, /table:has\(> colgroup\)[^{]*\{[^}]*white-space: normal;[^}]*overflow-wrap: anywhere/)
  assert.match(css, /\.pn-code-copy\s*\{[^}]*min-width: 48px;[^}]*min-height: 48px/)
  assert.match(reading, /\.pn-code-block pre\s*\{[^}]*overflow-x: auto/)
})
import {
  createBridge,
  createBridgeCore,
  createNoteExportHandler,
  shellCallbacks,
  __encodeBase64ForTests,
  __decodeBase64ForTests
} from '../src/bridge.ts'

test('WebView context preserves formatting and body focus', () => {
  const posted = []
  const state = EditorState.create({
    doc: '**bold** plain',
    selection: { anchor: 0, head: 14 },
    extensions: [markdown({ base: markdownLanguage })]
  })
  shellCallbacks((message) => posted.push(JSON.parse(JSON.stringify(message)))).onContext({
    ...computeContext(state, null),
    bodyFocused: true
  })
  assert.equal(posted[0].type, 'context')
  assert.equal(posted[0].payload.bodyFocused, true)
  assert.deepEqual(posted[0].payload.formatting, { bold: 'mixed', paragraph: true })
})

// Run the WebView messages through the transport and dispatch using a real
// CodeMirror state. The WebView root and scroll surface need no browser.
{
  const messages = []
  const ydoc = new Y.Doc()
  const style = new Map()
  const classes = new Set()
  const root = {
    style: { setProperty: (key, value) => style.set(key, value) },
    classList: { toggle: (key, on) => (on ? classes.add(key) : classes.delete(key)) }
  }
  const pane = new EventTarget()
  pane.scrollTop = 0
  const view = {
    state: EditorState.create({ doc: 'Ferry [draft] ferry [DRAFT] FERRY', extensions: [findMarks] }),
    dispatch(spec) {
      this.state = this.state.update(spec).state
    }
  }
  const report = (type, payload) => messages.push({ type, payload })
  const find = new NoteFind(
    view,
    pane,
    () => false,
    (result) => report('findResult', result)
  )
  const core = createBridgeCore({
    editor: {
      getYDoc: () => ydoc,
      setTypography: (typography) => applyTypography(root, typography),
      find: (query, direction, options) => find.search(query, direction, options),
      closeFind: () => find.close()
    },
    postToHost: (message) => messages.push(message)
  })
  const incoming = createBridge({ onMessage: core.handle })
  const send = (type, payload) => incoming.receive(JSON.stringify({ type, payload }))

  send('typography', { font: 'sans', sizeSp: 20, lineHeight: 1.7, marginsDp: 24, typewriter: true, focus: true })
  assert.match(style.get('--pn-writing-face'), /Atkinson Hyperlegible Next/)
  assert.match(style.get('--pn-editor-mono'), /JetBrains Mono/)
  assert.equal(style.get('--pn-writing-size'), '1.25rem')
  assert.equal(style.get('--pn-reading-size'), '1.3125rem')
  assert.equal(style.get('--pn-writing-leading'), '1.7')
  assert.equal(style.get('--pn-reading-leading'), '1.8')
  assert.equal(style.get('--pn-editor-gutter'), '24px')
  assert.equal(classes.has('pn-typewriter'), true)
  send('typography', { font: 'mono', sizeSp: -1, lineHeight: 0, marginsDp: 0, typewriter: false })
  assert.match(style.get('--pn-writing-face'), /JetBrains Mono/)
  assert.equal(style.get('--pn-writing-size'), '1.0625rem')
  assert.equal(style.get('--pn-editor-gutter'), '0px')
  assert.equal(classes.has('pn-typewriter'), false)

  const expectFind = (query, direction, count, index, selection = '') => {
    send('find', { query, direction })
    assert.deepEqual(messages.at(-1), { type: 'findResult', payload: { count, index } })
    assert.equal(view.state.field(findMarks).size, count)
    const { from, to } = view.state.selection.main
    if (count > 0) assert.equal(view.state.sliceDoc(from, to), selection)
  }
  expectFind('ferry', 'none', 3, 1, 'Ferry')
  expectFind('ferry', 'next', 3, 2, 'ferry')
  expectFind('ferry', 'prev', 3, 1, 'Ferry')
  expectFind('ferry', 'prev', 3, 3, 'FERRY')
  expectFind('ferry', 'next', 3, 1, 'Ferry')
  expectFind('[draft]', 'prev', 2, 2, '[DRAFT]')
  expectFind('missing', 'none', 0, 0)
  assert.equal(view.state.selection.main.empty, true)
  expectFind('ferry', 'none', 3, 1, 'Ferry')
  send('findClose', {})
  assert.deepEqual(messages.at(-1), { type: 'findResult', payload: { count: 0, index: 0 } })
  assert.equal(view.state.field(findMarks).size, 0)
  assert.equal(view.state.selection.main.empty, true)

  console.log('Find counts case-sensitive, whole-word and regex matches')
  send('find', { query: 'Ferry', direction: 'none', caseSensitive: true })
  assert.deepEqual(messages.at(-1).payload, { count: 1, index: 1 })
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'Ferry ferryboat ferry Alpha   Beta' } })
  send('find', { query: 'ferry', direction: 'none', wholeWord: true })
  assert.deepEqual(messages.at(-1).payload, { count: 2, index: 1 })
  send('find', { query: 'Alpha Beta', direction: 'none' })
  assert.deepEqual(messages.at(-1).payload, { count: 1, index: 1 })
  send('find', { query: 'Alpha Beta', direction: 'none', regex: true })
  assert.deepEqual(messages.at(-1).payload, { count: 0, index: 0 })
  send('find', { query: '[', direction: 'none', regex: true })
  assert.deepEqual(messages.at(-1).payload, { count: 0, index: 0, invalid: true })

  messages.length = 0
  let now = 0
  const clock = mock.method(performance, 'now', () => now)
  mock.timers.enable({ apis: ['setTimeout'] })
  const scroll = watchReadingScroll(pane, (dir) => report('scrollDir', { dir }))
  const scrollTo = (top) => {
    pane.scrollTop = top
    pane.dispatchEvent(new Event('scroll'))
  }
  const scrollDirections = () =>
    messages.map(({ type, payload }) => {
      assert.equal(type, 'scrollDir')
      return payload.dir
    })
  try {
    scrollTo(20)
    scrollTo(40)
    scrollTo(35)
    scrollTo(50)
    assert.deepEqual(scrollDirections(), ['down'])
    now = 150
    mock.timers.tick(150)
    assert.deepEqual(scrollDirections(), ['down'])
    scrollTo(30)
    assert.deepEqual(scrollDirections(), ['down', 'up'])
    scrollTo(60)
    now = 299
    mock.timers.tick(149)
    assert.deepEqual(scrollDirections(), ['down', 'up'])
    now = 300
    mock.timers.tick(1)
    assert.deepEqual(scrollDirections(), ['down', 'up', 'down'])
    pane.clientHeight = 600
    now = 450
    scrollTo(45)
    assert.deepEqual(scrollDirections(), ['down', 'up', 'down'])
    now = 451
    scrollTo(55)
    scrollTo(40)
    assert.deepEqual(scrollDirections(), ['down', 'up', 'down', 'up'])
    scrollTo(55)
    scroll.reset()
    now = 601
    mock.timers.tick(150)
    assert.deepEqual(scrollDirections(), ['down', 'up', 'down', 'up'])
  } finally {
    scroll.destroy()
    mock.timers.reset()
    clock.mock.restore()
    core.destroy()
    ydoc.destroy()
  }
}

// Mobile block markup is opt-in, and keeps Markdown source coordinates even
// when front matter is hidden.
{
  const markdown =
    '---\nkey: value\n---\n## The ferry\n\n> Keep this\n\n- [x] Tickets\n\n![View & water|240](attachment:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)\n\n| Port | Time |\n| --- | --- |\n| Lisbon | 08:00 |'
  const mobile = renderMarkdown(markdown, { mobileReading: true }).html
  assert.match(mobile, /<h2 data-pn-line="4">The ferry<\/h2>/)
  assert.match(mobile, /<blockquote data-pn-line="6">/)
  assert.match(
    mobile,
    /<label class="pn-reading-task-target"><input [^>]+aria-label="Tickets" disabled checked><\/label>/
  )
  assert.match(
    mobile,
    /<figure data-pn-line="10">.*attachment-placeholder.*<figcaption>View &amp; water<\/figcaption><\/figure>/
  )
  assert.match(mobile, /<div class="pn-table-scroll"[^>]+>\s*<table[^>]*>[\s\S]+<\/table>\s*<\/div>/)
  const desktop = renderMarkdown(markdown).html
  assert.doesNotMatch(desktop, /data-pn-line|<figure|<figcaption|pn-table-scroll/)
  assert.match(desktop, /<input class="task-list-item-checkbox" type="checkbox" disabled checked>/)
}

// Editable mobile Reading maps each checkbox back to its literal Markdown
// marker and rejects stale positions and read-only edits.
{
  const markdown = '\uFEFF---\nkey: value\n---\n> 1. [X] Tickets\n>    - [ ] Bag\n\n- \\[ \\] Literal'
  const view = {
    state: EditorState.create({ doc: markdown }),
    dispatch(spec) {
      this.state = this.state.update(spec).state
    }
  }
  const html = renderMarkdown(markdown, { mobileReading: true, editableTasks: true }).html
  const locations = [...html.matchAll(/data-pn-task="([^"]+)"/g)].map((match) => match[1])
  assert.deepEqual(locations, ['4:5', '5:7'], 'nested and quoted tasks keep source positions after front matter')
  assert.match(html, /aria-label="Tickets" data-pn-task="4:5" checked/)
  assert.match(html, /aria-label="Bag" data-pn-task="5:7">/)
  const snapshot = view.state.doc
  assert.equal(toggleReadingTask(view, snapshot, locations[1]), true)
  assert.equal(toggleReadingTask(view, snapshot, locations[0]), false, 'a stale Reading pane cannot edit')
  assert.equal(toggleReadingTask(view, view.state.doc, locations[0]), true)
  assert.equal(view.state.doc.toString(), markdown.replace('[X]', '[ ]').replace('[ ] Bag', '[x] Bag'))

  view.state = EditorState.create({ doc: markdown, extensions: EditorState.readOnly.of(true) })
  assert.equal(toggleReadingTask(view, view.state.doc, locations[0]), false)
  assert.equal(view.state.doc.toString(), markdown)
  assert.match(
    renderMarkdown('\uFEFF- [ ] First', { mobileReading: true, editableTasks: true }).html,
    /data-pn-task="1:3"/
  )
}

// --- Helpers: bridge messages encode/decode through JSON ---------------------
const sampleMessage = {
  type: 'open',
  payload: { textB64: 'SGVsbG8sIFdvcmxkIQ==' },
  nonce: 42
}

const encoded = JSON.stringify(sampleMessage)
const decoded = JSON.parse(encoded)
assert.equal(decoded.type, 'open')
assert.equal(decoded.payload.textB64, 'SGVsbG8sIFdvcmxkIQ==')
assert.equal(decoded.nonce, 42)

// --- Create bridge and verify receive() dispatch ----------------------------
const received = []
const bridge = createBridge({
  onMessage: (msg) => received.push(msg)
})

bridge.receive(encoded)
assert.equal(received.length, 1)
assert.equal(received[0].type, 'open')
assert.equal(received[0].payload.textB64, 'SGVsbG8sIFdvcmxkIQ==')
assert.equal(received[0].nonce, 42)

// --- Receive strips whitespace / non-JSON falls through parsing -------------
received.length = 0
bridge.receive('  { "type": "focus", "payload": {} }  ')
assert.equal(received.length, 1)
assert.equal(received[0].type, 'focus')
assert.deepEqual(received[0].payload, {})

// --- Receive rejects unknown / malformed types ------------------------------
assert.throws(() => bridge.receive('{"type":"magic","payload":{}}'), /Invalid bridge message type/)
assert.throws(() => bridge.receive('not json'), /Unexpected token/)

// --- Post routes through a mocked ReactNativeWebView sender -----------------
const posted = []
globalThis.ReactNativeWebView = {
  postMessage: (data) => posted.push(data)
}

const outbound = createBridge({ onMessage: () => {} })
outbound.post({ type: 'localUpdate', payload: { updateB64: 'dXBkYXRl', text: 'hello' }, nonce: 7 })

assert.equal(posted.length, 1)
const sent = JSON.parse(posted[0])
assert.equal(sent.type, 'localUpdate')
assert.equal(sent.payload.updateB64, 'dXBkYXRl')
assert.equal(sent.payload.text, 'hello')
assert.equal(sent.nonce, 7)

// --- Link interactions post through the bridge (editor → host) --------------
outbound.post({ type: 'openWikilink', payload: { target: 'Ideas#Roadmap' }, nonce: 8 })
outbound.post({ type: 'openLink', payload: { href: 'https://example.com/note' }, nonce: 9 })

assert.equal(posted.length, 3)
const wikilink = JSON.parse(posted[1])
assert.equal(wikilink.type, 'openWikilink')
assert.equal(wikilink.payload.target, 'Ideas#Roadmap')
assert.equal(wikilink.nonce, 8)
const link = JSON.parse(posted[2])
assert.equal(link.type, 'openLink')
assert.equal(link.payload.href, 'https://example.com/note')
assert.equal(link.nonce, 9)

// The new types are valid bridge messages in both directions (BRIDGE_TYPES).
received.length = 0
bridge.receive('{"type":"openWikilink","payload":{"target":"Ideas"}}')
bridge.receive('{"type":"openLink","payload":{"href":"https://example.com"}}')
bridge.receive('{"type":"openTag","payload":{"tag":"trip/ferries"}}')
assert.equal(received.length, 3)
assert.deepEqual(received[2], { type: 'openTag', payload: { tag: 'trip/ferries' }, nonce: undefined })
assert.equal(received[0].type, 'openWikilink')
assert.equal(received[1].type, 'openLink')

test('mobile Reading tags get native link semantics and forward clicks to the host', () => {
  assert.match(renderMarkdown('See #trip/ferries').html, /<a class="tag" data-tag="trip\/ferries">/)
  const editor = readFileSync(new URL('../src/editor.ts', import.meta.url), 'utf8')
  assert.match(editor, /if \(this\.mobile\) \{\s*for \(const tag of .*'a\[data-tag\]'\)\)\) tag\.href = '#'/)
  assert.match(editor, /if \(this\.mobile && a\.dataset\.tag\)[\s\S]*?new CustomEvent\('peernotes:open-tag'/)
  const bridge = readFileSync(new URL('../src/bridge.ts', import.meta.url), 'utf8')
  assert.match(bridge, /addEventListener\('peernotes:open-tag', onTagEvent\)/)
  assert.match(bridge, /bridgePost\(\{ type: 'openTag', payload: \{ tag: detail\.tag \} \}\)/)
})

test('Android slash picker callbacks send photo and file bridge messages', () => {
  const messages = []
  const callbacks = shellCallbacks((message) => messages.push(message))
  callbacks.onPickImage()
  callbacks.onPickAttachment()
  assert.deepEqual(messages, [
    { type: 'pickPhoto', payload: {} },
    { type: 'pickFile', payload: {} }
  ])
})

test('Android heading requests and replies are accepted by the bridge', () => {
  const messages = []
  const channel = createBridge({ onMessage: (message) => messages.push(message) })
  const request = { type: 'noteHeadings', payload: { reqId: 1, title: 'Project' }, nonce: 1 }
  const reply = { type: 'noteHeadingsResult', payload: { reqId: 1, headings: ['Overview'] }, nonce: 2 }
  channel.receive(JSON.stringify(request))
  channel.receive(JSON.stringify(reply))
  assert.deepEqual(messages, [request, reply])
})

test('Android export requests are independent of the editor and time out missing images', async () => {
  const timeouts = new Set()
  const messages = []
  const handled = createNoteExportHandler(
    (message) => messages.push(message),
    (callback, delay) => {
      assert.equal(delay, 30_000)
      timeouts.add(callback)
      return () => void timeouts.delete(callback)
    }
  )
  const forwarded = []
  const channel = createBridge({
    onMessage: (message) => {
      if (!handled(message)) forwarded.push(message.type)
    }
  })
  const send = (type, payload) => channel.receive(JSON.stringify({ type, payload }))
  const hash = 'a'.repeat(64)
  const missing = 'b'.repeat(64)
  const request = {
    format: 'md',
    name: 'Before open',
    body: '![a](attachment:' + hash + ') ![b](attachment:' + missing + ')'
  }
  send('exportNote', { id: 'before', ...request })
  await new Promise(setImmediate)
  assert.deepEqual(forwarded, [])
  assert.deepEqual(
    messages,
    [hash, missing].map((hash) => ({
      type: 'exportAttachment',
      payload: { id: 'before', hash }
    }))
  )

  send('open', {})
  send('exportNote', { ...request, id: 'after', format: 'txt' })
  send('exportAttachmentData', { id: 'after', hash: missing, dataUrl: 'data:image/png;base64,Yg==' })
  send('exportAttachmentData', { id: 'before', hash, dataUrl: 'data:image/png;base64,YQ==' })
  await new Promise(setImmediate)
  assert.deepEqual(forwarded, ['open'])
  assert.deepEqual(messages.at(-1), {
    type: 'exportNoteResult',
    payload: { id: 'after', content: 'Before open\n\n[Image: a] [Image: b]\n', missing: 0 }
  })
  assert.equal(messages.length, 3)
  assert.equal(timeouts.size, 1)
  timeouts.values().next().value()
  await new Promise(setImmediate)
  assert.deepEqual(messages.at(-1), {
    type: 'exportNoteResult',
    payload: { id: 'before', content: '![a][pn-image-1] b\n\n[pn-image-1]: data:image/png;base64,YQ==\n', missing: 1 }
  })
  send('exportNote', { id: 'bad', format: 'json' })
  await new Promise(setImmediate)
  assert.deepEqual(messages.at(-1), {
    type: 'exportNoteResult',
    payload: { id: 'bad', error: 'Unknown note export format' }
  })
})

// --- New `context` editor→host message and the `command` arg -----------------
received.length = 0
bridge.receive(
  '{"type":"context","payload":{"hasSelection":false,"list":"bullet","listDepth":1,"heading":0,"inCode":false,"canUndo":true,"canRedo":false}}'
)
assert.equal(received.length, 1)
assert.equal(received[0].type, 'context')
assert.equal(received[0].payload.list, 'bullet')
assert.equal(received[0].payload.listDepth, 1)

received.length = 0
bridge.receive('{"type":"command","payload":{"name":"insertText","arg":"hello"}}')
bridge.receive('{"type":"command","payload":{"name":"bold"}}')
assert.equal(received.length, 2)
assert.equal(received[0].type, 'command')
assert.equal(received[0].payload.arg, 'hello')
assert.equal(received[1].type, 'command')
assert.equal(received[1].payload.arg, undefined, 'command without arg stays backward compatible')

outbound.post({
  type: 'context',
  payload: { hasSelection: true, list: null, listDepth: 0, heading: 0, inCode: false, canUndo: true, canRedo: false }
})
const ctxSent = JSON.parse(posted[posted.length - 1])
assert.equal(ctxSent.type, 'context')
assert.equal(ctxSent.payload.hasSelection, true)

// --- Attachment messages are valid bridge types ---------------------
received.length = 0
bridge.receive('{"type":"resolveAttachment","payload":{"reqId":1,"hash":"' + 'a'.repeat(64) + '"}}')
bridge.receive('{"type":"attachmentData","payload":{"reqId":1,"dataUrl":"data:image/png;base64,AAA"}}')
bridge.receive('{"type":"attachmentsChanged","payload":{}}')
assert.equal(received.length, 3)
assert.equal(received[0].type, 'resolveAttachment')
assert.equal(received[0].payload.reqId, 1)
assert.equal(received[1].type, 'attachmentData')
assert.equal(received[1].payload.dataUrl, 'data:image/png;base64,AAA')
assert.equal(received[2].type, 'attachmentsChanged')

// --- Editor can post openImage and imageMenu to the host -----------------
outbound.post({ type: 'openImage', payload: { hash: 'a'.repeat(64) } })
const openImage = JSON.parse(posted[posted.length - 1])
assert.equal(openImage.type, 'openImage')
assert.equal(openImage.payload.hash, 'a'.repeat(64))

outbound.post({ type: 'imageMenu', payload: { hash: 'a'.repeat(64), x: 120, y: 240 } })
const imageMenu = JSON.parse(posted[posted.length - 1])
assert.equal(imageMenu.type, 'imageMenu')
assert.equal(imageMenu.payload.hash, 'a'.repeat(64))
assert.equal(imageMenu.payload.x, 120)
assert.equal(imageMenu.payload.y, 240)

// --- insertImageResult is a valid host→editor message ----------------------
received.length = 0
bridge.receive('{"type":"insertImageResult","payload":{"reqId":7,"hash":"' + 'a'.repeat(64) + '"}}')
assert.equal(received.length, 1)
assert.equal(received[0].type, 'insertImageResult')
assert.equal(received[0].payload.reqId, 7)
assert.equal(received[0].payload.hash, 'a'.repeat(64))

// --- originalImages is a valid host→editor message -----------------------
received.length = 0
bridge.receive('{"type":"originalImages","payload":{"on":true}}')
assert.equal(received.length, 1)
assert.equal(received[0].type, 'originalImages')
assert.equal(received[0].payload.on, true)

// --- live-cursor presence messages and commands ---------------------------
received.length = 0
bridge.receive('{"type":"presence","payload":{"update":"dXBkYXRl"}}')
assert.equal(received.length, 1)
assert.equal(received[0].type, 'presence')
assert.equal(received[0].payload.update, 'dXBkYXRl')

received.length = 0
bridge.receive('{"type":"command","payload":{"name":"applyPresence","arg":"dXBkYXRl"}}')
bridge.receive('{"type":"command","payload":{"name":"setShowCursors","arg":"false"}}')
bridge.receive(
  '{"type":"command","payload":{"name":"setPresenceUser","arg":"{\\"name\\":\\"A\\",\\"personId\\":\\"p\\"}"}}'
)
assert.equal(received.length, 3)

// --- Image message types are accepted in both directions ----------------------
received.length = 0
bridge.receive(
  '{"type":"insertImage","payload":{"reqId":1,"name":"x.png","mime":"image/png","base64":"AAA","width":10,"height":10}}'
)
bridge.receive('{"type":"insertImageResult","payload":{"reqId":1,"hash":"' + 'b'.repeat(64) + '"}}')
bridge.receive('{"type":"imageMenu","payload":{"hash":"' + 'c'.repeat(64) + '"}}')
bridge.receive('{"type":"originalImages","payload":{"on":true}}')
assert.equal(received.length, 4)
assert.equal(received[0].type, 'insertImage')
assert.equal(received[1].type, 'insertImageResult')
assert.equal(received[2].type, 'imageMenu')
assert.equal(received[3].type, 'originalImages')
assert.equal(received[3].payload.on, true)

outbound.post({
  type: 'insertImage',
  payload: { reqId: 2, name: 'x.png', mime: 'image/png', base64: 'AAA', width: 1, height: 1 }
})
const insertImage = JSON.parse(posted[posted.length - 1])
assert.equal(insertImage.type, 'insertImage')
assert.equal(insertImage.payload.reqId, 2)

// --- insertImage command is accepted ------------------------------------
received.length = 0
bridge.receive(
  '{"type":"command","payload":{"name":"insertImage","arg":"{\\"name\\":\\"x.png\\",\\"mime\\":\\"image/png\\",\\"base64\\":\\"AAA\\",\\"width\\":10,\\"height\\":20}"}}'
)
assert.equal(received.length, 1)
assert.equal(received[0].type, 'command')
assert.equal(received[0].payload.name, 'insertImage')

// --- Image resize command names are accepted -------------------------------
received.length = 0
bridge.receive('{"type":"command","payload":{"name":"resetImageSize","arg":"12"}}')
bridge.receive('{"type":"command","payload":{"name":"startImageResize","arg":"12"}}')
assert.equal(received.length, 2)
assert.equal(received[0].payload.name, 'resetImageSize')
assert.equal(received[0].payload.arg, '12')
assert.equal(received[1].payload.name, 'startImageResize')

// --- setSpellCheck command is accepted --------------------------------------
received.length = 0
bridge.receive('{"type":"command","payload":{"name":"setSpellCheck","arg":"true"}}')
bridge.receive('{"type":"command","payload":{"name":"setSpellCheck","arg":"false"}}')
assert.equal(received.length, 2)
assert.equal(received[0].payload.name, 'setSpellCheck')
assert.equal(received[0].payload.arg, 'true')
assert.equal(received[1].payload.name, 'setSpellCheck')
assert.equal(received[1].payload.arg, 'false')

// --- imageMenu carries pos and hasSize -------------------------------------
received.length = 0
bridge.receive('{"type":"imageMenu","payload":{"hash":"' + 'c'.repeat(64) + '","x":10,"y":20,"pos":12,"hasSize":true}}')
assert.equal(received.length, 1)
assert.equal(received[0].payload.hash, 'c'.repeat(64))
assert.equal(received[0].payload.pos, 12)
assert.equal(received[0].payload.hasSize, true)

// --- Base64 helpers round-trip bytes for the Yjs payload path ----------------
const bytes = new Uint8Array([0, 1, 255, 128, 64])
const b64 = __encodeBase64ForTests(bytes)
assert.equal(typeof b64, 'string')
assert.deepEqual(__decodeBase64ForTests(b64), bytes)

// A reading container can straddle the viewport after its first item scrolls off.
{
  const block = (line, bottom, children = []) => ({
    dataset: { pnLine: String(line) },
    getBoundingClientRect: () => ({ bottom }),
    contains: (item) => children.includes(item)
  })
  const first = block(3, -12)
  const second = block(4, 40)
  const list = block(3, 40, [first, second])
  const pane = {
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => [block(1, -34), list, first, second, block(6, 88)]
  }
  assert.equal(readingLineAtTop(pane), 4, 'the first visible list item has its own Markdown line')
}

test('switching between Reading and editing transfers the visible source line', () => {
  const editor = Object.assign(Object.create(Editor.prototype), {
    mode: 'source',
    view: { dispatch() {} },
    modeCompartment: { reconfigure() {} },
    liveOptions: () => ({}),
    enterReading() {},
    exitReading() {},
    getPosition: () => position,
    restorePosition: (value, options) => restored.push([value, options])
  })
  const restored = []
  let position = { line: 8, anchor: 72, head: 68 }
  editor.setMode('reading')
  position = { ...position, line: 23 }
  editor.setMode('source')
  assert.deepEqual(restored, [
    [{ line: 8, anchor: 72, head: 68 }, undefined],
    [{ line: 23, anchor: 72, head: 68 }, { keepSelectionInView: true }]
  ])
})

test('returning to editing keeps the selection in view or puts the caret at the visible line', () => {
  const frames = []
  const view = {
    state: EditorState.create({ doc: 'one\ntwo\nthree\nfour' }),
    dom: { ownerDocument: { defaultView: { requestAnimationFrame: (frame) => frames.push(frame) } } },
    scrollDOM: { clientTop: 0, clientHeight: 100, getBoundingClientRect: () => ({ top: 10 }) },
    coordsAtPos: () => ({ top: 40, bottom: 60 }),
    dispatch(spec) {
      this.state = this.state.update(spec).state
    }
  }
  const editor = Object.assign(Object.create(Editor.prototype), {
    mode: 'live',
    positionRestore: 0,
    view,
    topVisibleLine: () => 3
  })
  const position = { line: 3, anchor: 12, head: 10 }
  editor.restorePosition(position, { keepSelectionInView: true })
  frames.shift()()
  assert.equal(view.state.selection.main.anchor, 12)
  assert.equal(view.state.selection.main.head, 10)

  view.coordsAtPos = () => ({ top: -20, bottom: 0 })
  editor.restorePosition(position, { keepSelectionInView: true })
  frames.shift()()
  assert.equal(view.state.selection.main.head, view.state.doc.line(3).from)

  editor.restorePosition(position, { keepSelectionInView: true })
  editor.scrollToLine(4)
  frames.shift()()
  assert.equal(view.state.selection.main.head, view.state.doc.line(4).from, 'an explicit jump wins')
})

test('WebView reports plain draft titles and handles flush and reading position commands', () => {
  const ydoc = new Y.Doc()
  const posted = []
  const local = []
  let position = { line: 3, anchor: 17, head: 13 }
  const fakeEditor = {
    getYDoc: () => ydoc,
    getText: () => ydoc.getText('md').toString(),
    setText: () => {},
    setMode: () => {},
    focus: () => {},
    destroy: () => {},
    setWebImages: () => {},
    setSpellCheck: () => {},
    setNoteTitles: () => {},
    setScrollMargins: () => {},
    applyRemoteUpdate: () => {},
    refreshAttachments: () => {},
    insertImageFile: () => {},
    removeAttachment: () => {},
    setReadOnly: () => {},
    setOriginalImages: () => {},
    scrollToLine: () => {},
    getPosition: () => position,
    restorePosition: (value) => (position = value),
    topVisibleLine: () => 3,
    view: { state: EditorState.create({ doc: 'First ferry\n\n> Meet at the ticket hall. The boat leaves soon.' }) },
    resetImageSize: () => {},
    startImageResize: () => {}
  }
  const controller = createBridgeCore({
    editor: fakeEditor,
    onLocalUpdate: (updateB64, text) => local.push({ updateB64, text }),
    postToHost: (msg) => posted.push(msg),
    applyTheme: () => {},
    setToolbar: () => {},
    blurActive: () => {},
    setNoteTitles: () => {}
  })
  controller.handle({ type: 'command', payload: { name: 'flush' } })
  assert.equal(local.length, 0, 'flush with no pending edits emits no localUpdate')
  assert.equal(posted.length, 1, 'flush posts a flushed ack')
  assert.equal(posted[0].type, 'flushed')
  assert.deepEqual(posted[0].payload.position, { line: 3, anchor: 17, head: 13 })
  controller.handle({ type: 'command', payload: { name: 'restorePosition', arg: '{"line":5,"anchor":23,"head":30}' } })
  assert.deepEqual(position, { line: 5, anchor: 23, head: 30 }, 'the WebView restores the source line and selection')
  controller.handle({
    type: 'command',
    payload: { name: 'insertImage', reqId: 5, arg: '{"base64":"AA==","photoIndex":2,"photoCount":3}' }
  })
  assert.deepEqual(posted.at(-1), { type: 'photoInserted', payload: { reqId: 5, ok: true } })

  controller.handle({ type: 'command', payload: { name: 'getKeptPosition' } })
  assert.deepEqual(posted.at(-1), { type: 'keptPosition', payload: { line: 3, excerpt: 'Meet at the ticket hall.' } })

  controller.handle({ type: 'open', payload: { draft: true } })
  assert.deepEqual(posted.at(-1), { type: 'draftState', payload: { hasText: false, firstLine: '' } })
  ydoc.getText('md').insert(0, '\n  \n  First ferry\nA later line')
  assert.deepEqual(posted.at(-1), { type: 'draftState', payload: { hasText: true, firstLine: 'First ferry' } })
  const draftText = ydoc.getText('md')
  for (const [line, title] of [
    ['# Weekend plans', 'Weekend plans'],
    ['**Weekend plans**', 'Weekend plans'],
    ['[[Weekend plans|Plans]]', 'Plans'],
    ['[Weekend plans](https://example.org/a_(b))', 'Weekend plans'],
    ['1. [X] **Weekend plans**', 'Weekend plans'],
    ['+ [ ] [[Weekend plans]]', 'Weekend plans'],
    ['# **' + 'a'.repeat(65) + '**', 'a'.repeat(60)]
  ]) {
    ydoc.transact(() => {
      draftText.delete(0, draftText.length)
      draftText.insert(0, line + '\nLater line')
    })
    assert.deepEqual(posted.at(-1), { type: 'draftState', payload: { hasText: true, firstLine: title } }, line)
  }
  const lastDraft = posted.at(-1)
  ydoc.getText('md').insert(ydoc.getText('md').length, '\nOne more line')
  assert.equal(posted.at(-1), lastDraft, 'edits below the first nonblank line need no new draft state')
  controller.destroy()
  ydoc.destroy()
})

test('Changing spell check never moves focus', () => {
  const ydoc = new Y.Doc()
  const enabled = []
  let focused = 0
  const controller = createBridgeCore({
    editor: { getYDoc: () => ydoc, setSpellCheck: (on) => enabled.push(on), focus: () => focused++ }
  })
  try {
    for (const arg of ['true', 'false']) {
      controller.handle({ type: 'command', payload: { name: 'setSpellCheck', arg } })
    }
    assert.deepEqual(enabled, [true, false])
    assert.equal(focused, 0)
    controller.handle({ type: 'focus' })
    assert.equal(focused, 1)
  } finally {
    controller.destroy()
    ydoc.destroy()
  }
})

test('Flush commits the IME text and sends its localUpdate before flushed', async (t) => {
  const ydoc = new Y.Doc()
  const messages = []
  const reopened = new Y.Doc()
  const editContext = new EventTarget()
  let blurred = false
  let afterMeasure
  const view = {
    compositionStarted: true,
    contentDOM: { editContext },
    requestMeasure: ({ write }) => (afterMeasure = write)
  }
  const controller = createBridgeCore({
    editor: { getYDoc: () => ydoc, getText: () => ydoc.getText('md').toString(), view },
    onLocalUpdate: (updateB64, text) => messages.push({ type: 'localUpdate', payload: { updateB64, text } }),
    postToHost: (msg) => messages.push(msg),
    applyTheme() {},
    setToolbar() {},
    blurActive: () => (blurred = true),
    setNoteTitles() {}
  })
  t.after(() => {
    controller.destroy()
    ydoc.destroy()
    reopened.destroy()
  })

  controller.handle({ type: 'command', payload: { name: 'flush', reqId: 5 } })
  assert.deepEqual(messages, [], 'flush waits for active composition')
  assert.equal(blurred, true, 'blur asks the IME to commit')
  view.compositionStarted = false
  editContext.dispatchEvent(new Event('compositionend'))
  assert.deepEqual(messages, [], 'CodeMirror still needs to read the final DOM change')
  ydoc.getText('md').insert(0, '漢')
  afterMeasure()
  await Promise.resolve()
  assert.deepEqual(
    messages.map(({ type }) => type),
    ['localUpdate', 'flushed']
  )
  assert.equal(messages[0].payload.text, '漢')
  Y.applyUpdate(reopened, __decodeBase64ForTests(messages[0].payload.updateB64))
  assert.equal(reopened.getText('md').toString(), '漢')
  assert.deepEqual(messages[1].payload, { reqId: 5 })
})

test('Flush answers once even when Android runs no animation frame', async (t) => {
  const ydoc = new Y.Doc()
  const messages = []
  let frame
  const view = { compositionStarted: false, requestMeasure: ({ write }) => (frame = write) }
  const controller = createBridgeCore({
    editor: { getYDoc: () => ydoc, getText: () => ydoc.getText('md').toString(), view },
    onLocalUpdate: () => messages.push('localUpdate'),
    postToHost: (msg) => messages.push(msg.type),
    applyTheme() {},
    setToolbar() {},
    blurActive() {},
    setNoteTitles() {}
  })
  t.after(() => {
    controller.destroy()
    ydoc.destroy()
  })
  ydoc.getText('md').insert(0, 'kept')
  controller.handle({ type: 'command', payload: { name: 'flush', reqId: 1 } })
  assert.deepEqual(messages, ['localUpdate'], 'edits leave before any wait')
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.deepEqual(messages, ['localUpdate', 'flushed'])
  frame()
  await Promise.resolve()
  assert.deepEqual(messages, ['localUpdate', 'flushed'], 'a late frame does not answer twice')
})

test('Flush reads the scroll position only after CodeMirror finishes measuring', async (t) => {
  // CodeMirror throws when the layout is read while it measures, and the host then never got its answer.
  for (const composing of [false, true]) {
    const ydoc = new Y.Doc()
    const messages = []
    const content = new EventTarget()
    const position = { line: 3, anchor: 1, head: 1 }
    let measuring = false
    const view = {
      compositionStarted: composing,
      contentDOM: content,
      requestMeasure: ({ write }) => {
        measuring = true
        write()
        measuring = false
      }
    }
    const controller = createBridgeCore({
      editor: {
        getYDoc: () => ydoc,
        getText: () => '',
        getPosition: () => {
          if (measuring) throw new Error("Reading the editor layout isn't allowed during an update")
          return position
        },
        view
      },
      onLocalUpdate() {},
      postToHost: (msg) => messages.push(msg),
      applyTheme() {},
      setToolbar() {},
      blurActive() {},
      setNoteTitles() {}
    })
    t.after(() => {
      controller.destroy()
      ydoc.destroy()
    })
    controller.handle({ type: 'command', payload: { name: 'flush', reqId: 4 } })
    if (composing) content.dispatchEvent(new Event('compositionend'))
    await Promise.resolve()
    assert.deepEqual(messages, [{ type: 'flushed', payload: { reqId: 4, position } }])
  }
})

test('Leaving locks title and body before flush acknowledgement and can unlock', () => {
  const ydoc = new Y.Doc()
  const title = { readOnly: false, hasAttribute: () => false }
  const contentDOM = { contentEditable: 'true' }
  const body = []
  const messages = []
  const controller = createBridgeCore({
    editor: {
      getYDoc: () => ydoc,
      getText: () => '',
      view: { contentDOM },
      setReadOnly: (value) => body.push(value)
    },
    findTitleInput: () => title,
    blurActive() {},
    postToHost: (msg) => {
      assert.equal(title.readOnly, true)
      assert.equal(contentDOM.contentEditable, 'false')
      messages.push(msg)
    }
  })
  try {
    controller.handle({ type: 'command', payload: { name: 'flush', arg: 'leave', reqId: 1 } })
    assert.deepEqual(messages, [{ type: 'flushed', payload: { reqId: 1 } }])
    controller.handle({ type: 'command', payload: { name: 'cancelLeave' } })
    assert.equal(title.readOnly, false)
    assert.equal(contentDOM.contentEditable, 'true')
    assert.deepEqual(body, [true, false])
  } finally {
    controller.destroy()
    ydoc.destroy()
  }
})

test('Cancelling reload clears stalled composition and only the next request can acknowledge', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const ydoc = new Y.Doc()
  const messages = []
  const view = { compositionStarted: true, contentDOM: {}, state: { readOnly: false } }
  const controller = createBridgeCore({
    editor: { view, getYDoc: () => ydoc, setReadOnly: (value) => (view.state.readOnly = value) },
    blurActive() {},
    postToHost: (msg) => messages.push(msg)
  })
  try {
    controller.handle({ type: 'command', payload: { name: 'prepareReload', reqId: 1 } })
    t.mock.timers.tick(40)
    assert.deepEqual(messages, [])
    controller.handle({ type: 'command', payload: { name: 'cancelReload' } })
    view.compositionStarted = false
    t.mock.timers.tick(40)
    assert.equal(view.state.readOnly, false)
    assert.deepEqual(messages, [])
    controller.handle({ type: 'command', payload: { name: 'prepareReload', reqId: 2 } })
    assert.deepEqual(messages, [{ type: 'reloadReady', payload: { reqId: 2 } }])
  } finally {
    controller.destroy()
    ydoc.destroy()
  }
})

test('Leaving during an upload keeps the editor writable until completion lands', () => {
  const ydoc = new Y.Doc()
  const messages = []
  const view = { contentDOM: {}, state: { readOnly: false } }
  let uploadsPending = true
  const controller = createBridgeCore({
    editor: { view, getYDoc: () => ydoc, setReadOnly: (value) => (view.state.readOnly = value) },
    uploadsPending: () => uploadsPending,
    onLocalDelta: () => messages.push('localUpdate'),
    postToHost: (message) => messages.push(message),
    blurActive() {}
  })
  try {
    controller.handle({ type: 'command', payload: { name: 'flush', arg: 'leave', reqId: 1 } })
    assert.equal(view.state.readOnly, false)
    assert.deepEqual(messages, [{ type: 'flushed', payload: { reqId: 1, uploadsPending: true } }])
    ydoc.getText('md').insert(0, '![Photo](attachment:hash)')
    uploadsPending = false
    controller.handle({ type: 'command', payload: { name: 'flush', arg: 'leave', reqId: 2 } })
    assert.equal(view.state.readOnly, true)
    assert.deepEqual(messages.slice(1), ['localUpdate', { type: 'flushed', payload: { reqId: 2 } }])
  } finally {
    controller.destroy()
    ydoc.destroy()
  }
})

test('Android fallback image buttons get 48 px targets and themed focus', () => {
  const css = readFileSync(new URL('../src/mobile-editor.css', import.meta.url), 'utf8')
  assert.match(
    css,
    /button\.peernotes-image-upload-error,[^{]*\{[^}]*min-width: 48px;[^}]*min-height: 48px;[^}]*var\(--pn-accent\)/
  )
  assert.match(
    css,
    /button\.peernotes-image-upload-error:focus-visible,[^{]*\{[^}]*outline: 2px solid var\(--pn-accent\)/
  )
})

// --- Android sends just the edit, while text-bearing callbacks still work ---
for (const [size, android] of [
  [0, true],
  [1024, true],
  [102400, true],
  [1024, false]
]) {
  const ydoc = new Y.Doc()
  const reopened = new Y.Doc()
  const text = ydoc.getText('md')
  text.insert(0, 'a'.repeat(size))
  Y.applyUpdate(reopened, Y.encodeStateAsUpdate(ydoc))
  let textReads = 0
  posted.length = 0
  if (!android) delete globalThis.ReactNativeWebView
  const saved = []
  const controller = createBridgeCore({
    editor: {
      getYDoc: () => ydoc,
      getText: () => {
        textReads++
        return text.toString()
      }
    },
    ...shellCallbacks(android ? outbound.post : (msg) => saved.push(msg)),
    postToHost: () => {},
    applyTheme: () => {},
    setToolbar: () => {},
    blurActive: () => {},
    setNoteTitles: () => {}
  })
  try {
    text.insert(0, 'x')
    text.insert(text.length, 'y')
    controller.handle({ type: 'command', payload: { name: 'flush' } })
    assert.equal(textReads, android ? 0 : 1)
    if (android) assert.ok(posted[0].length < 150, 'the wire message is bounded by the edit size')
    const messages = android ? posted.map((data) => JSON.parse(data)) : saved
    assert.equal(messages.length, 1)
    assert.equal(messages[0].type, 'localUpdate')
    const payload = messages[0].payload
    assert.equal(Object.hasOwn(payload, 'text'), !android)
    if (!android) assert.equal(payload.text, text.toString())
    Y.applyUpdate(reopened, __decodeBase64ForTests(payload.updateB64))
    assert.equal(reopened.getText('md').toString(), `x${'a'.repeat(size)}y`)
  } finally {
    controller.destroy()
    ydoc.destroy()
    reopened.destroy()
  }
}

console.log('PASS')

await import('./collab-hosts.test.js')

test('Android keyboard shortcuts match their labels and ignore unrelated chords', async () => {
  const { mobileShortcut } = await import('../../shared/src/format-toolbar.ts')
  for (const [key, command] of Object.entries({ B: 'bold', i: 'italic', k: 'link', f: 'find', z: 'undo', y: 'redo' })) {
    assert.equal(mobileShortcut({ key, ctrlKey: true }), command)
  }
  for (const [key, code, command] of [
    ['&', 'Digit7', 'numbered'],
    ['*', '', 'list'],
    ['9', '', 'checklist'],
    ['?', 'Digit9', 'checklist']
  ]) {
    assert.equal(mobileShortcut({ key, code, ctrlKey: true, shiftKey: true }), command)
  }
  for (const flags of [
    { ctrlKey: false },
    { altKey: true },
    { metaKey: true },
    { shiftKey: true },
    { isComposing: true }
  ]) {
    assert.equal(mobileShortcut({ key: 'b', ctrlKey: true, ...flags }), undefined)
  }
  assert.equal(mobileShortcut({ key: '7', ctrlKey: true }), undefined)
})

test('Android keyboard moves between the title end and body start without editing either field', async () => {
  const { bindMobileEditorKeys } = await import('../src/mobile-keyboard.ts')
  const root = new EventTarget()
  const body = {}
  const title = {
    value: 'Title',
    selectionStart: 5,
    selectionEnd: 5,
    focus: () => focused.push('title'),
    setSelectionRange: (...range) => moves.push(range)
  }
  root.querySelector = () => title
  const focused = []
  const moves = []
  const selection = { ranges: [{ from: 0, to: 0 }], main: { from: 0, to: 0 } }
  const view = {
    contentDOM: body,
    hasFocus: true,
    state: { selection, readOnly: false },
    dispatch: ({ selection }) => moves.push(selection.anchor)
  }
  const dispose = bindMobileEditorKeys(root, { view, focus: () => focused.push('body') }, () => focused.push('find'))
  const keydown = (target, key, modifiers = {}) => {
    const event = new Event('keydown', { cancelable: true })
    Object.defineProperty(event, 'target', { value: target })
    Object.assign(event, { key, ...modifiers })
    return !root.dispatchEvent(event)
  }
  for (const key of ['ArrowDown', 'Enter']) assert.ok(keydown(title, key))
  title.selectionStart = 0
  assert.ok(!keydown(title, 'ArrowDown'))
  title.selectionStart = title.selectionEnd = 2
  assert.ok(!keydown(title, 'ArrowDown'))
  for (const key of ['ArrowUp', 'Backspace']) assert.ok(keydown(body, key))
  selection.main.to = 1
  assert.ok(!keydown(body, 'Backspace'))
  selection.main.from = 1
  assert.ok(!keydown(body, 'ArrowUp'))
  selection.main.from = selection.main.to = 0
  assert.ok(!keydown(body, 'ArrowUp', { shiftKey: true }))
  assert.ok(!keydown(body, 'Backspace', { isComposing: true }))
  view.state.readOnly = true
  assert.ok(!keydown(body, 'ArrowUp'))
  assert.ok(keydown(body, 'f', { ctrlKey: true }))
  assert.deepEqual(focused, ['body', 'body', 'title', 'title', 'find'])
  assert.deepEqual(moves, [0, 0, [5, 5], [5, 5]])
  dispose()
  assert.ok(!keydown(body, 'f', { ctrlKey: true }))
})

test('Insert sheet adds Math and Diagram blocks at the current selection', () => {
  const view = {
    state: EditorState.create(),
    dispatch(spec) {
      this.state = this.state.update(spec).state
    }
  }
  const ydoc = new Y.Doc()
  let focused = 0
  const core = createBridgeCore({
    editor: { view, getYDoc: () => ydoc, focus: () => focused++ },
    postToHost: () => {}
  })
  const send = (arg) => core.handle({ type: 'command', payload: { name: 'insertBlock', arg } })

  view.state = EditorState.create({ doc: 'Before after', selection: { anchor: 6, head: 7 } })
  send('math')
  assert.equal(view.state.doc.toString(), 'Before\n$$\n\n$$\nafter')
  assert.equal(view.state.selection.main.anchor, 10)

  view.state = EditorState.create()
  send('mermaid')
  assert.match(view.state.doc.toString(), /^```mermaid\nflowchart TD\n.+\n```$/)
  assert.equal(view.state.selection.main.anchor, view.state.doc.length)
  assert.equal(focused, 2)

  view.state = EditorState.create({ extensions: [EditorState.readOnly.of(true)] })
  send('math')
  assert.equal(view.state.doc.length, 0)
  core.destroy()
  ydoc.destroy()
})
