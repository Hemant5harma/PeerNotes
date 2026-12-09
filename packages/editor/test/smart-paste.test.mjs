import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CompletionContext } from '@codemirror/autocomplete'
import { markdown } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap, runScopeHandlers, ViewPlugin } from '@codemirror/view'
import { yCollab } from 'y-codemirror.next'
import * as Y from 'yjs'
import { plainPasteKeymap, smartPaste } from '../src/paste.ts'
import { renderMarkdown } from '../src/markdown.ts'
import { slashCompletion } from '../src/slash.ts'
import { FakeElement } from './fake-dom.mjs'

// Build fake DOM nodes from the well-formed fixture fragments. Production uses
// a browser template to parse clipboard HTML, including malformed fragments.
function fixtureDocument(html) {
  const nodes = [new FakeElement('fragment')]
  for (const token of html.match(/<!--[\s\S]*?-->|<\/?[\w:][^>]*>|[^<]+/g) ?? []) {
    const parent = nodes.at(-1)
    if (token.startsWith('<!--')) {
      parent.appendChild({ nodeType: 8, textContent: token })
    } else if (token.startsWith('</')) {
      nodes.pop()
    } else if (token.startsWith('<')) {
      const [, tag, attrs] = /^<([\w:]+)([^>]*)>/.exec(token)
      const child = new FakeElement(tag)
      child.nodeType = 1
      for (const [, name, value] of attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) child.setAttribute(name, value ?? '')
      parent.appendChild(child)
      if (!['br', 'hr', 'img', 'input'].includes(tag)) nodes.push(child)
    } else {
      const text = token
        .replaceAll('&nbsp;', '\u00a0')
        .replaceAll('&amp;', '&')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
      parent.appendChild({ nodeType: 3, nodeValue: text, textContent: text })
    }
  }
  return nodes[0]
}

function editor(t, { doc = '', selection, desktop = true, readOnly = false } = {}) {
  const ydoc = new Y.Doc()
  const text = ydoc.getText('md')
  if (doc) text.insert(0, doc)
  const undo = new Y.UndoManager(text)
  const smart = [smartPaste(undo)].flat(Infinity)
  const collab = yCollab(text, null, { undoManager: undo })
  const plugins = new Map()
  const view = {
    dom: {
      ownerDocument: {
        createElement() {
          return {
            set innerHTML(html) {
              this.content = fixtureDocument(html)
            }
          }
        }
      }
    },
    state: EditorState.create({
      doc,
      selection,
      extensions: [
        markdown({ pasteURLAsLink: false }),
        smart,
        collab,
        EditorState.readOnly.of(readOnly),
        ...(desktop ? [keymap.of(plainPasteKeymap)] : [])
      ]
    }),
    plugin(key) {
      return plugins.get(key) ?? null
    },
    dispatch(spec) {
      const tr = this.state.update(spec)
      this.state = tr.state
      const update = {
        view: this,
        startState: tr.startState,
        state: tr.state,
        changes: tr.changes,
        transactions: [tr],
        docChanged: tr.docChanged,
        selectionSet: Boolean(tr.selection)
      }
      for (const plugin of plugins.values()) plugin.update?.(update)
      for (const listener of this.state.facet(EditorView.updateListener)) listener(update)
    }
  }
  Object.setPrototypeOf(view, EditorView.prototype)
  for (const extension of collab.flat(Infinity)) {
    if (extension instanceof ViewPlugin) plugins.set(extension, extension.create(view))
  }
  t.after(() => {
    for (const plugin of plugins.values()) plugin.destroy?.()
    undo.destroy()
    ydoc.destroy()
  })
  function pasteData(plain, html = '') {
    const event = Object.assign(new Event('paste', { cancelable: true }), {
      clipboardData: { getData: (type) => ({ 'text/plain': plain, 'text/html': html })[type] ?? '' }
    })
    const handled = smart.some((extension) => extension.domEventHandlers?.paste?.(event, view))
    if (!handled && !event.defaultPrevented && !view.state.readOnly && plain) {
      view.dispatch({ ...view.state.replaceSelection(plain), userEvent: 'input.paste' })
    }
  }
  return { view, text, undo, pasteData }
}

test('smart paste converts Google Docs formatting without the wrapper', (t) => {
  const { text, pasteData } = editor(t, { desktop: false })
  pasteData(
    'Trip plan\nPack light & walk.',
    '<b id="docs-internal-guid-123"><h2><span>Trip plan</span></h2><p>Pack ' +
      '<span style="font-weight: 700;">light</span> &amp; <span style="font-style: italic;">walk</span>.' +
      '<span> </span><br>Tomorrow</p></b>'
  )
  assert.equal(text.toString(), '## Trip plan\n\nPack **light** & *walk*.  \nTomorrow')
})

