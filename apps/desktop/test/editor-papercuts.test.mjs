// Regression checks for desktop editor fixes; they run in `npm test` without Electron.
// The editor-engine side (read-only guards, line anchors, formatting) is tested
// in packages/editor/test; these check the desktop wiring around it.
//   cd apps/desktop && npm test
import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import b4a from 'b4a'
import { MAX_ATTACHMENT_BYTES } from '../../../packages/editor/src/paste.ts'
import ts from 'typescript'
import * as formatToolbar from '../../../packages/shared/src/format-toolbar.ts'
import { splitWikilinkTarget } from '../../../packages/shared/src/note-info.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (file) => fs.readFileSync(path.join(here, '..', 'src', file), 'utf8')

const styles = read('styles.css')
assert.match(styles, /@import .*reading\.css/, 'desktop loads the shared Reading styles')
const reading = fs.readFileSync(path.join(here, '../../../packages/editor/src/reading.css'), 'utf8')
assert.match(reading, /\.pn-table-scroll\s*\{[^}]*overflow-x: auto/, 'wide tables scroll locally')
assert.match(reading, /\.callout-title::before/, 'callout titles have type icons')
assert.match(reading, /\.hljs-keyword/, 'fenced code uses theme-aware syntax colours')
assert.match(styles, /\.pn-code-block:hover \.pn-code-copy/, 'desktop reveals Copy on hover')
assert.match(styles, /\.pn-code-block:focus-within \.pn-code-copy/, 'desktop reveals Copy on keyboard focus')

const app = read('App.tsx')
const start = app.indexOf('async function openWikilink(')
assert.ok(start >= 0, 'openWikilink exists')
const openWikilink = app.slice(start, app.indexOf('function openLink(', start))

// A viewer (read-only space) can follow a [[link]] to an existing note; only
// creating a missing note needs write access.
assert.doesNotMatch(openWikilink, /if \(!selectedSpaceId \|\| !writable\) return/, 'viewers can follow links')
assert.ok(
  openWikilink.indexOf('if (!writable)') > openWikilink.indexOf('if (match)'),
  'the write check comes after an existing note is opened'
)
// [[Note#Heading]] jumps to the heading.
assert.match(openWikilink, /pendingJumpRef\.current = heading/, 'the heading is kept for the opened note')
assert.match(app, /headingLineFor\(selectedNote\.body, pending\.heading\)/, 'the opened note scrolls to the heading')

