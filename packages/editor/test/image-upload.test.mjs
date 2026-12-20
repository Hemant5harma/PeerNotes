import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { deleteCharBackward, deleteCharForward } from '@codemirror/commands'
import { Compartment, EditorState, Transaction } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view'
import { yCollab } from 'y-codemirror.next'
import * as Y from 'yjs'
import { transformSync } from 'esbuild'
import { createBridgeCore } from '../src/bridge.ts'
import { renderMarkdown } from '../src/markdown.ts'
import {
  handlePastedFiles,
  imagePasteAndDrop,
  insertImageFile,
  pendingStatuses,
  readingPhotoCard,
  UPLOAD_ERROR_TEXT
} from '../src/paste.ts'
import { install, uninstall } from './fake-dom.mjs'

const hash = 'a'.repeat(64)
const photo = (name = 'one.png') => ({ name, mime: 'image/png', base64: 'AA==', width: 1, height: 1 })
const attachment = (name = 'one') => `![${name}](attachment:${hash})`
const settle = () => new Promise((resolve) => setImmediate(resolve))

function uploadView(t, { body = '', saved, onInsertImage = async () => hash, readOnly = false } = {}) {
  const ydoc = new Y.Doc()
  const ytext = ydoc.getText('md')
  if (saved) Y.applyUpdate(ydoc, saved)
  else if (body) ytext.insert(0, body)
  const undo = new Y.UndoManager(ytext, { captureTimeout: 0 })
  const editable = new Compartment()
  const imageExtensions = imagePasteAndDrop({ onInsertImage, undoManager: undo })
  const extensions = [
    imageExtensions,
    yCollab(ytext, null, { undoManager: undo }),
    editable.of(EditorState.readOnly.of(readOnly))
  ]
  const plugins = new Map()
  const view = {
    focus() {},
    state: EditorState.create({ doc: ytext.toString(), extensions }),
    get visibleRanges() {
      return [{ from: 0, to: this.state.doc.length }]
    },
    plugin(key) {
      return plugins.get(key) ?? null
    },
    dispatch(spec) {
      const tr = spec instanceof Transaction ? spec : this.state.update(spec)
      this.state = tr.state
      const update = {
        view: this,
        startState: tr.startState,
        state: tr.state,
        transactions: [tr],
        changes: tr.changes,
        docChanged: tr.docChanged,
        selectionSet: Boolean(tr.selection)
      }
      for (const plugin of plugins.values()) plugin.update?.(update)
    }
  }
  Object.setPrototypeOf(view, EditorView.prototype)
  for (const extension of extensions.flat(Infinity)) {
    if (extension instanceof ViewPlugin) plugins.set(extension, extension.create(view))
  }
  const imagePlugin = view.plugin(imageExtensions.find((extension) => extension instanceof ViewPlugin))
  t.after(() => {
    view.destroyed = true
    for (const plugin of plugins.values()) plugin.destroy?.()
    ydoc.destroy()
  })
  return {
    view,
    ytext,
    ydoc,
    undo,
    setReadOnly: (value) => view.dispatch({ effects: editable.reconfigure(EditorState.readOnly.of(value)) }),
    widgets: () => {
      const widgets = []
      for (const cursor = imagePlugin.decorations.iter(); cursor.value; cursor.next())
        widgets.push(cursor.value.spec.widget)
      return widgets
    },
    widget: () => (imagePlugin.decorations ?? Decoration.none).iter().value?.spec.widget
  }
}

function commandHandler(t, view, ydoc) {
  const controller = createBridgeCore({
    editor: {
      view,
      getYDoc: () => ydoc,
      getText: () => view.state.doc.toString(),
      focus() {},
      destroy() {},
      insertImageFile: (file) => insertImageFile(view, file)
    },
    postToHost() {},
    onLocalUpdate() {},
    applyTheme() {},
    setToolbar() {},
    blurActive() {},
    setNoteTitles() {}
  })
  t.after(() => controller.destroy())
  return (file) => controller.handle({ type: 'command', payload: { name: 'insertImage', arg: JSON.stringify(file) } })
}

test('failed upload replaces the uploading widget with a working retry', async (t) => {
  let attempts = 0
  const { view, widget } = uploadView(t, {
    onInsertImage: async () => {
      if (++attempts === 1) throw new Error('offline')
      return hash
    }
  })
  install()
  t.after(uninstall)
  insertImageFile(view, photo())
  const uploading = widget()
  assert.equal(uploading.toDOM(view).textContent, 'Adding photo…')
  await settle()
  const failed = widget()
  assert.equal(uploading.eq(failed), false)
  const retry = failed.toDOM(view)
  assert.equal(retry.textContent, UPLOAD_ERROR_TEXT)
  retry.listeners.click[0]({ preventDefault() {}, stopPropagation() {} })
  await settle()
  assert.equal(view.state.doc.toString(), attachment())
})