test('smart paste strips Word markup and preserves document text', (t) => {
  const { text, pasteData } = editor(t)
  pasteData(
    'Agenda\nWrite this.',
    '<style>.MsoNormal{color:red}</style><!--StartFragment--><h1 class="MsoHeading">Agenda</h1>' +
      '<p class="MsoNormal"><span style="mso-bidi-font-weight:normal"><b>Write</b> ' +
      '<s>that</s> <i>this</i>.</span><o:p>&nbsp;</o:p></p><script>discard me</script>'
  )
  assert.equal(text.toString(), '# Agenda\n\n**Write** ~~that~~ *this*.')
})

test('smart paste preserves article lists, tasks, links, images and flattened tables', (t) => {
  const { text, pasteData } = editor(t)
  pasteData(
    'Article',
    '<article><h3>Article</h3><blockquote><p>Read <a href="https://example.com/">more</a>.</p></blockquote>' +
      '<ol start="9"><li>First<ul><li><input type="checkbox" checked> Done</li><li><input type="checkbox"> Next</li></ul></li>' +
      '<li>Second</li></ol><table><thead><tr><th colspan="2">Name | value</th></tr></thead>' +
      '<tbody><tr><td rowspan="2">A</td><td><code>b|c</code></td></tr><tr><td>C</td></tr></tbody></table><hr>' +
      '<p><img src="https://example.com/image.png" alt="Photo"><img src="data:image/png;base64,AAA" alt="Inline"></p></article>'
  )
  assert.equal(
    text.toString(),
    [
      '### Article',
      '',
      '> Read [more](https://example.com/).',
      '',
      '9. First',
      '   - [x] Done',
      '   - [ ] Next',
      '10. Second',
      '',
      '| Name \\| value |  |',
      '| --- | --- |',
      '| A | `b\\|c` |',
      '|  | C |',
      '',
      '---',
      '',
      '![Photo](https://example.com/image.png)'
    ].join('\n')
  )
})

test('smart paste keeps code whitespace and language and pastes plain text inside code blocks', (t) => {
  const rich = '<pre><code class="language-js">  x &lt; y\n\n  ```\n</code></pre>'
  const outside = editor(t)
  outside.pasteData('code', rich)
  assert.equal(outside.text.toString(), '````js\n  x < y\n\n  ```\n````')

  for (const doc of ['```js\n  here\n```', '    here']) {
    const start = doc.indexOf('here')
    const inside = editor(t, { doc, selection: { anchor: start, head: start + 4 } })
    inside.pasteData('literal', '<b>rich</b>')
    assert.equal(inside.text.toString(), doc.replace('here', 'literal'))
  }
  for (const doc of ['```\n', '```\n\n', '```\n  ']) {
    const inside = editor(t, { doc, selection: { anchor: doc.length } })
    inside.pasteData('literal', '<b>rich</b>')
    assert.equal(inside.text.toString(), doc + 'literal')
  }
})

test('pasted block Markdown stays on its own lines when inserted mid-paragraph', (t) => {
  const { text, pasteData } = editor(t, { doc: 'beforeafter', selection: { anchor: 6 } })
  pasteData('A heading', '<h4>A heading</h4>')
  assert.equal(text.toString(), 'before\n\n#### A heading\n\nafter')
})

test('rich paste falls back to plain text and respects read-only notes', (t) => {
  const fallback = editor(t)
  fallback.pasteData('fallback', '<style>ignored</style><span> </span><img src="data:image/png;base64,AAA">')
  assert.equal(fallback.text.toString(), 'fallback')
  const readonly = editor(t, { doc: 'original', readOnly: true })
  readonly.pasteData('plain', '<b>rich</b>')
  assert.equal(readonly.text.toString(), 'original')
})

test('desktop plain paste bypasses rich conversion and URL linking for one paste', (t) => {
  const doc = 'label'
  const { view, text, pasteData } = editor(t, { doc, selection: { anchor: 0, head: doc.length } })
  const url = 'https://example.com/'
  const mac = /Mac/.test(globalThis.navigator?.platform ?? '')
  const shortcut = { key: 'V', keyCode: 86, ctrlKey: !mac, metaKey: mac, shiftKey: true }
  assert.equal(runScopeHandlers(view, shortcut, 'editor'), false, 'the native paste event still runs')
  pasteData(url)
  assert.equal(text.toString(), url)
  assert.equal(runScopeHandlers(view, shortcut, 'editor'), false)
  pasteData(' plain', '<b>rich label</b>')
  assert.equal(text.toString(), url + ' plain')
  pasteData('next', '<b>next</b>')
  assert.equal(text.toString(), url + ' plain**next**')
})

