import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  blankDrawing,
  canAddPoints,
  drawingHistory,
  eraseAt,
  growPage,
  MAX_HEIGHT,
  MAX_POINTS,
  MAX_STROKE_TEXT,
  PAGE_WIDTH,
  POINT_SCALE,
  CANVAS_SCALE,
  strokeSegment,
  changedStrokes,
  boundsIntersect,
  checkpointDue,
  paperPoint,
  parseDrawing,
  penErases,
  pointerAction,
  strokeBounds,
  strokeWidth
} from '../src/drawing/model.ts'
import {
  addDrawingChunk,
  drawingImageScale,
  FALLBACK_SCALE,
  MAX_PNG_BYTES,
  readDrawingChunk
} from '../src/drawing/png.ts'
import { createDrawingRecovery, drawingRecoveryKey } from '../src/drawing/recovery.ts'
import { deflateSync, crc32 } from 'node:zlib'
import { sameDrawingTarget } from '../src/drawing/attachment.ts'
import * as model from '../src/drawing/model.ts'
import * as pngModule from '../src/drawing/png.ts'
import { compile, component, find, read } from './component-harness.mjs'

test('drawing tool labels keep their natural width on narrow phones', () => {
  const html = read('../src/drawing/page.html')
  assert.match(html, /#tools\s*\{[^}]*flex-wrap: wrap/)
  assert.match(html, /#tools > \*\s*\{[^}]*flex-shrink: 0/)
})

const pen = {
  tool: 'pen',
  color: 1,
  width: 1,
  points: [
    [80, 80, 30],
    [560, 400, 75]
  ]
}
const highlighter = { tool: 'highlighter', color: 5, width: 2, points: [[800, 800, 50]] }
const drawing = { ...blankDrawing(true), strokes: [pen, highlighter] }

test('whole-stroke erase, undo, redo and clear preserve stroke order', () => {
  const history = drawingHistory([])
  history.commit([pen, highlighter])
  assert.deepEqual(eraseAt(history.strokes, [320, 240, 20]), [highlighter])
  history.commit(eraseAt(history.strokes, [320, 240, 20]))
  assert.deepEqual(history.strokes, [highlighter])
  assert.ok(history.undo())
  assert.deepEqual(history.strokes, [pen, highlighter])
  assert.ok(history.redo())
  assert.deepEqual(history.strokes, [highlighter])
  history.undo()
  history.commit([])
  assert.equal(history.canRedo, false)
  assert.ok(history.undo())
  assert.deepEqual(history.strokes, [pen, highlighter])
  assert.ok(strokeWidth(pen, 100) > strokeWidth(pen, 0))
  assert.equal(strokeWidth(highlighter, 100), strokeWidth(highlighter, 0))
})

test('coordinates, growth and point counts are bounded', () => {
  assert.deepEqual(paperPoint(-5, MAX_HEIGHT + 5, 1.5, MAX_HEIGHT), [0, MAX_HEIGHT * POINT_SCALE, 100])
  assert.deepEqual(paperPoint(PAGE_WIDTH + 5, -4, -0.3, 1024), [PAGE_WIDTH * POINT_SCALE, 0, 0])
  assert.deepEqual(paperPoint(10.125, 20.375, 0.321, 1024), [81, 163, 32])
  assert.deepEqual(strokeBounds({ ...pen, points: [[0, MAX_HEIGHT * POINT_SCALE, 100]] }, MAX_HEIGHT), [
    0,
    MAX_HEIGHT - 6,
    6,
    6
  ])
  assert.equal(growPage(1024, 700), 1024)
  assert.equal(growPage(1024, 950), 1536)
  assert.equal(growPage(MAX_HEIGHT, MAX_HEIGHT - 1), MAX_HEIGHT)
  assert.equal(canAddPoints([], 99, MAX_POINTS - 100), true)
  assert.equal(canAddPoints([], 100, MAX_POINTS - 100), false)
})

test('midpoint segments stay the same when another sample arrives and erase follows the curve', () => {
  const points = [
    [100, 100],
    [200, 100],
    [200, 200]
  ].map(([x, y]) => paperPoint(x, y, 1, 1024))
  const stroke = { ...pen, width: 0, points }
  assert.deepEqual(strokeSegment(points, 1), strokeSegment(points.slice(0, 2), 1))
  assert.deepEqual(strokeSegment(points, 2), { x: 150, y: 100, cx: 200, cy: 100, endX: 200, endY: 150, pressure: 100 })
  assert.equal(strokeSegment(points, points.length).endY, 200)
  assert.deepEqual(eraseAt([stroke], paperPoint(181.5, 118.5, 0, 1024)), [])
  const strokes = [stroke]
  assert.equal(eraseAt(strokes, paperPoint(208, 92, 0, 1024)), strokes)
})

test('repainting after removing or restoring a stroke uses only changed stroke bounds', () => {
  const crossing = {
    ...pen,
    points: [
      [480, 400],
      [640, 560]
    ]
  }
  const before = [pen, crossing, highlighter]
  const after = [crossing, highlighter]
  assert.deepEqual(changedStrokes(before, after), [pen])
  assert.deepEqual(changedStrokes(after, before), [pen])
  assert.deepEqual(changedStrokes(before, before.slice()), [])
  assert.equal(boundsIntersect(strokeBounds(pen, 1024), strokeBounds(crossing, 1024)), true)
  assert.equal(boundsIntersect(strokeBounds(pen, 1024), strokeBounds(highlighter, 1024)), false)
})

test('draft checkpoints wait for lift or the five-second deadline, with forced flushes', () => {
  assert.equal(model.STROKE_CHECKPOINT_INTERVAL, 5000)
  assert.equal(checkpointDue(true, 5000, 4999, false), false)
  assert.equal(checkpointDue(true, 5000, 5000, false), true)
  assert.equal(checkpointDue(true, 10000, 9999, false), false)
  assert.equal(checkpointDue(true, null, 900, false), true)
  assert.equal(checkpointDue(true, 5000, 900, true), true)
  assert.equal(checkpointDue(false, null, 5000, true), false)
})

test('model processes 100,000 points within three seconds', () => {
  const start = performance.now()
  const points = Array.from({ length: 100_000 }, (_, i) =>
    paperPoint(900 + (i % 100) / 8, 1800 + (i % 100) / 8, 1, MAX_HEIGHT)
  )
  points[0] = paperPoint(1000, 1900, 1, MAX_HEIGHT)
  const stroke = { ...pen, points }
  const strokes = [stroke]
  const snapshot = JSON.stringify({ ...drawing, height: MAX_HEIGHT, strokes })
  assert.equal(parseDrawing(snapshot)?.strokes[0].points.length, 100_000)
  assert.deepEqual(strokeBounds(stroke, MAX_HEIGHT), [894, 1794, 112, 112])
  assert.equal(eraseAt(strokes, paperPoint(990, 1810, 0, MAX_HEIGHT)), strokes)
  for (let i = 0; i <= points.length; i++) strokeSegment(points, i)
  const duration = performance.now() - start
  assert.ok(duration < 3000, `100,000 points took ${Math.round(duration)} ms`)
})

test('pen, finger, pinch and palm take distinct paths', () => {
  assert.equal(pointerAction('pen', false, 300, false, 0), 'draw')
  assert.equal(pointerAction('touch', true, 300, true, 1), 'ignore')
  assert.equal(pointerAction('touch', false, 249, true, 2), 'ignore')
  assert.equal(pointerAction('touch', false, 250, false, 1), 'pan')
  assert.equal(pointerAction('touch', false, 250, true, 1), 'draw')
  assert.equal(pointerAction('touch', false, 250, true, 2), 'zoom')
  assert.equal(pointerAction('mouse', false, 300, true, 1), 'ignore')
  for (const [button, buttons] of [
    [5, 1],
    [2, 1],
    [-1, 32],
    [-1, 3]
  ])
    assert.equal(penErases(button, buttons), true)
  assert.equal(penErases(-1, 1), false)
})

test('stroke data round trips through validation and rejects hostile or oversized input', () => {
  assert.deepEqual(parseDrawing(JSON.stringify(drawing)), drawing)
  assert.equal(parseDrawing('x'.repeat(MAX_STROKE_TEXT + 1)), null)
  for (const bad of [
    'null',
    JSON.stringify({ ...drawing, version: 1 }),
    JSON.stringify({ ...drawing, strokes: [null] }),
    JSON.stringify({ ...drawing, height: MAX_HEIGHT + 1 }),
    JSON.stringify({ ...drawing, strokes: [{ ...pen, tool: '<script>' }] }),
    JSON.stringify({ ...drawing, strokes: [{ ...pen, color: 'url(https://example.org)' }] }),
    JSON.stringify({ ...drawing, strokes: [{ ...pen, points: [[1, drawing.height * POINT_SCALE + 1, 0]] }] }),
    JSON.stringify({ ...drawing, strokes: [{ ...pen, points: [[1, 2, 101]] }] }),
    JSON.stringify({ ...drawing, strokes: [{ ...pen, points: [[0.125, 1, 0]] }] }),
    JSON.stringify({ ...drawing, strokes: [{ ...pen, points: [[PAGE_WIDTH * POINT_SCALE + 1, 1, 0]] }] }),
    JSON.stringify({ ...drawing, strokes: [{ ...pen, points: Array(MAX_POINTS + 1).fill([0, 0, 0]) }] })
  ])
    assert.equal(parseDrawing(bad), null)
  assert.deepEqual(parseDrawing(JSON.stringify({ ...drawing, markup: '<script>' })), drawing)
})

function chunk(type, data = Buffer.alloc(0)) {
  const out = Buffer.alloc(data.length + 12)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4)
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

function testPng(pageHeight, scale = CANVAS_SCALE) {
  const width = PAGE_WIDTH * scale
  const height = Math.round(pageHeight * scale)
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // 8-bit grayscale image with one zero filter byte per row
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width + 1) * height))),
    chunk('IEND')
  ])
}