test('picked photo cards show thumbnails, announce batch progress, and offer Retry and Remove', async (t) => {
  const attempts = []
  const { view, ydoc, widgets } = uploadView(t, {
    onInsertImage: async ({ name }) => {
      attempts.push(name)
      if (attempts.filter((attempt) => attempt === name).length === 1) throw new Error('offline')
      return hash
    }
  })
  install()
  t.after(uninstall)
  const sendImage = commandHandler(t, view, ydoc)
  sendImage({ ...photo(), photoIndex: 1, photoCount: 2 })
  sendImage({ ...photo('two.png'), photoIndex: 2, photoCount: 2 })
  const card = widgets()[1].toDOM(view)
  assert.equal(card.querySelector('img').src, 'data:image/png;base64,AA==')
  const progress = card.querySelector('progress')
  assert.equal(card.querySelector('span').textContent, 'Adding photo 2 of 2…')
  assert.equal(progress.getAttribute('aria-label'), 'Adding photo 2 of 2…')
  assert.equal(progress.getAttribute('value') ?? null, null)
  const html = renderMarkdown(view.state.doc.toString(), {
    mobileReading: true,
    pendingImageStatuses: pendingStatuses(view.state)
  }).html
  const secondId = [...html.matchAll(/data-pn-active-upload="([^"]+)"/g)][1][1]
  assert.equal(readingPhotoCard(view, secondId, () => {}).querySelector('img').src, card.querySelector('img').src)
  await settle()
  const click = (button) => button.listeners.click[0]({ preventDefault() {}, stopPropagation() {} })
  const [first, second] = widgets().map((widget) => widget.toDOM(view))
  assert.equal(second.querySelector('img').src, 'data:image/png;base64,AA==')
  const [retry] = first.children.filter((child) => child.tagName === 'BUTTON')
  const [, remove] = second.children.filter((child) => child.tagName === 'BUTTON')
  assert.equal(retry.textContent, 'Retry')
  assert.equal(remove.textContent, 'Remove')
  assert.equal(retry.getAttribute('aria-label'), 'Retry photo 1 of 2')
  assert.equal(remove.getAttribute('aria-label'), 'Remove photo 2 of 2')
  click(remove)
  click(retry)
  await settle()
  assert.equal(view.state.doc.toString(), attachment())
  assert.deepEqual(attempts, ['one.png', 'two.png', 'one.png'])
})

test('retry rereads a pasted image when the first decode fails', async (t) => {
  const { view, widget } = uploadView(t)
  install()
  t.after(uninstall)
  let attempts = 0
  await handlePastedFiles(view, [new File([], 'one.png')], undefined, async () => {
    if (++attempts === 1) throw new Error('decode failed')
    return photo()
  })
  const retry = widget().toDOM(view)
  retry.listeners.click[0]({ preventDefault() {}, stopPropagation() {} })
  await settle()
  assert.equal(view.state.doc.toString(), attachment())
})

