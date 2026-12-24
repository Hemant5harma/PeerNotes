import assert from 'node:assert/strict'
import * as ink from '../../../packages/shared/src/ink.ts'
import { test } from 'node:test'
import { sanitizeFileName } from '../src/components/noteinfo/attachmentFileName.ts'
import { compile, component, find, flush, read } from './component-harness.mjs'

const pdfHtml = '<!doctype html><style>@page{margin:18mm}</style><article class="pn-print-doc">Ferries</article>'
const contents = { md: '# Ferries\n\nÉté 🚢\n', txt: 'Ferries\n\nÉté 🚢\n', pdf: pdfHtml }
const hash = 'a'.repeat(64)

function filesFixture() {
  const events = []
  const files = new Map()
  let title = 'Ferries/Été.md'
  let locale = 'en_US_#Latn'
  let missing = 0
  class Directory {
    constructor(parent, name) {
      this.uri = (parent.uri ?? parent) + '/' + name
    }
    get exists() {
      return [...files.keys()].some((uri) => uri.startsWith(this.uri + '/'))
    }
    create(options) {
      assert.deepEqual(options, { intermediates: true })
    }
    delete() {
      events.push(['delete', this.uri])
      for (const uri of files.keys()) {
        if (uri.startsWith(this.uri + '/')) files.delete(uri)
      }
    }
  }
  class File {
    constructor(parent, name) {
      this.uri = name ? parent.uri + '/' + name : parent
    }
    create() {}
    async write(text) {
      files.set(this.uri, Buffer.from(text, 'utf8'))
    }
    async move(destination) {
      await Promise.resolve()
      files.set(destination.uri, files.get(this.uri))
      files.delete(this.uri)
      this.uri = destination.uri
    }
    async base64() {
      return files.get(this.uri).toString('base64')
    }
  }
  const mocks = {
    'react-native': {
      Platform: { OS: 'android' },
      ToastAndroid: { show: (text) => events.push(['toast', text]) },
      I18nManager: { getConstants: () => ({ localeIdentifier: locale }) },
      Alert: { alert: (...args) => events.push(['alert', ...args]) }
    },
    'expo-clipboard': {},
    'expo-file-system': { Directory, File, Paths: { cache: 'file:///cache' } },
    'expo-file-system/legacy': {
      EncodingType: { Base64: 'base64' },
      StorageAccessFramework: {
        requestDirectoryPermissionsAsync: async () => ({ granted: true, directoryUri: 'content://folder' }),
        createFileAsync: async (folder, name, mime) => {
          const extension = { 'application/pdf': '.pdf', 'text/plain': '.txt', 'application/octet-stream': '' }[mime]
          events.push(['saf', name, mime])
          return folder + '/' + name + extension
        }
      },
      writeAsStringAsync: async (uri, bytes, options) => {
        assert.equal(options.encoding, 'base64')
        events.push(['write', uri, Buffer.from(bytes, 'base64').toString()])
      }
    },
    'expo-print': {
      printToFileAsync: async (options) => {
        events.push(['print', options])
        const uri = 'file:///pdf-cache/raw.pdf'
        files.set(uri, Buffer.from('%PDF-1.4'))
        return { uri }
      }
    },
    'expo-sharing': {
      isAvailableAsync: async () => true,
      shareAsync: async (uri, { mimeType }) => events.push(['share', uri, mimeType, files.get(uri)?.toString()])
    },
    '@peernotes/shared/note-info': {},
    '@peernotes/shared/ink': ink,
    './api': {
      call: async (method, params) => {
        if (method === 'notes.get') return { name: title, body: 'Été 🚢' }
        if (method === 'notes.list') return [{ name: ' Other ' }, { name: 'OTHER' }, { name: 'Old', deleted: true }]
        if (method === 'attachments.list') {
          return [{ hash, name: 'Ship', mime: 'image/png', size: 16, thumb: '' }, { deleted: true }]
        }
        assert.equal(method, 'attachment.get')
        assert.deepEqual(params, { spaceId: 'space', hash })
        return { mime: 'image/png', data: 'bytes' }
      }
    },
    './components/NoteExporter': {
      requestNoteExport: async ({ format, name, body, attachments, noteTitles, webImages, loadAttachment }) => {
        assert.equal(name, title)
        assert.equal(body, 'Été 🚢')
        assert.deepEqual(attachments, [{ hash, name: 'Ship', mime: 'image/png', size: 16 }])
        assert.deepEqual(noteTitles, ['Other'])
        assert.equal(webImages, true)
        assert.equal(await loadAttachment(hash), 'data:image/png;base64,bytes')
        assert.equal(await loadAttachment('invalid'), null)
        return { content: contents[format], missing }
      }
    },
    './components/noteinfo/attachmentFileName': { sanitizeFileName },
    './settings': { getSetting: () => true }
  }
  const actions = {}
  new Function('require', 'exports', compile(read('../src/noteActions.ts')))((name) => {
    assert.ok(name in mocks, 'Unexpected module ' + name)
    return mocks[name]
  }, actions)
  return {
    events,
    files,
    export: (format, action = 'share') => actions.exportNoteFile('space', 'note', format, action),
    setLocale: (value) => (locale = value),
    setTitle: (value) => (title = value),
    setMissing: (value) => (missing = value)
  }
}

