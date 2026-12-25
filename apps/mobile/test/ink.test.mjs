import test from 'node:test'
import assert from 'node:assert/strict'
import { InkBook, INK_HEADER, inkSvg, parseInkLine, papers } from '@peernotes/shared/ink'
import { InkSession, canvasSnapshot } from '../src/ink/session.ts'
import { component, find, flush, text } from './component-harness.mjs'

const pen = (id, page = 'first') => ({
  kind: 'draw',
  id,
  page,
  marker: false,
  width: 4,
  color: 0,
  points: [60, 40, 20, 100, 80, 90]
})
const content = (...ops) => INK_HEADER + ops.map((a) => JSON.stringify(a) + '\n').join('')
test('live handwriting is opt-in and a slow preview never queues up or delays the pen lift', async () => {
  const calls = []
  let rejectPreview
  const screen = component('../src/ink/Handwriting.tsx', {
    'react-native': {
      useWindowDimensions: () => ({ width: 400 }),
      StyleSheet: { create: (styles) => styles },
      Pressable: 'Pressable'
    },
    'react-native-safe-area-context': {},
    'lucide-react-native': {},
    'expo-print': {},
    'expo-sharing': {},
    'expo-file-system': { File: class {}, Paths: {} },
    expo: {
      requireNativeView: () => 'InkView',
      requireNativeModule: () => ({ fingerMode: () => false, rightRail: () => false })
    },
    '../labels': { userMessage: String },
    '../ai/PageTranscription': { PageTranscription: 'PageTranscription' },
    '../theme': { useTheme: () => ({ colors: {} }) },
    '../nav': { useBeforePop() {}, useBackHandler() {} },
    '../lifecycle': {},
    '../editor/recovery': {
      editorRecoveryKey: () => 'test',
      createEditorRecovery: () => ({ read: () => ({ updates: [] }), write() {} })
    },
    './session': { InkSession, canvasSnapshot },
    '../api': {
      call: async (method, params) => {
        calls.push({ method, params })
        if (method === 'notes.inkPreview')
          return new Promise((_, reject) => {
            rejectPreview = reject
          })
      }
    }
  })
  const render = () => screen.render({ spaceId: 'space', noteId: 'note', body: INK_HEADER, writable: true })
  const canvas = () => find(render(), (node) => node.type === 'InkView').props
  const event = { nativeEvent: { json: JSON.stringify(pen('mark')) } }
  assert.equal(JSON.parse(canvas().tools).livePreview, false)
  canvas().onPreview(event)
  assert.equal(calls.length, 0)
  find(render(), (node) => node.props.label === 'Note options').props.onPress()
  const toggle = () =>
    find(render(), (node) => node.type === 'Pressable' && text(node) === 'Live handwriting preview').props.onPress()
  toggle()
  const view = canvas()
  assert.ok(JSON.parse(view.tools).livePreview)
  view.onPreview(event)
  view.onPreview(event)
  view.onAction(event)
  assert.deepEqual(
    calls.map((c) => c.method),
    ['notes.inkPreview', 'notes.inkAppend']
  )
  assert.equal(JSON.parse(calls[1].params.line).id, 'mark')
  rejectPreview(Error('offline'))
  await flush()
  canvas().onPreview(event)
  assert.equal(calls.length, 3)
  toggle()
  assert.equal(JSON.parse(canvas().tools).livePreview, false)
  rejectPreview(Error('offline'))
  await flush()
})

