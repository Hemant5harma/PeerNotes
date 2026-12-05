// Bridge protocol tests.
//
// Exercises only the pure, DOM-free parts of the bridge: JSON message parsing
// and the typed dispatch. Node ≥ 23.6 strips TypeScript types natively.

import assert from 'node:assert/strict'
import * as Y from 'yjs'
import {
  createBridge,
  createBridgeCore,
  shellCallbacks,
  __encodeBase64ForTests,
  __decodeBase64ForTests
} from '../src/bridge.ts'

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
assert.equal(received.length, 2)
assert.equal(received[0].type, 'openWikilink')
assert.equal(received[1].type, 'openLink')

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

// --- flush command acknowledges with 'flushed', even with no pending edits ---
{
  const ydoc = new Y.Doc()
  const posted = []
  const local = []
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
  controller.destroy()
  ydoc.destroy()
}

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