test('PNG retains its original pixel chunks and carries only bounded, CRC-checked drawing data', () => {
  const png = testPng(drawing.height)
  assert.equal(readDrawingChunk(png), null)
  const encoded = Buffer.from(addDrawingChunk(png, drawing))
  assert.deepEqual(readDrawingChunk(encoded), drawing)
  assert.deepEqual(encoded.subarray(0, png.length - 12), png.subarray(0, -12))
  assert.deepEqual(encoded.subarray(-12), png.subarray(-12))
  assert.ok(encoded.length < MAX_PNG_BYTES)
  const corrupted = Buffer.from(encoded)
  corrupted[png.length + 50] ^= 1
  assert.equal(readDrawingChunk(corrupted), null)
  assert.equal(readDrawingChunk(encoded.subarray(0, -5)), null)
  assert.throws(() => addDrawingChunk(testPng(1025), drawing))
  const mismatchedHeight = Buffer.from(encoded)
  mismatchedHeight.writeUInt32BE(1025 * CANVAS_SCALE, 20)
  assert.equal(readDrawingChunk(mismatchedHeight), null)
  assert.throws(() => addDrawingChunk(testPng(drawing.height, 1), drawing))
  assert.deepEqual(readDrawingChunk(addDrawingChunk(testPng(drawing.height, FALLBACK_SCALE), drawing)), drawing)
  assert.equal(drawingImageScale(2048, 4096), CANVAS_SCALE)
  assert.equal(drawingImageScale(1536, 3072), FALLBACK_SCALE)
  assert.equal(drawingImageScale(1536, 3073), null)
  assert.equal(drawingImageScale(1024, 1024), null)
  assert.equal(readDrawingChunk(addDrawingChunk(encoded, drawing)), null)
  const almostFull = Buffer.alloc(MAX_PNG_BYTES)
  encoded.copy(almostFull, 0, 0, 33)
  encoded.copy(almostFull, almostFull.length - 12, encoded.length - 12)
  assert.equal(addDrawingChunk(almostFull, drawing), null)
  assert.throws(() => addDrawingChunk(png, blankDrawing(true)))
  assert.equal(readDrawingChunk(Buffer.alloc(MAX_PNG_BYTES + 1)), null)
})