test('Desktop asks before creating a missing wikilink and leaves viewers read-only', async () => {
  const source = openWikilink.slice(0, openWikilink.indexOf('\n  }') + 4)
  const run = new Function(
    'deps',
    stripTypeScriptTypes(`
    const { selectedSpaceId, spaceIdRef, writable, call, jumpToHeading, noteIdRef, pendingJumpRef,
      splitWikilinkTarget, userMessage, openNoteInTabs, resolveWriteFolder, selectFolder, loadNotes, loadSpaceNotes,
      addToast, setError, setPendingWikilink } = deps
    ${source}
  `) + '\nreturn openWikilink'
  )
  const calls = []
  const toasts = []
  let pending
  const deps = {
    selectedSpaceId: 'space',
    spaceIdRef: { current: 'space' },
    writable: true,
    splitWikilinkTarget,
    userMessage: (error) => error.message,
    call: async (method, params) => {
      calls.push([method, params])
      return method === 'notes.list' ? [] : { noteId: 'created' }
    },
    resolveWriteFolder: async () => 'folder',
    selectFolder: async () => {},
    loadNotes: async () => {},
    loadSpaceNotes: async () => {},
    openNoteInTabs: async () => {},
    addToast: ({ message }) => toasts.push(message),
    setError: (error) => assert.fail(error),
    setPendingWikilink: (value) => {
      pending = value
    }
  }
  await run(deps)('Typo#Heading')
  assert.deepEqual(
    calls.map(([method]) => method),
    ['notes.list']
  )
  assert.equal(pending.name, 'Typo')
  assert.match(app, /onCancel=\{\(\) => \{\s*setPendingWikilink\(null\)/)
  await run(deps)(pending.target, true)
  assert.deepEqual(calls.at(-1), ['notes.createText', { spaceId: 'space', folderId: 'folder', name: 'Typo', text: '' }])
  pending = null
  await run({ ...deps, writable: false })('Missing')
  assert.equal(pending, null)
  assert.equal(toasts.at(-1), 'There’s no note called “Missing”.')
  assert.equal(calls.filter(([method]) => method === 'notes.createText').length, 1)
})

const editor = read('components/NoteEditor.tsx')
// A read-only note offers no "Reset size" (it would edit the note).
assert.match(editor, /imageMenu\?\.hasSize && !disabled/, 'Reset size is hidden for viewers')
// A failed image load clears the hash, so clicking the same image again retries.
const viewer = editor.slice(editor.indexOf('if (!openAttachment || !spaceId)'), editor.indexOf('const closeImage ='))
assert.match(viewer, /\(e\) => \{[\s\S]*setOpenAttachment\(null\)/, 'failed loads reset the open request')
assert.match(editor, /'peernotes:open-attachment', onAttachmentEvent/, 'wiki file cards open the attachment viewer')
// The image menu and viewer close with Esc.
assert.match(editor, /onKeyDown=\{onImageMenuKeyDown\}/, 'the image menu handles keys')
assert.match(editor, /e\.key !== 'Escape'/, 'the image viewer closes on Esc')

assert.match(editor, /<section className="note-find"/, 'desktop shows the in-note find panel')
assert.match(editor, /editorRef\.current\?\.closeFind\(true\)/, 'closing find restores editor or title focus')
assert.match(editor, /findTitleElement: \(\) => titleInputRef\.current/, 'desktop find can focus the title field')
assert.match(editor, /!disabled && showReplace/, 'read-only notes do not show replacement')
assert.match(
  read('shell/EditorPane.tsx'),
  /onSelect=\{\(\) => requestAnimationFrame\(\(\) => editorRef\.current\?\.openFind\(\)\)\}/,
  'the note menu opens find'
)

assert.match(read('main.tsx'), /^import 'katex\/dist\/katex\.min\.css'$/m, 'Reading loads the KaTeX stylesheet')

test('desktop toolbar renders mixed formatting, block style and shortcut labels', () => {
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useCallback: (fn) => fn,
    useRef: () => ({ current: null })
  }
  const shortcuts = []
  const modules = {
    react: React,
    'lucide-react': new Proxy({}, { get: (_, icon) => icon }),
    '@radix-ui/react-tooltip': { Root: 'tooltip', Trigger: 'trigger', Content: 'content' },
    '@peernotes/shared/format-toolbar': formatToolbar,
    '../commands': {
      isMacPlatform: () => true,
      shortcutLabel: (id) => {
        shortcuts.push(id)
        return 'Cmd+B'
      }
    }
  }
  const { outputText } = ts.transpileModule(read('shell/FormatToolbar.tsx'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true }
  })
  const loaded = {}
  new Function('require', 'exports', outputText)((id) => modules[id], loaded)
  const view = loaded.FormatToolbar({ context: { formatting: { bold: 'mixed', heading6: true, link: true } } })
  const buttons = view.children[0].map((tooltip) => tooltip.children[0].children[0].props)
  const button = (label) => buttons.find((props) => props['aria-label'] === label)
  assert.equal(button('Bold')['aria-pressed'], 'mixed')
  assert.equal(button('Link')['aria-pressed'], true)
  assert.equal(button('Italic')['aria-pressed'], false)
  assert.equal(button('Heading 6')['aria-pressed'], true)
  assert.equal(button('Inline code')['aria-pressed'], false)
  assert.equal(button('Code block')['aria-pressed'], false)
  assert.equal(button('Table')['aria-pressed'], undefined)
  assert.ok(shortcuts.includes('fmt.bold'))
  const bold = view.children[0].find((tooltip) => tooltip.props.key === 'bold')
  assert.equal(bold.children[1].children[1].children[0], 'Cmd+B')
  const redo = view.children[0].find((tooltip) => tooltip.props.key === 'redo')
  assert.equal(redo.children[1].children[1].children[0], 'Cmd+Shift+Z')
})

test('the desktop editor reports note statistics to the status bar', () => {
  assert.match(editor, /onWritingStats:/)
  assert.match(read('shell/EditorPane.tsx'), /onWritingStats=\{onWritingStats\}/)
  assert.match(app, /onWritingStats=\{setWritingStats\}/)
  assert.match(read('shell/StatusBar.tsx'), /<button[\s\S]*?className="status-writing-stats"/)
})

test('desktop writing focus and typewriter settings reach the open editor', () => {
  assert.match(editor, /setWritingModes\(focusMode \? focusUnit : null, typewriter\)/)
  assert.match(editor, /pn-typewriter/)
  assert.match(read('components/SettingsDialog.tsx'), /entry\.control === 'stepper'/)
})

test('the shared editor names its textbox for desktop screen readers', () => {
  const engine = fs.readFileSync(path.join(here, '../../../packages/editor/src/editor.ts'), 'utf8')
  assert.match(
    engine,
    /this\.typographyCompartment\.of\(\[\]\),\s*EditorView\.contentAttributes\.of\(\{ 'aria-label': 'Note body' \}\)/
  )
})
assert.match(editor, /'beforeunload', savePosition/, 'desktop saves the active note position on shutdown')
assert.match(
  editor,
  /editor\.restorePosition\(position\)/,
  'desktop restores the stored caret and source line on mount'
)
assert.match(app, /else pendingJumpRef.current = { spaceId, noteId, line }/, 'search waits for the destination editor')
assert.match(
  read('components/CommandPalette.tsx'),
  /onSelectNote\(note\.noteId, query\)/,
  'full-text results request a jump'
)

test('a cross-note heading jump waits for the new note’s preferred mode', () => {
  const effectStart = app.indexOf('  useEffect(() => {\n    const pending = pendingJumpRef.current')
  const effectEnd = app.indexOf('  async function goInHistory', effectStart)
  const effect = app.slice(effectStart, effectEnd)
  const jumps = []
  const context = {
    useEffect: (run) => run(),
    pendingJumpRef: { current: { spaceId: 'space', noteId: 'next', heading: 'Details' } },
    selectedSpaceId: 'space',
    selectedNote: { noteId: 'next', body: '# Details' },
    editorMode: 'live',
    openIn: 'reading',
    headingLineFor: () => 1,
    editorRef: { current: { spaceId: 'space', noteId: 'next', scrollToLine: (line) => jumps.push(line) } }
  }
  runInNewContext(effect, context)
  assert.deepEqual(jumps, [])
  assert.ok(context.pendingJumpRef.current)
  context.editorMode = 'reading'
  runInNewContext(effect, context)
  assert.deepEqual(jumps, [1])
  assert.equal(context.pendingJumpRef.current, null)
})

test('a cross-note search jump waits for the preferred mode and the editor in the destination space', () => {
  const effectStart = app.indexOf('  useEffect(() => {\n    const pending = pendingJumpRef.current')
  const effectEnd = app.indexOf('  async function goInHistory', effectStart)
  const effect = app.slice(effectStart, effectEnd)
  const jumps = []
  const context = {
    useEffect: (run) => run(),
    pendingJumpRef: { current: { spaceId: 'destination', noteId: 'next', line: 7 } },
    selectedSpaceId: 'destination',
    selectedNote: { noteId: 'next' },
    editorMode: 'live',
    openIn: 'reading',
    editorRef: { current: { spaceId: 'previous', noteId: 'next', scrollToLine: (line) => jumps.push(line) } }
  }
  runInNewContext(effect, context)
  assert.deepEqual(jumps, [])
  context.editorMode = 'reading'
  runInNewContext(effect, context)
  assert.deepEqual(jumps, [])
  assert.ok(context.pendingJumpRef.current)
  context.editorRef.current.spaceId = 'destination'
  runInNewContext(effect, context)
  assert.deepEqual(jumps, [7])
  assert.equal(context.pendingJumpRef.current, null)
})

test('the outline selects the nearest heading at or before the caret', async () => {
  const { headingAtLine } = await import('../src/shell/note-outline.ts')
  const headings = [{ line: 3 }, { line: 8 }, { line: 20 }]
  assert.equal(headingAtLine([], 3), null)
  assert.equal(headingAtLine(headings, 2), null)
  assert.equal(headingAtLine(headings, 3), 3)
  assert.equal(headingAtLine(headings, 19), 8)
  assert.equal(headingAtLine(headings, 25), 20)
})

test('note info reads text on changes only and follows position events immediately', async (t) => {
  const { watchNoteInfo } = await import('../src/shell/note-outline.ts')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let listener
  let text = '# First'
  let line = 1
  let reads = 0
  const texts = []
  const lines = []
  const stop = watchNoteInfo(
    {
      getText: () => {
        reads++
        return text
      },
      getOutlineLine: () => line,
      subscribeInfo(callback) {
        listener = callback
        return () => {
          listener = undefined
        }
      }
    },
    (value) => texts.push(value),
    (value) => lines.push(value)
  )
  line = 8
  listener('position')
  t.mock.timers.tick(1000)
  assert.deepEqual(lines, [1, 8])
  assert.equal(reads, 1)
  listener('change')
  t.mock.timers.tick(200)
  text = '# Latest'
  listener('change')
  t.mock.timers.tick(249)
  assert.equal(reads, 1)
  t.mock.timers.tick(1)
  assert.deepEqual(texts, ['# First', '# Latest'])
  listener('change')
  stop()
  t.mock.timers.tick(250)
  assert.equal(listener, undefined)
  assert.equal(reads, 2)
})

test('desktop stores accepted files and rejects oversized attachments before reading them', async () => {
  const calls = []
  const toasts = []
  const start = editor.indexOf('    async function storeFile(')
  const end = editor.indexOf('    function pickFile(', start)
  const { outputText } = ts.transpileModule(editor.slice(start, end), {})
  const storeFile = runInNewContext(outputText + '\nstoreFile', {
    MAX_ATTACHMENT_BYTES,
    b4a,
    spaceId: 'space',
    call: async (method, params) => {
      calls.push({ method, ...params })
      return { hash: 'hash' }
    },
    addToast: ({ message }) => toasts.push(message)
  })
  assert.equal(await storeFile(new File(['ZIP'], 'archive.zip')), 'hash')
  assert.deepEqual(calls, [
    {
      method: 'attachment.put',
      spaceId: 'space',
      name: 'archive.zip',
      mime: 'application/octet-stream',
      data: Buffer.from('ZIP').toString('base64')
    }
  ])
  assert.equal(
    await storeFile({
      size: MAX_ATTACHMENT_BYTES + 1,
      name: 'large.zip',
      arrayBuffer: () => assert.fail('must reject before reading')
    }),
    null
  )
  assert.equal(calls.length, 1)
  assert.deepEqual(toasts, ['large.zip exceeds the 25 MB attachment limit.'])
})

console.log('PASS editor-papercuts.test.mjs')

test('Escape closes Find only after the editor has handled the key', () => {
  const start = editor.indexOf('  useEffect(() => {\n    function onKey(event: KeyboardEvent)')
  const end = editor.indexOf('\n  useEffect(', start + 1)
  const listeners = []
  let closed = 0
  runInNewContext(stripTypeScriptTypes(editor.slice(start, end)), {
    useEffect: (run) => run(),
    document: { querySelector: () => null },
    window: {
      addEventListener: (_name, handle, capture = false) => listeners.push({ handle, capture })
    },
    isMacPlatform: () => false,
    findOpen: true,
    disabled: false,
    openFind: () => {},
    closeFind: () => closed++,
    moveFind: () => {},
    findResult: { inTitle: false },
    titleInputRef: { current: null }
  })
  const pressEscape = (handledByEditor) => {
    const event = {
      key: 'Escape',
      preventDefault() {
        this.defaultPrevented = true
      },
      stopPropagation() {}
    }
    for (const listener of listeners.filter(({ capture }) => capture)) listener.handle(event)
    if (handledByEditor) event.preventDefault()
    for (const listener of listeners.filter(({ capture }) => !capture)) listener.handle(event)
  }
  pressEscape(true)
  assert.equal(closed, 0)
  pressEscape(false)
  assert.equal(closed, 1)
})

test('writing focus leaves Find mark colours intact', () => {
  assert.match(styles, /\.pn-focus-dimmed :is\(span, a\):not\(\.pn-find-match\)/)
})

test('F6 cycles visible panes in both directions, including Note Info', () => {
  const start = app.lastIndexOf('  useEffect(() => {', app.indexOf('    function onF6('))
  const end = app.indexOf('\n  /**', start)
  const document = {
    activeElement: null,
    querySelector: (selector) => panes.get(selector) ?? null
  }
  const selectors = ['.sidebar', '.notes-column', '.editor-column', '.right-panel']
  const panes = new Map(
    selectors.map((selector) => [
      selector,
      {
        contains: (element) => element === selector,
        getClientRects: () => (selector === '.notes-column' ? [] : [{}]),
        focus: () => {
          document.activeElement = selector
        }
      }
    ])
  )
  let handle
  runInNewContext(stripTypeScriptTypes(app.slice(start, end)), {
    useEffect: (run) => run(),
    window: {
      addEventListener: (_name, listener) => {
        handle = listener
      }
    },
    document
  })
  const step = (shiftKey) => handle({ key: 'F6', shiftKey, preventDefault() {} })
  document.activeElement = '.editor-column'
  step(false)
  assert.equal(document.activeElement, '.right-panel')
  step(false)
  assert.equal(document.activeElement, '.sidebar')
  step(true)
  assert.equal(document.activeElement, '.right-panel')
  step(true)
  assert.equal(document.activeElement, '.editor-column')
  step(true)
  assert.equal(document.activeElement, '.sidebar')
  assert.equal(
    [...read('shell/NoteInfoPanel.tsx').matchAll(/<aside className="right-panel"[^>]*tabIndex=\{-1\}/g)].length,
    2
  )
})

test('the title input uses the saved spellcheck preference on mount', () => {
  const pane = read('shell/EditorPane.tsx')
  assert.match(pane, /useSetting<boolean>\('editor\.spellCheck'\)/)
  assert.match(pane, /className="editor-title-input"[^>]*spellCheck=\{spellCheck === true\}/)
})