test('single URL paste escapes the selection and destination and keeps a bare URL at a caret', (t) => {
  const doc = 'path\\[part]'
  const cases = [
    ['https://example.com/A (draft)', '<https://example.com/A (draft)>'],
    ['https://example.com/a)b', '<https://example.com/a)b>'],
    ['https://example.com/a(b', '<https://example.com/a(b>'],
    ['https://example.com/a(b(c))', 'https://example.com/a(b(c))']
  ]
  for (const [url, destination] of cases) {
    const { text, pasteData } = editor(t, { doc, selection: { anchor: doc.length, head: 0 } })
    pasteData(url)
    assert.equal(text.toString(), '[path\\\\\\[part\\]](' + destination + ')')
  }
  for (const plain of [
    'https://example.com and more',
    'www.example.com',
    'mailto:a@b.c',
    'https://one.test/a https://two.test/b'
  ]) {
    const { text, pasteData } = editor(t, { doc, selection: { anchor: 0, head: doc.length } })
    pasteData(plain)
    assert.equal(text.toString(), plain)
  }
  const multiline = 'first paragraph\n\nsecond paragraph'
  const selected = editor(t, { doc: multiline, selection: { anchor: 0, head: multiline.length } })
  selected.pasteData('https://example.com/')
  assert.equal(selected.text.toString(), '[first paragraph&#10;&#10;second paragraph](https://example.com/)')
  const bare = editor(t)
  bare.pasteData('https://example.com/')
  assert.equal(bare.text.toString(), 'https://example.com/')
})

test('a rich link with a URL label keeps the HTML destination', (t) => {
  const { text, pasteData } = editor(t)
  pasteData('https://display.example', '<a href="https://destination.example">https://display.example</a>')
  assert.equal(text.toString(), '[https://display.example](https://destination.example)')
})

test('rich paste preserves literal block markers and math dollars', (t) => {
  const { text, pasteData } = editor(t)
  pasteData(
    '# title\n---\n1. text\n> quote\n- bullet\nLiteral $x$ and $$y$$',
    '<p> # title</p><p>---</p><p>1. text</p><p>&gt; quote<br>- bullet</p><p>Literal $x$ and $$y$$</p>'
  )
  const { html } = renderMarkdown(text.toString())
  assert.match(html, /<p># title<\/p>\n<p>---<\/p>\n<p>1\. text<\/p>/)
  assert.match(html, /&gt; quote<br[^>]*>\s*- bullet/)
  assert.match(html, /<p>Literal \$x\$ and \$\$y\$\$<\/p>/)
})

test('slash insertion undo keeps typing on either side in separate steps', (t) => {
  const { view, text, undo } = editor(t)
  const typed = 'Keep this /table'
  view.dispatch({ changes: { from: 0, insert: typed }, selection: { anchor: typed.length }, userEvent: 'input.type' })
  const completion = slashCompletion({ undoManager: undo })(new CompletionContext(view.state, typed.length, false))
  const table = completion.options.find((item) => item.label === 'Table')
  table.apply(view, table, completion.from, typed.length)
  const inserted = text.toString()
  assert.match(inserted, /^Keep this \n\| Column 1/)
  view.dispatch({ changes: { from: inserted.length, insert: '!' }, userEvent: 'input.type' })
  undo.undo()
  assert.equal(text.toString(), inserted)
  undo.undo()
  assert.equal(text.toString(), typed)
})

test('smart and plain paste each flow through Yjs in one isolated undo step', (t) => {
  const { view, text, undo, pasteData } = editor(t)
  let changes = 0
  text.observe(() => changes++)
  view.dispatch({ changes: { from: 0, insert: 'typed ' }, selection: { anchor: 6 }, userEvent: 'input.type' })
  pasteData('paste', '<p><b>paste</b></p>')
  assert.equal(changes, 2)
  assert.equal(text.toString(), 'typed **paste**')
  pasteData(' plain')
  view.dispatch({ changes: { from: view.state.doc.length, insert: '!' }, userEvent: 'input.type' })
  assert.equal(changes, 4)
  for (const expected of ['typed **paste** plain', 'typed **paste**', 'typed ']) {
    undo.undo()
    assert.equal(text.toString(), expected)
  }
})