const memoryFile = () => ({
  content: null,
  get exists() {
    return this.content !== null
  },
  create() {
    this.content = ''
  },
  delete() {
    this.content = null
  },
  textSync() {
    return this.content
  },
  write(value) {
    this.content = value
  }
})
test('recovery keeps the newest complete draft until a confirmed save', () => {
  const files = [memoryFile(), memoryFile()]
  const target = { hash: 'a'.repeat(64), anchor: '[{},{}]' }
  const journal = createDrawingRecovery(...files)
  assert.equal(journal.read(), null)
  journal.write(drawing, target)
  const reopened = createDrawingRecovery(...files)
  assert.deepEqual(reopened.read(), { drawing, target })
  files[0].content = '{'
  assert.deepEqual(createDrawingRecovery(...files).read(), { drawing, target })
  reopened.write({ ...drawing, strokes: [pen] }, target)
  assert.deepEqual(createDrawingRecovery(...files).read()?.drawing.strokes, [pen])
  reopened.clearAfterSave()
  assert.equal(createDrawingRecovery(...files).read(), null)
  assert.notEqual(drawingRecoveryKey('a', 'bc'), drawingRecoveryKey('ab', 'c'))
})

test('a late save receipt cannot clear a newer draft', () => {
  const contents = [null, null]
  const files = contents.map((_, i) => ({
    get exists() {
      return contents[i] !== null
    },
    create() {
      contents[i] = ''
    },
    delete() {
      contents[i] = null
    },
    textSync() {
      return contents[i]
    },
    write(value) {
      contents[i] = value
    }
  }))
  const older = createDrawingRecovery(...files)
  older.read()
  older.write(drawing)
  const newer = createDrawingRecovery(...files)
  newer.read()
  newer.write({ ...drawing, strokes: [pen] })
  older.clearAfterSave()
  assert.deepEqual(createDrawingRecovery(...files).read()?.drawing.strokes, [pen])
})

