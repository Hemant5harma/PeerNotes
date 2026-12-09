// Regression test: attachment images render in Live mode:
// attachment images must be visible in Live mode. Builds the image widgets'
// DOM in plain Node with test/fake-dom.mjs and checks the structure the
// browser would render: one <img> inside the wrapper, then the resize handles.
// Before the fix, AttachmentImageWidget.toDOM created the <img> but never
// appended it, so Live mode showed an empty box (handles only).

import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import { fakeDocument, install, uninstall } from './fake-dom.mjs'
import { Editor } from '../src/editor.ts'
import {
  AttachmentImageWidget,
  AttachmentResolverPlugin,
  CheckboxWidget,
  IMAGE_HANDLE_DIRECTIONS,
  ImageWidget,
  attachmentCacheField,
  buildPreview,
  livePreview
} from '../src/live-preview.ts'

const HASH = 'b'.repeat(64)
const URL1 = 'data:image/png;base64,AAAA'
const URL2 = 'data:image/png;base64,BBBB'

// A view whose attachment cache is filled the real way: the resolver plugin
// looks the hash up and dispatches the cache effect.
async function viewWithCache(cached, doc = `![pic](attachment:${HASH})`) {
  let state = EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage }),
      livePreview({
        resolveAttachment: async () => cached,
        resolveAttachmentName: (name) => (name === 'pic.png' ? { hash: HASH, name, mime: 'image/png' } : undefined)
      })
    ]
  })
  ensureSyntaxTree(state, state.doc.length, 5000)
  state = state.update({}).state
  const view = {
    destroyed: false,
    get state() {
      return state
    },
    dom: { isConnected: true, dispatchEvent() {} },
    visibleRanges: [{ from: 0, to: state.doc.length }],
    dispatch(spec) {
      state = state.update(spec).state
    }
  }
  new AttachmentResolverPlugin().update({ state, view })
  await new Promise((resolve) => setTimeout(resolve, 0))
  return view
}

const tags = (el) => el.childNodes.map((c) => c.tagName)
const handleCount = (el) => el.childNodes.filter((c) => c.classList.contains('peernotes-img-handle')).length

install()
try {
  const host = fakeDocument.createElement('div')
  host.className = 'pn-mobile-editor'
  const view = {
    dom: { parentElement: host },
    state: EditorState.create({ doc: '- [ ] Tickets' }),
    posAtDOM(el) {
      assert.equal(el, wrapper, 'the hit area maps to the widget source')
      return 0
    },
    dispatch(spec) {
      this.state = this.state.update(spec).state
    }
  }
  const wrapper = new CheckboxWidget(false, 2).toDOM(view)
  assert.equal(wrapper.className, 'peernotes-checkbox-target')
  assert.equal(wrapper.getAttribute('role'), 'checkbox')
  assert.equal(wrapper.getAttribute('aria-checked'), 'false')
  assert.equal(wrapper.getAttribute('aria-label'), 'Mark task complete')
  assert.equal(wrapper.tabIndex, 0)
  assert.equal(wrapper.children[0].className, 'peernotes-checkbox')
  assert.equal(wrapper.children[0].getAttribute('aria-hidden'), 'true')
  assert.equal(wrapper.children[0].listeners.click, undefined, 'a box tap only bubbles to the wrapper handler')
  wrapper.click = () => wrapper.listeners.click[0]({ preventDefault() {} })
  wrapper.click()
  assert.equal(view.state.doc.toString(), '- [x] Tickets')
  wrapper.listeners.keydown[0]({ key: ' ', preventDefault() {}, stopPropagation() {} })
  assert.equal(view.state.doc.toString(), '- [ ] Tickets')

  view.state = EditorState.create({ doc: '- [ ] Tickets', extensions: EditorState.readOnly.of(true) })
  wrapper.click()
  assert.equal(view.state.doc.toString(), '- [ ] Tickets')
  host.className = ''
  const desktop = new CheckboxWidget(false, 2).toDOM(view)
  assert.equal(desktop.className, 'peernotes-checkbox')
  // Regression: a desktop viewer's click must not tick a read-only task.
  desktop.listeners.click[0]({ preventDefault() {} })
  assert.equal(view.state.doc.toString(), '- [ ] Tickets', 'desktop read-only checkbox does not toggle')

  // Regression: a read-only image cannot be drag-resized.
  const imageView = { state: view.state, dom: { dispatchEvent() {} } }
  const image = new ImageWidget('https://example.com/a.png', 'web').toDOM(imageView)
  const handle = image.querySelector('.peernotes-img-handle')
  const down = (shiftKey = false) =>
    image.listeners.pointerdown[0]({
      target: { closest: () => handle },
      pointerId: 1,
      clientX: 0,
      clientY: 0,
      shiftKey,
      preventDefault() {},
      stopPropagation() {}
    })
  handle.hasPointerCapture = () => true
  image.querySelector('img').getBoundingClientRect = () => ({ width: 100, height: 50 })
  down()
  assert.ok(!image.classList.contains('resizing'), 'read-only drag does not start')
  imageView.state = EditorState.create({ doc: '- [ ] Tickets' })
  down()
  assert.ok(image.classList.contains('resizing'), 'editable drag still starts')
} finally {
  uninstall()
}