test('a reopened upload renders a removable chip instead of a broken image', async (t) => {
  let finish
  const live = uploadView(t, { onInsertImage: () => new Promise((resolve) => (finish = resolve)) })
  insertImageFile(live.view, photo())
  await settle()
  const saved = Y.encodeStateAsUpdate(live.ydoc)
  const reopened = uploadView(t, { saved })
  const html = renderMarkdown(reopened.ytext.toString(), { editablePendingImages: true }).html
  assert.match(html, /Image didn&#39;t finish uploading · Remove/)
  assert.doesNotMatch(html, /<img/)
  install()
  t.after(uninstall)
  const click = (chip) => chip.listeners.click[0]({ preventDefault() {}, stopPropagation() {} })
  click(reopened.widget().toDOM(reopened.view))
  assert.equal(reopened.ytext.toString(), '')

  const synced = uploadView(t, { saved })
  const staleChip = synced.widget().toDOM(synced.view)
  finish(hash)
  await settle()
  Y.applyUpdate(synced.ydoc, Y.encodeStateAsUpdate(live.ydoc))
  click(staleChip)
  assert.equal(synced.ytext.toString(), attachment())
})

const shellScript = transformSync(readFileSync(new URL('../src/shell.ts', import.meta.url), 'utf8'), {
  loader: 'ts',
  format: 'cjs'
}).code

function shell(t) {
  const messages = []
  const window = { addEventListener() {} }
  let upload
  const timers = new Set()
  t.after(() => timers.forEach(clearTimeout))
  runInNewContext(shellScript, {
    require: () => ({
      createBridge: ({ onMessage }) => ({
        post: (msg) => messages.push(msg),
        receive: (json) => onMessage(JSON.parse(json))
      }),
      createNoteExportHandler: () => () => false,
      mountEditorBridge: ({ onInsertImage }) => {
        upload = onInsertImage
        return { handle() {} }
      },
      shellCallbacks: () => ({})
    }),
    document: { readyState: 'complete', getElementById: () => ({}), addEventListener() {} },
    window,
    crypto: globalThis.crypto,
    setTimeout(...args) {
      const timer = setTimeout(...args)
      timers.add(timer)
      return timer
    },
    clearTimeout
  })
  return {
    upload,
    id: () => messages.at(-1).payload.reqId,
    reply: (reqId, hash) => window.__pnReceive(JSON.stringify({ type: 'insertImageResult', payload: { reqId, hash } }))
  }
}

test('a late upload reply from before a WebView reload is ignored', async (t) => {
  const old = shell(t)
  const oldUpload = old.upload(photo())
  const fresh = shell(t)
  const freshUpload = fresh.upload(photo())
  fresh.reply(old.id(), 'old image')
  fresh.reply(fresh.id(), hash)
  old.reply(old.id(), 'old image')
  assert.equal(await oldUpload, 'old image')
  assert.equal(await freshUpload, hash)
})

test('picked photos are inserted in selection order with the caret after the last', async (t) => {
  const finish = new Map()
  const { view, ydoc } = uploadView(t, {
    onInsertImage: (file) => new Promise((resolve) => finish.set(file.name, resolve))
  })
  const sendImage = commandHandler(t, view, ydoc)
  sendImage(photo())
  sendImage(photo('two.png'))
  await settle()
  finish.get('two.png')(hash)
  await settle()
  finish.get('one.png')(hash)
  await settle()
  assert.equal(view.state.doc.toString(), `${attachment()}\n${attachment('two')}`)
  assert.equal(view.state.selection.main.head, view.state.doc.length)
})

test('a read-only editor ignores a picked image and a decoded paste', async (t) => {
  const { view, ydoc, setReadOnly } = uploadView(t, { readOnly: true })
  commandHandler(t, view, ydoc)(photo())
  assert.equal(view.state.doc.toString(), '')
  setReadOnly(false)
  let decode
  const paste = handlePastedFiles(
    view,
    [new File([], 'one.png')],
    undefined,
    () => new Promise((resolve) => (decode = resolve))
  )
  setReadOnly(true)
  decode(photo())
  await paste
  assert.equal(view.state.doc.toString(), '')
})

test('an upload that finishes in a read-only editor cannot insert an attachment', async (t) => {
  let finish
  const { view, setReadOnly } = uploadView(t, { onInsertImage: () => new Promise((resolve) => (finish = resolve)) })
  insertImageFile(view, photo())
  await settle()
  const pending = view.state.doc.toString()
  setReadOnly(true)
  finish(hash)
  await settle()
  assert.equal(view.state.doc.toString(), pending)
})

test('one Yjs undo after a slow upload removes the entire image', async (t) => {
  let finish
  const { view, ytext, undo } = uploadView(t, {
    body: 'BeforeAfter',
    onInsertImage: () => new Promise((resolve) => (finish = resolve))
  })
  view.dispatch({ selection: { anchor: 6 } })
  insertImageFile(view, photo())
  await settle()
  undo.stopCapturing()
  finish(hash)
  await settle()
  assert.equal(ytext.toString(), `Before\n${attachment()}\nAfter`)
  undo.undo()
  assert.equal(ytext.toString(), 'BeforeAfter')
  undo.redo()
  assert.equal(ytext.toString(), `Before\n${attachment()}\nAfter`)
})

for (const [key, del] of [
  ['Backspace', deleteCharBackward],
  ['Delete', deleteCharForward]
]) {
  test(`${key} removes the whole marker and cancels its upload`, async (t) => {
    let finish
    const { view, ytext } = uploadView(t, { onInsertImage: () => new Promise((resolve) => (finish = resolve)) })
    insertImageFile(view, photo())
    await settle()
    view.dispatch({ selection: { anchor: key === 'Backspace' ? view.state.doc.length : 0 } })
    del(view)
    assert.equal(ytext.toString(), '')
    assert.equal(pendingStatuses(view.state).size, 0)
    finish(hash)
    await settle()
    assert.equal(ytext.toString(), '')
  })
}

test('a delayed paste uses the original caret mapped through edits', async (t) => {
  const { view, ytext } = uploadView(t, { body: 'BeforeAfter' })
  view.dispatch({ selection: { anchor: 6 } })
  let decode
  const paste = handlePastedFiles(
    view,
    [new File([], 'one.png')],
    undefined,
    () => new Promise((resolve) => (decode = resolve))
  )
  view.dispatch({ changes: { from: 0, insert: 'A ' }, selection: { anchor: 0 } })
  decode(photo())
  await paste
  await settle()
  assert.equal(ytext.toString(), `A Before\n${attachment()}\nAfter`)
})