test('discard removes both snapshots and a new draft can be written afterwards', () => {
  const files = [memoryFile(), memoryFile()]
  const recovery = createDrawingRecovery(...files)
  recovery.write(drawing)
  recovery.write({ ...drawing, strokes: [pen] })
  const reopened = createDrawingRecovery(...files)
  assert.ok(reopened.read())
  reopened.discard()
  assert.ok(files.every((file) => !file.exists))
  assert.equal(createDrawingRecovery(...files).read(), null)
  reopened.write(drawing)
  assert.deepEqual(createDrawingRecovery(...files).read()?.drawing, drawing)
  files[0].content = files[1].content = '{'
  const interrupted = createDrawingRecovery(...files)
  assert.equal(interrupted.read(), null)
  interrupted.discard()
  assert.ok(files.every((file) => !file.exists))
})

test('drafts for new drawings and different links are distinguished', () => {
  const target = { hash: 'a'.repeat(64), anchor: '[{},{}]' }
  assert.equal(sameDrawingTarget(), true)
  assert.equal(sameDrawingTarget(target, { ...target }), true)
  assert.equal(sameDrawingTarget(target, { ...target, anchor: '' }), false)
  assert.equal(sameDrawingTarget(target, { ...target, hash: 'b'.repeat(64) }), false)
  assert.equal(sameDrawingTarget(undefined, target), false)
})