function readingEditor(resolveAttachment) {
  // Use the actual refresh and resolution methods without a layout-dependent EditorView.
  const pane = fakeDocument.createElement('div')
  const querySelectorAll = pane.querySelectorAll.bind(pane)
  let scans = 0
  pane.querySelectorAll = (selector) => {
    if (selector === '.peernotes-attachment-placeholder') scans++
    return querySelectorAll(selector)
  }
  const editor = Object.assign(Object.create(Editor.prototype), {
    mode: 'reading',
    readingEl: pane,
    readingPending: new Set(),
    readingPlaceholders: new Map(),
    readingTimers: new Map(),
    resolveAttachment,
    view: { dispatch() {} }
  })
  const addPlaceholder = (hash = HASH) => {
    const span = fakeDocument.createElement('span')
    span.className = 'peernotes-attachment-placeholder'
    span.dataset.peernotesAttachment = hash
    Object.defineProperty(span, 'isConnected', { get: () => span.parentNode === pane })
    span.replaceWith = (img) => {
      pane.childNodes[pane.childNodes.indexOf(span)] = img
      img.parentNode = pane
      span.parentNode = null
    }
    return pane.appendChild(span)
  }
  return { editor, pane, addPlaceholder, scans: () => scans }
}

const failures = []
async function check(name, fn) {
  try {
    await fn()
    console.log('ok   ' + name)
  } catch (err) {
    failures.push(name)
    console.log('FAIL ' + name + '\n     ' + err.message.split('\n')[0])
  }
}