test('shares exact UTF-8 and PDF bytes with their format, sanitised names, and one retained export', async () => {
  const fixture = filesFixture()
  for (const [format, mime, content] of [
    ['md', 'text/markdown', contents.md],
    ['txt', 'text/plain', contents.txt],
    ['pdf', 'application/pdf', '%PDF-1.4']
  ]) {
    await fixture.export(format)
    const [event, uri, actualMime, bytes] = fixture.events.at(-1)
    assert.equal(event, 'share')
    assert.match(uri, new RegExp('^file:///cache/note-exports/\\d+/Ferries_Été\\.' + format + '$'))
    assert.equal(actualMime, mime)
    assert.equal(bytes, content)
    assert.deepEqual([...fixture.files.keys()], [uri], 'Keep the latest file so its recipient can read it')
  }
  assert.equal(fixture.events.filter(([event]) => event === 'delete').length, 2)
  assert.deepEqual(fixture.events.find(([event]) => event === 'print')[1], { html: pdfHtml, width: 612, height: 792 })

  fixture.setTitle(' ... ')
  fixture.setLocale('en_IN')
  await fixture.export('pdf')
  assert.match(fixture.events.at(-1)[1], /\/Untitled\.pdf$/)
  assert.deepEqual(fixture.events.findLast(([event]) => event === 'print')[1], {
    html: pdfHtml,
    width: 595,
    height: 842
  })
})

test('saves with exactly one extension, including Markdown on providers without a Markdown MIME mapping', async () => {
  const fixture = filesFixture()
  for (const [format, name, mime, content] of [
    ['md', 'Ferries_Été.md', 'application/octet-stream', contents.md],
    ['txt', 'Ferries_Été', 'text/plain', contents.txt],
    ['pdf', 'Ferries_Été', 'application/pdf', '%PDF-1.4']
  ]) {
    await fixture.export(format, 'save')
    assert.deepEqual(fixture.events.slice(-3), [
      ['saf', name, mime],
      ['write', 'content://folder/Ferries_Été.' + format, content],
      ['alert', 'Note saved']
    ])
  }
})

test('warns about missing images before sharing and waits for confirmation', async () => {
  const fixture = filesFixture()
  fixture.setMissing(2)
  const result = fixture.export('md')
  await flush()
  const [event, title, message, buttons] = fixture.events.at(-1)
  assert.deepEqual(
    [event, title, message],
    ['alert', 'Images left out', '2 images are not on this device yet and were left out.']
  )
  assert.ok(fixture.events.every(([event]) => event !== 'share'))
  await assert.rejects(fixture.export('pdf'), /already in progress/)
  buttons.find(({ text }) => text === 'Continue').onPress()
  await result
  assert.equal(fixture.events.at(-1)[0], 'share')
})