test('drawing page grows by copying pixels, clips erases and only enables Done with ink', () => {
  const elements = new Map()
  const calls = []
  const messages = []
  class Element {
    constructor(id) {
      this.style = {}
      this.clientWidth = this.clientHeight = 1024
      this.selectedIndex = 0
      this.events = {}
      this.ctx = new Proxy(
        {},
        {
          get:
            (_ctx, method) =>
            (...args) =>
              calls.push([id, method, ...args])
        }
      )
    }
    getContext() {
      return this.ctx
    }
    addEventListener(name, listener) {
      this.events[name] = listener
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 1024 }
    }
    setAttribute() {}
    setPointerCapture() {}
    append() {}
  }
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new Element(id))
    return elements.get(id)
  }
  const document = Object.assign(new Element('document'), {
    getElementById: get,
    createElement: () => new Element('scratch'),
    documentElement: { style: { setProperty() {} } }
  })
  const window = Object.assign(new Element('window'), {
    ReactNativeWebView: { postMessage: (message) => messages.push(JSON.parse(message)) }
  })
  let now = 0
  let frame
  let tick
  new Function(
    'require',
    'exports',
    'window',
    'document',
    'HTMLElement',
    'performance',
    'requestAnimationFrame',
    'setTimeout',
    'setInterval',
    compile(read('../src/drawing/page.ts'))
  )(
    (id) => (id === './model' ? model : pngModule),
    {},
    window,
    document,
    Element,
    { now: () => now },
    (callback) => {
      frame = callback
      return 1
    },
    () => {},
    (callback) => {
      tick = callback
    }
  )
  const pointer = (event, x, y) =>
    get('viewport').events[event]({
      type: event,
      pointerId: 1,
      pointerType: 'pen',
      clientX: x,
      clientY: y,
      pressure: 0.5,
      button: 0,
      buttons: 1
    })
  const draftCount = () => messages.filter(({ type }) => type === 'draft').length
  window.pnDrawingInit('null', false, false, {})
  assert.equal(get('ink').width, 2048)
  assert.equal(get('done').disabled, true)
  assert.equal(
    calls.some(([id, method, x, y]) => id === 'ink' && method === 'scale' && x === 2 && y === 2),
    true
  )
  pointer('pointerdown', 10, 920)
  frame(now)
  assert.equal(get('done').disabled, false)
  now = 1000
  tick()
  assert.equal(draftCount(), 0)
  calls.length = 0
  pointer('pointermove', 20, 940)
  assert.equal(get('ink').height, 3072)
  assert.equal(calls.filter(([, method]) => method === 'drawImage').length, 6)
  assert.equal(
    calls.some(([, method]) => method === 'quadraticCurveTo'),
    false
  )
  frame(now)
  assert.equal(
    calls.some(([id, method]) => id === 'active' && method === 'quadraticCurveTo'),
    true
  )
  now = 5000
  tick()
  assert.equal(draftCount(), 1)
  assert.equal(JSON.parse(messages.at(-1).drawing).strokes[0].points.length, 2)
  pointer('pointermove', 30, 950)
  now = 5500
  tick()
  assert.equal(draftCount(), 1)
  pointer('pointerup', 40, 960)
  tick()
  assert.equal(draftCount(), 2)
  assert.deepEqual(JSON.parse(messages.at(-1).drawing).strokes[0].points.at(-1), paperPoint(40, 960, 0.5, MAX_HEIGHT))
  get('eraser').onclick()
  calls.length = 0
  pointer('pointerdown', 20, 940)
  assert.equal(get('done').disabled, true)
  frame(now)
  assert.equal(
    calls.some(([id, method]) => id === 'ink' && method === 'clip'),
    true
  )
  assert.equal(
    calls.some(([id, method, , , w, h]) => id === 'ink' && method === 'rect' && w < 1024 && h < 1536),
    true
  )
  pointer('pointerup', 20, 940)
  get('undo').onclick()
  assert.equal(get('done').disabled, false)
  get('redo').onclick()
  assert.equal(get('done').disabled, true)
  window.pnDrawingCancel()
  assert.equal(draftCount(), 3)
  assert.deepEqual(JSON.parse(messages.at(-2).drawing).strokes, [])
  assert.equal(messages.at(-1).type, 'cancel')
})