install()
try {
  const emptyView = await viewWithCache(null)
  const cachedView = await viewWithCache(URL1)
  assert.equal(
    cachedView.state.field(attachmentCacheField).get(HASH)?.url,
    URL1,
    'sanity: the resolver filled the cache'
  )

  await check('Live wiki image embeds load their attachment data at the requested size', async () => {
    const view = await viewWithCache(URL1, '![[pic.png|80x40]]')
    const { decorations } = buildPreview({ ...view, hasFocus: false })
    let markup
    decorations.between(0, view.state.doc.length, (_from, _to, decoration) => {
      if (decoration.spec.widget?.markup) markup = decoration.spec.widget.markup
    })
    assert.match(markup, /<img src="data:image\/png;base64,AAAA" alt="pic\.png"/)
    assert.match(markup, /width:80px;.*aspect-ratio:80\/40/)
  })

  await check('(a) resolved attachment: wrapper holds one <img> then the 8 handles', () => {
    const dom = new AttachmentImageWidget(HASH, 'pic', URL1).toDOM(emptyView)
    assert.ok(dom.classList.contains('peernotes-img-wrap'))
    assert.ok(!dom.classList.contains('peernotes-attachment-placeholder'))
    const imgs = dom.querySelectorAll('img')
    assert.equal(imgs.length, 1, 'exactly one <img> in the wrapper')
    assert.equal(dom.childNodes[0], imgs[0], 'the <img> comes before the handles')
    assert.ok(imgs[0].classList.contains('peernotes-attachment-image'))
    assert.equal(imgs[0].src, URL1)
    assert.equal(imgs[0].alt, 'pic')
    assert.equal(handleCount(dom), IMAGE_HANDLE_DIRECTIONS.length)
  })

  await check('Live attachment images expose a named button and send it as the viewer trigger', () => {
    const events = []
    const view = { ...emptyView, dom: { dispatchEvent: (event) => events.push(event) } }
    const button = new AttachmentImageWidget(HASH, 'diagram', URL1).toDOM(view)
    assert.equal(button.tagName, 'BUTTON')
    assert.equal(button.getAttribute('type'), 'button')
    assert.equal(button.getAttribute('aria-label'), 'Open image: diagram')
    const previousElement = globalThis.Element
    globalThis.Element = button.constructor
    try {
      button.listeners.click[0]({ target: button, preventDefault() {} })
    } finally {
      if (previousElement === undefined) delete globalThis.Element
      else globalThis.Element = previousElement
    }
    assert.equal(events[0].type, 'peernotes:open-image')
    assert.equal(events[0].detail.trigger, button)
  })

  await check('(b) URL only from the attachment cache still renders the <img>', () => {
    const dom = new AttachmentImageWidget(HASH, 'pic', null).toDOM(cachedView)
    const img = dom.querySelector('img')
    assert.ok(img, 'an <img> is rendered from the cached URL')
    assert.equal(img.src, URL1)
  })

  await check('(c) missing attachment: placeholder text, no <img>', () => {
    const dom = new AttachmentImageWidget(HASH, 'pic', null).toDOM(emptyView)
    assert.ok(dom.classList.contains('peernotes-attachment-placeholder'))
    assert.equal(dom.querySelector('img'), null)
    assert.ok(dom.textContent.includes('Image not available yet'))
    assert.equal(handleCount(dom), IMAGE_HANDLE_DIRECTIONS.length)
  })

  await check('(d) updateDOM reuses the resolved node and updates src', () => {
    const dom = new AttachmentImageWidget(HASH, 'pic', URL1).toDOM(emptyView)
    const reused = new AttachmentImageWidget(HASH, 'pic', URL2).updateDOM(dom, emptyView)
    assert.equal(reused, true, 'the existing node is reused')
    assert.equal(dom.querySelector('img').src, URL2)
  })

  await check('(e) a sized alt sets the image width', () => {
    const dom = new AttachmentImageWidget(HASH, 'pic|200', URL1).toDOM(emptyView)
    const img = dom.querySelector('img')
    assert.ok(img, 'an <img> is rendered')
    assert.equal(img.style.width, '200px')
    assert.equal(img.alt, 'pic')
  })

  await check('(f) web image widget: one <img> before its handles', () => {
    const dom = new ImageWidget('https://example.com/a.png', 'web').toDOM(emptyView)
    assert.deepEqual(tags(dom).slice(0, 2), ['IMG', 'SPAN'])
    assert.equal(dom.querySelectorAll('img').length, 1)
    assert.ok(dom.childNodes[0].classList.contains('peernotes-image'))
    assert.equal(handleCount(dom), IMAGE_HANDLE_DIRECTIONS.length)
  })

  await check('An inline preview distinguishes adjacent occurrences at a shared boundary', () => {
    const first = '![first](attachment:' + HASH + ')'
    const second = '![second](attachment:' + HASH + ')'
    const events = []
    const state = EditorState.create({
      doc: first + second,
      extensions: [markdown({ base: markdownLanguage }), livePreview()]
    })
    ensureSyntaxTree(state, state.doc.length, 5000)
    const view = {
      state,
      dom: { dispatchEvent: (event) => events.push(event) },
      posAtDOM: () => first.length
    }
    const preview = new AttachmentImageWidget(HASH, 'first', URL1, 'end').toDOM(view)
    const previousElement = globalThis.Element
    globalThis.Element = preview.constructor
    try {
      preview.listeners.contextmenu[0]({ target: preview, preventDefault() {} })
    } finally {
      if (previousElement === undefined) delete globalThis.Element
      else globalThis.Element = previousElement
    }
    assert.equal(events[0].detail.pos, first.length, 'resize keeps the widget position')
    assert.equal(events[0].detail.removePos, 0, 'remove receives the selected Markdown occurrence')
  })

  await check('Desktop Reading: scrollToLine scrolls the block holding the line', () => {
    const { editor, pane } = readingEditor(async () => null)
    const scrolled = []
    const blocks = [1, 4, 9].map((line) => {
      const el = fakeDocument.createElement('p')
      el.dataset.pnLine = String(line)
      el.scrollIntoView = () => scrolled.push(line)
      return pane.appendChild(el)
    })
    pane.querySelectorAll = (selector) => (selector === '[data-pn-line]' ? blocks : [])
    let dispatched = false
    Object.assign(editor, { mobile: false, view: { dispatch: () => (dispatched = true) } })
    editor.scrollToLine(6)
    assert.deepEqual(scrolled, [4], 'the block starting at or before line 6')
    assert.equal(dispatched, false, 'the hidden editor is not moved')
  })

  await check('Restoring a Reading position reports the outline after revealing the active find match', () => {
    const { editor, pane } = readingEditor(async () => null)
    const lines = []
    const heading = fakeDocument.createElement('h2')
    heading.dataset.pnLine = '3'
    heading.getBoundingClientRect = () => ({ top: 120 - pane.scrollTop, bottom: 140 - pane.scrollTop })
    pane.scrollTop = 0
    pane.getBoundingClientRect = () => ({ top: 0, bottom: 100 })
    pane.querySelectorAll = () => [heading]
    Object.assign(editor, {
      positionRestore: 0,
      view: {
        dom: { ownerDocument: { defaultView: null } },
        state: EditorState.create({ doc: '# Start\n\n## Match' }),
        dispatch() {}
      },
      noteFind: {
        refresh(reveal) {
          assert.equal(reveal, true)
          pane.scrollTop = 110
        }
      },
      onOutlinePositionChange: (line) => lines.push(line)
    })

    editor.restorePosition({ line: 1, anchor: 0, head: 0 }, { revealFind: true })
    assert.deepEqual(lines, [3])
    assert.equal(editor.readingOutlineTop, 110)
  })

  await check('Reading refresh skips already resolved images', async () => {
    let reads = 0
    const { editor, pane, addPlaceholder } = readingEditor(async () => {
      reads++
      return URL1
    })
    addPlaceholder()
    editor.indexReadingPlaceholders()
    editor.refreshAttachments()
    await Promise.resolve()
    const img = pane.querySelector('img')
    assert.equal(img.src, URL1)
    assert.equal(img.parentElement.tagName, 'BUTTON')
    assert.equal(img.parentElement.getAttribute('aria-label'), 'Open image')
    assert.equal(img.parentElement.dataset.peernotesAttachment, HASH)

    editor.refreshAttachments()
    await Promise.resolve()
    assert.equal(reads, 1, 'a refresh makes no new reads for the displayed image')
    assert.equal(pane.querySelector('img'), img)
  })

  await check('Reading shares pending reads and fills the current placeholders', async () => {
    const requests = []
    const otherHash = 'c'.repeat(64)
    const { editor, pane, addPlaceholder, scans } = readingEditor(
      (hash) => new Promise((resolve) => requests.push({ hash, resolve }))
    )
    const old = addPlaceholder()
    editor.indexReadingPlaceholders()
    editor.refreshAttachments()
    pane.removeChild(old)
    addPlaceholder()
    addPlaceholder().dataset.w = '200'
    addPlaceholder(otherHash)
    editor.indexReadingPlaceholders()
    editor.refreshAttachments()
    editor.refreshAttachments()
    assert.deepEqual(
      requests.map(({ hash }) => hash),
      [HASH, otherHash]
    )
    const scansBeforeReads = scans()
    assert.equal(scansBeforeReads, 2, 'refreshes reuse the index between pane renders')

    requests[1].resolve(URL2)
    await Promise.resolve()
    assert.deepEqual(
      pane.querySelectorAll('img').map((img) => img.src),
      [URL2]
    )
    requests[0].resolve(URL1)
    await Promise.resolve()
    const images = pane.querySelectorAll('img')
    assert.deepEqual(
      images.map((img) => img.src),
      [URL1, URL1, URL2]
    )
    assert.equal(images[1].style.width, '200px')
    assert.equal(old.parentNode, null)
    assert.equal(scans(), scansBeforeReads, 'completed reads use the latest placeholder index')
  })
} finally {
  uninstall()
}

if (failures.length > 0) {
  console.error(`FAIL image-widget-dom.test.mjs: ${failures.length} failed (${failures.join('; ')})`)
  process.exit(1)
}
console.log('PASS image-widget-dom.test.mjs')