test('the idle WebView bridge handles attachment replies, results, failures, timeout and unmount', async () => {
  const timers = []
  const host = component(
    '../src/components/NoteExporter.tsx',
    {
      'react-native': { View: 'View', StyleSheet: { create: (styles) => styles } },
      'react-native-webview': { WebView: 'WebView' },
      '../generated/editorHtml': { __esModule: true, default: '<html />' },
      '../generated/mermaidJs': { __esModule: true, default: `window.__pnReceive('{"type":"mermaid"}')` },
      setTimeout: (callback, ms) => timers.push({ callback, ms })
    },
    'NoteExporter'
  )
  const { requestNoteExport } = host.exports
  assert.equal(host.render(), null)
  const [unmount] = host.effects()
  const input = {
    format: 'pdf',
    name: 'Ferries "Été"',
    body: 'Été',
    attachments: [],
    noteTitles: [],
    webImages: false,
    loadAttachment: async (value) => (value === hash ? 'data:image/png;base64,bytes' : null)
  }
  const connect = () => {
    const props = find(host.render(), (node) => node.type === 'WebView').props
    const messages = []
    props.ref.current = {
      injectJavaScript: (js) => {
        new Function('window', js)({ __pnReceive: (json) => messages.push(JSON.parse(json)) })
      }
    }
    const receive = (type, payload) => props.onMessage({ nativeEvent: { data: JSON.stringify({ type, payload }) } })
    return { props, messages, receive }
  }

  const result = requestNoteExport(input)
  await assert.rejects(requestNoteExport(input), /already in progress/)
  const { messages, receive } = connect()
  assert.deepEqual(messages, [])
  receive('ready')
  receive('ready')
  const [started] = messages
  const { id } = started.payload
  assert.equal(typeof id, 'string')
  const serializableInput = { ...input }
  delete serializableInput.loadAttachment
  assert.deepEqual(messages, [{ type: 'exportNote', payload: { id, ...serializableInput } }])
  receive('exportAttachment', { id: 'other', hash })
  receive('exportAttachment', { id, hash })
  receive('exportAttachment', { id, hash: 'missing' })
  await flush()
  assert.deepEqual(messages.slice(1), [
    { type: 'exportAttachmentData', payload: { id, hash, dataUrl: 'data:image/png;base64,bytes' } },
    { type: 'exportAttachmentData', payload: { id, hash: 'missing', dataUrl: null } }
  ])
  // A note with a diagram asks for Mermaid; without an answer the export would time out.
  receive('loadMermaid')
  await flush()
  assert.deepEqual(messages.slice(3), [{ type: 'mermaid' }])
  receive('exportNoteResult', { id, content: pdfHtml, missing: 1 })
  assert.deepEqual(await result, { content: pdfHtml, missing: 1 })
  assert.equal(host.render(), null)

  const crashed = requestNoteExport(input)
  const crashRejection = assert.rejects(crashed, /exporter stopped/)
  connect().props.onRenderProcessGone()
  await crashRejection
  assert.equal(host.render(), null)

  const bridgeError = requestNoteExport(input)
  const bridgeRejection = assert.rejects(bridgeError, /Renderer failed/)
  const second = connect()
  second.receive('ready')
  second.receive('exportNoteResult', { id: second.messages[0].payload.id, error: 'Renderer failed' })
  await bridgeRejection

  const timedOut = requestNoteExport(input)
  const timeoutRejection = assert.rejects(timedOut, /timed out/)
  assert.equal(timers.at(-1).ms, 60000)
  timers.at(-1).callback()
  await timeoutRejection

  const closing = requestNoteExport(input)
  const closeRejection = assert.rejects(closing, /exporter closed/)
  unmount()
  await closeRejection
  await assert.rejects(requestNoteExport(input), /unavailable/)
})