test('scrolling across 100 pages keeps a bounded native window without losing offscreen strokes', () => {
  const book = new InkBook()
  for (let i = 1; i < 100; i++) {
    const page = String(i)
    book.add({ kind: 'page', id: page, page, paper: 'plain' })
    book.add(pen('s' + i, page))
  }
  for (const page of ['1', '48', '99', '1']) {
    const { pages } = JSON.parse(canvasSnapshot(book, page, 1))
    assert.equal(pages.length, 100)
    assert.ok(pages.filter((p) => p.strokes.length).length <= 5)
    assert.equal(pages[Number(page)].strokes[0].id, 's' + page)
  }
})
test('paper switching retains coordinates, plain paper contains no guides', () => {
  const book = new InkBook(content(pen('a')))
  assert.equal(book.visible[0].paper, 'plain')
  for (const paper of [...papers, 'plain']) {
    book.add({ id: paper + book.visible[0].paper, page: 'first', kind: 'paper', paper })
    const p = book.visible[0]
    assert.equal(p.paper, paper)
    assert.equal(inkSvg(p).includes('#D3DFEB'), paper !== 'plain')
    assert.deepEqual(p.strokes.get('a').points, pen('a').points)
  }
})
test('ink replay: seen-only erasure, duplicate delivery, remote ink and undo', () => {
  const a = pen('a')
  const b = pen('b')
  const move = { kind: 'move', page: 'first', ids: ['a'], id: 'm', scale: 1, dx: 2, dy: 2 }
  const erase = { kind: 'erase', page: 'first', ids: ['a'], id: 'e' }
  for (const ops of [
    [a, b, move, erase],
    [a, erase, move, b]
  ]) {
    const book = new InkBook(content(...ops, b))
    assert.deepEqual([...book.visible[0].strokes.keys()], ['b'])
    book.add({ kind: 'toggle', page: 'first', id: 'u', target: 'e', enabled: false })
    assert.deepEqual(book.visible[0].strokes.get('a').points, [68, 48, 20, 108, 88, 90])
    assert.ok(book.visible[0].strokes.has('b'))
    book.add({ kind: 'toggle', page: 'first', id: 'r', target: 'e', enabled: true })
    assert.deepEqual([...book.visible[0].strokes.keys()], ['b'])
  }
})
test('a removed or reordered page retains concurrent strokes and paper', () => {
  const book = new InkBook(
    content(
      { kind: 'page', id: 'two', page: 'two', paper: 'grid' },
      { kind: 'remove', id: 'd', page: 'two' },
      pen('a', 'two')
    )
  )
  assert.equal(book.visible.length, 1)
  book.add({ kind: 'restore', id: 'r', page: 'two' })
  book.add({ kind: 'order', id: 'o', page: 'two', before: 'first' })
  assert.equal(book.visible[0].paper, 'grid')
  assert.ok(book.visible[0].strokes.has('a'))
})
test('reject unbounded, invalid, or nonnumeric ink', () => {
  for (const value of [
    { points: [0, 0] },
    { points: [0, 6000, 0] },
    { points: [0, 0, 101] },
    { width: -1 },
    { color: 'javascript' },
    { id: '<svg>' }
  ]) {
    assert.equal(parseInkLine(JSON.stringify({ ...pen('a'), ...value })), null)
  }
  assert.throws(() => new InkBook(INK_HEADER + 'bad data'))
})
test('save error retains pending ink, retry and recovery preserve the original stroke ID', async () => {
  let offline = true
  let checkpoint = []
  const writes = []
  const io = {
    read: async () => content(pen('remote')),
    change() {},
    checkpoint: (lines) => {
      checkpoint = lines
    },
    append: async (line) => {
      if (offline) throw new Error('Disk full')
      writes.push(JSON.parse(line))
    }
  }
  const s = new InkSession(INK_HEADER, [], io)
  s.apply(pen('a'))
  assert.equal(await s.flush(), false)
  assert.equal(checkpoint.length, 1)
  const reopened = new InkSession(INK_HEADER, checkpoint, io)
  await reopened.refresh()
  assert.deepEqual([...reopened.book.visible[0].strokes.keys()], ['remote', 'a'])
  offline = false
  assert.equal(await reopened.flush(), true)
  assert.deepEqual(writes, [pen('a')])
  assert.equal(checkpoint.length, 0)
})
test('a stale read cannot overwrite an acknowledged pen lift', async () => {
  const gate = Promise.withResolvers()
  let body = INK_HEADER
  let calls = 0
  const s = new InkSession(body, [], {
    change() {},
    checkpoint() {},
    append: async (line) => {
      body += line + '\n'
    },
    read: async () => (++calls === 1 ? gate.promise : body)
  })
  const refresh = s.refresh()
  s.apply(pen('a'))
  await s.flush()
  gate.resolve(INK_HEADER)
  await refresh
  assert.ok(s.book.visible[0].strokes.has('a'))
})
test('live tail, reordered peer records and history restore yield the same page as reopening', async () => {
  let body = content(pen('local'))
  const session = new InkSession(body, [], {
    change() {},
    checkpoint() {},
    read: async () => body,
    append: async () => {}
  })
  const original = session.book
  body = content(pen('local'), pen('peer'))
  await session.refresh()
  assert.equal(session.book, original)
  assert.deepEqual(session.book.visible, new InkBook(body).visible)
  body = content(pen('earlier'), pen('local'), pen('peer'))
  await session.refresh()
  assert.deepEqual(session.book.visible, new InkBook(body).visible)
  body = content(pen('local'))
  await session.refresh()
  assert.deepEqual(session.book.visible, new InkBook(body).visible)
  body += 'unknown-format\n'
  await session.refresh()
  assert.ok(session.locked)
  assert.deepEqual([...session.book.visible[0].strokes.keys()], ['local'])
  body = content(pen('local'), pen('new'))
  await session.refresh()
  assert.equal(session.locked, false)
  assert.deepEqual(session.book.visible, new InkBook(body).visible)
})
test('many pen lifts batch within the live frame limit and recover as complete actions', async () => {
  const batches = []
  const session = new InkSession(INK_HEADER, [], {
    change() {},
    checkpoint() {},
    read: async () => INK_HEADER,
    append: async (batch) => {
      batches.push(batch)
    }
  })
  const marks = Array.from({ length: 400 }, (_, i) => pen(String(i)))
  session.applyMany(marks)
  assert.ok(await session.flush())
  assert.ok(batches.length < 5)
  assert.ok(batches.every((batch) => batch.length <= 48000))
  assert.deepEqual(batches.join('\n').split('\n').map(parseInkLine), marks)
})