test('reopen and close prompts can keep or discard a draft for a different drawing', () => {
  const files = new Map()
  let alert
  let closed = 0
  let attachmentRequests = 0
  const props = {
    spaceId: 'space',
    noteId: 'note',
    target: { hash: 'b'.repeat(64), anchor: '' },
    close: () => closed++
  }
  const key = drawingRecoveryKey(props.spaceId, props.noteId)
  const first = memoryFile()
  const second = memoryFile()
  files.set(key + '-0.json', first)
  files.set(key + '-1.json', second)
  const saved = createDrawingRecovery(first, second)
  const target = { hash: 'a'.repeat(64), anchor: '' }
  const makeModal = () =>
    component('../src/drawing/DrawingModal.tsx', {
      'react-native': {
        Alert: {
          alert: (...args) => {
            alert = args
          }
        },
        ActivityIndicator: 'ActivityIndicator',
        Modal: 'Modal',
        StyleSheet: { create: (styles) => styles },
        Text: 'Text',
        View: 'View'
      },
      'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
      'react-native-webview': { WebView: 'WebView' },
      'expo-file-system': {
        File: function (_path, name) {
          return files.get(name)
        },
        Paths: {}
      },
      b4a: Buffer,
      '../api': {
        call: async () => {
          attachmentRequests++
          return {}
        }
      },
      '../lifecycle': { registerFlush: () => () => {} },
      '../components/NoteActionsSheet': {},
      'lucide-react-native': {},
      '../theme': { useTheme: () => ({ colors: {} }) },
      '../generated/drawingHtml': { default: '', __esModule: true },
      './model': model,
      './attachment': { sameDrawingTarget },
      './png': pngModule,
      './recovery': { createDrawingRecovery, drawingRecoveryKey }
    })
  saved.write(drawing, target)
  let modal = makeModal()
  let tree = modal.render(props)
  modal.effects()
  tree.props.onShow()
  assert.match(alert[1], /different drawing/)
  assert.match(alert[1], /deletes/)
  assert.deepEqual(
    alert[2].map(({ text }) => text),
    ['Start new', 'Cancel', 'Continue']
  )
  alert[2].find(({ text }) => text === 'Continue').onPress()
  tree = modal.render(props)
  modal.effects()
  assert.equal(attachmentRequests, 0)
  const web = find(tree, (node) => node.type === 'WebView')
  web.props.onMessage({ nativeEvent: { data: JSON.stringify({ type: 'cancel', dirty: true }) } })
  assert.deepEqual(
    alert[2].map(({ text }) => text),
    ['Discard', 'Keep editing', 'Close']
  )
  alert[2].find(({ text }) => text === 'Close').onPress()
  assert.equal(closed, 1)
  assert.deepEqual(createDrawingRecovery(first, second).read()?.target, target)
  modal = makeModal()
  modal.render(props).props.onShow()
  alert[2].find(({ text }) => text === 'Start new').onPress()
  modal.render(props)
  modal.effects()
  assert.equal(attachmentRequests, 1)
  assert.equal(createDrawingRecovery(first, second).read(), null)

  saved.write({ ...drawing, strokes: [pen] }, target)
  modal = makeModal()
  modal.render(props).props.onShow()
  alert[2].find(({ text }) => text === 'Continue').onPress()
  const reopened = find(modal.render(props), (node) => node.type === 'WebView')
  reopened.props.onMessage({ nativeEvent: { data: JSON.stringify({ type: 'cancel', dirty: true }) } })
  alert[2].find(({ text }) => text === 'Discard').onPress()
  assert.equal(closed, 2)
  reopened.props.onMessage({
    nativeEvent: { data: JSON.stringify({ type: 'draft', drawing: JSON.stringify(drawing) }) }
  })
  assert.equal(createDrawingRecovery(first, second).read(), null)
})
