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
import * as Y from 'yjs'
import { MAX_ATTACHMENT_BYTES } from '../../../packages/editor/src/paste.ts'
import ts from 'typescript'
import * as formatToolbar from '../../../packages/shared/src/format-toolbar.ts'
import { splitWikilinkTarget } from '../../../packages/shared/src/note-info.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (file) => fs.readFileSync(path.join(here, '..', 'src', file), 'utf8')

const styles = read('styles.css')
test('a large folder shares date formatters while keeping local labels', () => {
  let count = 0
  const context = {
    Intl: {
      DateTimeFormat: class extends Intl.DateTimeFormat {
        constructor(...args) {
          super(...args)
          count++
        }
      }
    }
  }
  const format = runInNewContext(
    stripTypeScriptTypes(read('format.ts').replace('export function', 'function')) + '\nformatTime',
    context
  )
  const today = new Date()
  today.setHours(12, 30, 0, 0)
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const older = new Date(today)
  older.setDate(today.getDate() - 8)
  for (let i = 0; i < 1000; i++) {
    assert.match(format(+today), /^Today /)
    assert.match(format(+yesterday), /^Yesterday /)
    assert.doesNotMatch(format(+older), /^(Today|Yesterday) /)
  }
  assert.equal(count, 2)
})

test('editing the open document does not rebuild every note row', () => {
  const list = read('shell/NoteList.tsx')
  assert.doesNotMatch(list, /notePreview|openNote\.body/)
  assert.match(list, /const rows = React\.useMemo\(/)
  assert.match(list, /const NoteRow = React\.memo\(/)
  assert.match(list, /actions\.current\.onSelectNote\(note\.noteId\)/)
})

assert.match(styles, /@import .*reading\.css/, 'desktop loads the shared Reading styles')
const reading = fs.readFileSync(path.join(here, '../../../packages/editor/src/reading.css'), 'utf8')
assert.match(reading, /\.pn-table-scroll\s*\{[^}]*overflow-x: auto/, 'wide tables scroll locally')
assert.match(reading, /\.callout-title::before/, 'callout titles have type icons')
assert.match(reading, /\.hljs-keyword/, 'fenced code uses theme-aware syntax colours')
assert.match(styles, /\.pn-code-block:hover \.pn-code-copy/, 'desktop reveals Copy on hover')
assert.match(styles, /\.pn-code-block:focus-within \.pn-code-copy/, 'desktop reveals Copy on keyboard focus')

test('Desktop Reading uses the saved column width and shared theme styles', () => {
  assert.match(styles, /\.note-editor-cm \.peernotes-reading\s*\{[^}]*--editor-line-width/)
  assert.match(styles, /\.note-editor-cm \.peernotes-reading\s*\{[^}]*--editor-font-size/)
  assert.match(reading, /\.peernotes-reading a\s*\{[^}]*var\(--pn-reading-accent\)/)
  assert.match(reading, /\.peernotes-reading mark\s*\{[^}]*var\(--pn-warning-soft, var\(--warning-soft\)\)/)
  assert.match(reading, /\.peernotes-reading h1\s*\{[^}]*font-size: 2em/)
  assert.match(reading, /\.task-list-item-checkbox:checked \+ \.pn-reading-task-text[^}]*line-through/)
})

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
assert.match(app, /editorFor\(activeEditorRef\.current, pending\)/, 'the jump targets the active pane')
assert.match(app, /headingLineFor\(editor\.getText\(\), pending\.heading\)/, 'the opened note scrolls to the heading')

test('Desktop asks before creating a missing wikilink and leaves viewers read-only', async () => {
  const source = openWikilink.slice(0, openWikilink.indexOf('\n  }') + 4)
  const run = new Function(
    'deps',
    stripTypeScriptTypes(`
    const { selectedSpaceId, spaceIdRef, writable, call, jumpToHeading, currentTabs, pendingJumpRef,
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
    currentTabs: { active: null },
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
  let jumped
  await run({
    ...deps,
    currentTabs: { active: 'active' },
    call: async () => [{ noteId: 'active', name: 'Existing' }],
    jumpToHeading: (heading) => (jumped = heading),
    openNoteInTabs: () => assert.fail('following a link in the active pane keeps its note open')
  })('Existing#Heading')
  assert.equal(jumped, 'Heading')
})

const editor = read('components/NoteEditor.tsx')
// A read-only note offers no "Reset size" (it would edit the note).
assert.match(editor, /imageMenu\?\.hasSize && !disabled/, 'Reset size is hidden for viewers')
// A failed image load clears the hash, so clicking the same image again retries.
const viewer = editor.slice(editor.indexOf('if (!openAttachment || !spaceId)'), editor.indexOf('const closeImage ='))
assert.match(viewer, /\(e\) => \{[\s\S]*setOpenAttachment\(null\)/, 'failed loads reset the open request')
assert.match(editor, /'peernotes:open-attachment', onAttachmentEvent/, 'wiki file cards open the attachment viewer')
assert.match(editor, /onKeyDown=\{onImageMenuKeyDown\}/, 'the image menu handles keys')

function runFragment(source, start, end, context) {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  assert.ok(from >= 0 && to > from, 'fragment boundaries exist')
  return runInNewContext(
    ts.transpileModule(source.slice(from, to), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText,
    context
  )
}

test('Delete and F2 in the sidebar never act on the open note', () => {
  const ran = []
  const context = {
    window: {
      addEventListener(_type, handler) {
        context.onKey = handler
      }
    },
    document: {
      querySelector: () => null,
      activeElement: { closest: (selector) => (selector === '.sidebar' ? {} : null) }
    },
    useEffect: (effect) => effect(),
    chordForEvent: (event) => event.key,
    keymap: new Map([
      ['Delete', 'note.delete'],
      ['F2', 'note.rename']
    ]),
    getCommand: () => ({ when: 'note' }),
    sideEditorRef: { current: null },
    isEditableTarget: () => false,
    run: (id) => {
      ran.push(id)
      return true
    }
  }
  const press = (key) => context.onKey({ key, preventDefault() {}, stopPropagation() {} })
  runFragment(app, '  // Capture phase', '  // F6 and Shift+F6', context)
  for (const key of ['Delete', 'F2']) press(key)
  assert.deepEqual(ran, [])
  context.document.activeElement.closest = () => null
  for (const key of ['Delete', 'F2']) press(key)
  assert.deepEqual(ran, ['note.delete', 'note.rename'])
  context.document.activeElement.closest = (selector) =>
    selector === 'button.peernotes-img-wrap, button.pn-attachment-open' ? {} : null
  press('Delete')
  assert.deepEqual(ran, ['note.delete', 'note.rename'])
})

test('F6 moves on from the notes column instead of looping inside the sidebar', () => {
  // The notes column is nested in the sidebar, so focus in Notes is inside both panes.
  const pane = (name, inner = []) => ({
    name,
    contains: (el) => el === name || inner.includes(el),
    getClientRects: () => [1],
    focus: () => (context.document.activeElement = name)
  })
  const panes = {
    '.sidebar': pane('sidebar', ['notes']),
    '.notes-column': pane('notes'),
    '.editor-column': pane('editor'),
    '.panel-side .editor-column': null,
    '.right-panel': null
  }
  const context = {
    window: {
      addEventListener(_type, handler) {
        context.onF6 = handler
      }
    },
    document: { activeElement: 'sidebar', querySelector: (sel) => (sel.startsWith('[') ? null : panes[sel]) },
    useEffect: (effect) => effect()
  }
  runFragment(app, '  // F6 and Shift+F6', '  // Register every command handler', context)
  const press = () => context.onF6({ key: 'F6', preventDefault() {} })
  press()
  assert.equal(context.document.activeElement, 'notes')
  press()
  assert.equal(context.document.activeElement, 'editor')
  press()
  assert.equal(context.document.activeElement, 'sidebar')
})

test('a new note focuses its title only when that note mounts', () => {
  const focused = []
  const title = { focus: () => focused.push('focus'), select: () => focused.push('select') }
  const ctx = {
    titleSelectPendingRef: { current: { spaceId: 'space', noteId: 'new' } },
    focusRequest: { current: 'space' },
    selectedSpaceId: 'space',
    activeNote: { noteId: 'previous' },
    sideActive: false,
    side: { titleInputRef: { current: { focus: () => focused.push('right'), select: () => focused.push('select') } } },
    titleInputRef: { current: title },
    useLayoutEffect: (effect) => effect()
  }
  const focus = () =>
    runFragment(
      app,
      '  const pendingTitle =',
      '  useEffect(() => {\n    if (!selectedSpaceId || focusRequest.current',
      { ...ctx }
    )
  focus()
  assert.deepEqual(focused, [])
  ctx.activeNote = { noteId: 'new' }
  focus()
  assert.deepEqual(focused, ['focus', 'select'])
  focus()
  assert.deepEqual(focused, ['focus', 'select'])
  ctx.sideActive = true
  ctx.titleSelectPendingRef.current = { spaceId: 'space', noteId: 'new' }
  focus()
  assert.deepEqual(focused, ['focus', 'select', 'right', 'select'])
  assert.match(app, /focusTitle=\{focusNewNoteTitle && !sideActive\}/)
  assert.match(app, /focusTitle=\{focusNewNoteTitle && sideActive\}/)
  assert.match(read('shell/EditorPane.tsx'), /focusEditor = !focusTitle/)
  assert.match(read('shell/EditorPane.tsx'), /focusOnMount=\{focusEditor\}/)
  assert.match(editor, /if \(focusOnMount\) editor\.focus\(\)/)
})

test('the image viewer focuses Close, traps Tab and returns focus to the image', () => {
  assert.match(editor, /: openImageData \? \(\s*<Modal[\s\S]*?returnFocusTo=\{imageTriggerRef.current\}/)
  const effects = []
  const handlers = new Map()
  const document = {}
  class HTMLElement {
    isConnected = true
    tabIndex = 0
    focus() {
      document.activeElement = this
    }
    hasAttribute() {
      return false
    }
    getClientRects() {
      return [{}]
    }
  }
  const trigger = new HTMLElement()
  const close = new HTMLElement()
  const previous = new HTMLElement()
  previous.focus()
  const dialog = { querySelectorAll: () => [close] }
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useRef: () => ({ current: dialog }),
    useId: () => 'title',
    useEffect: (fn) => effects.push(fn)
  }
  const loaded = {}
  const { outputText } = ts.transpileModule(read('components/Modal.tsx'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true }
  })
  runInNewContext(outputText, {
    require: () => React,
    exports: loaded,
    document,
    HTMLElement,
    window: {
      addEventListener: (name, handler) => handlers.set(name, handler),
      removeEventListener: (name) => handlers.delete(name)
    }
  })
  let cleanup
  const view = loaded.Modal({ title: 'Image', returnFocusTo: trigger, onClose: () => cleanup.forEach((fn) => fn()) })
  cleanup = effects.map((fn) => fn())
  assert.equal(document.activeElement, close)
  for (const shiftKey of [false, true]) {
    let prevented = false
    view.children[0].props.onKeyDown({
      key: 'Tab',
      shiftKey,
      currentTarget: dialog,
      preventDefault: () => (prevented = true)
    })
    assert.equal(prevented, true)
    assert.equal(document.activeElement, close)
  }
  handlers.get('keydown')({ key: 'Escape' })
  assert.equal(document.activeElement, trigger)
})

test('an empty reload during composition keeps the note and its pending edits', () => {
  const saved = new Y.Doc()
  const local = new Y.Doc()
  const empty = new Y.Doc()
  const markdown =
    '# Note\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```mermaid\ngraph TD\nA-->B\n```\n\n$x$\n\nText[^1]\n\n[^1]: Footnote'
  saved.getText('md').insert(0, markdown)
  Y.applyUpdate(local, Y.encodeStateAsUpdate(saved))
  const vector = Y.encodeStateVector(local)
  local.getText('md').insert(markdown.length, '\nPending edit')
  const pending = Y.encodeStateAsUpdate(local, vector)
  const context = {
    Y,
    b4a,
    ref: {},
    boundRef: { current: { noteId: 'note', spaceId: 'space' } },
    editorRef: {
      current: {
        view: { compositionStarted: true },
        getYDoc: () => local,
        mergeReloadState: (doc) => {
          assert.equal(doc.getText('md').length, 0)
          return false
        }
      }
    },
    pendingRef: { current: [pending] },
    reloadSeedRef: { current: null },
    reloadTimerRef: { current: null },
    setTimeout: (fn) => (context.reconcile = fn),
    clearTimeout() {},
    openFind() {},
    setDocumentVersion: () => assert.fail('an incompatible blank snapshot would rebuild the note'),
    emitPending() {
      for (const update of context.pendingRef.current.splice(0)) Y.applyUpdate(saved, update)
    },
    useImperativeHandle: (ref, create) => (ref.current = create())
  }
  try {
    runFragment(editor, 'const SAVE_DEBOUNCE_MS', 'export const NoteEditor', context)
    runFragment(editor, '  useImperativeHandle(', '  /** Merge pending local updates', context)
    context.ref.current.reload(b4a.toString(Y.encodeStateAsUpdate(empty), 'base64'), [])
    assert.equal(saved.getText('md').toString(), markdown)
    context.editorRef.current.view.compositionStarted = false
    context.reconcile()
    assert.equal(context.reloadSeedRef.current, null)
    assert.equal(local.getText('md').toString(), markdown + '\nPending edit')
    assert.equal(saved.getText('md').toString(), local.getText('md').toString())
  } finally {
    empty.destroy()
    local.destroy()
    saved.destroy()
  }
})

test('a Reading rebuild restores the current mode and reading position without saving', () => {
  const original = new Y.Doc()
  const refreshed = new Y.Doc()
  original.getText('md').insert(0, 'Before refresh')
  refreshed.getText('md').insert(0, '# Updated\n\nReading body')
  const activeElement = {}
  const mounts = []
  const sent = []
  const ref = (current) => ({ current })
  const ctx = {
    Y,
    b4a,
    document: { activeElement },
    explicitBodyEditRef: ref(false),
    parentRef: ref({
      contains: (element) => element === activeElement,
      addEventListener() {},
      removeEventListener() {}
    }),
    editorRef: ref(null),
    timerRef: ref(null),
    pendingRef: ref([]),
    reloadSeedRef: ref(null),
    reloadPositionRef: ref(null),
    modeRef: ref('live'),
    focusOnMount: true,
    documentVersion: 0,
    spaceId: 'space',
    noteId: 'note',
    initialText: original.getText('md').toString(),
    initialState: b4a.toString(Y.encodeStateAsUpdate(original), 'base64'),
    infoListeners: ref([]),
    loadNotePosition: () => null,
    emitPending: () => sent.push(...ctx.pendingRef.current.splice(0)),
    useEffect: (effect) => (ctx.cleanup = effect()),
    createEditor: ({ doc, options }) => {
      const mounted = {
        mode: options.mode,
        allowBodyClear: options.allowBodyClear,
        text: doc.getText('md').toString(),
        focused: false,
        view: {
          state: { selection: { main: { anchor: 1, head: 4 } }, doc: { length: 12 } },
          scrollDOM: { scrollTop: 0 },
          hasFocus: false,
          dispatch() {}
        },
        getPosition: () => ({ line: 3, anchor: 1, head: 4 }),
        restorePosition: (position) => (mounted.position = position),
        focus: () => (mounted.focused = true),
        getYDoc: () => doc,
        setSpellCheck() {},
        setShowCursors() {},
        setPresenceUser() {},
        destroy() {}
      }
      mounts.push(mounted)
      return mounted
    }
  }
  for (const name of [
    'webImages',
    'originalImages',
    'spellCheck',
    'disabled',
    'showCursors',
    'displayName',
    'personId'
  ])
    ctx[name + 'Ref'] = ref(undefined)
  const mount = () =>
    runFragment(
      editor,
      '  useEffect(() => {\n    if (!parentRef.current)',
      '  useEffect(() => {\n    editorRef.current?.setMode',
      ctx
    )
  try {
    runFragment(editor, 'const SAVE_DEBOUNCE_MS', 'export const NoteEditor', ctx)
    mount()
    ctx.reloadSeedRef.current = { state: b4a.toString(Y.encodeStateAsUpdate(refreshed), 'base64'), pending: [] }
    ctx.modeRef.current = 'reading'
    ctx.cleanup()
    mount()
    assert.equal(mounts[1].mode, 'reading')
    assert.equal(mounts[1].text, refreshed.getText('md').toString())
    assert.deepEqual({ ...mounts[1].position }, { line: 3, anchor: 1, head: 4 })
    assert.equal(mounts[1].focused, true)
    assert.deepEqual(sent, [])
    const deleteKey = { isUserEvent: (name) => name === 'delete' }
    assert.equal(mounts[1].allowBodyClear(deleteKey), false, 'Reading does not accept typing in the hidden editor')
    ctx.modeRef.current = 'live'
    assert.equal(mounts[1].allowBodyClear(deleteKey), true)
    ctx.document.activeElement = {}
    assert.equal(mounts[1].allowBodyClear(deleteKey), false, 'background input cannot clear the body')
    ctx.document.activeElement = activeElement
    ctx.modeRef.current = 'reading'
    ctx.reloadSeedRef.current = { state: 'AAA=', pending: [] }
    ctx.cleanup()
    mount()
    assert.equal(mounts[2].mode, 'reading')
    assert.equal(mounts[2].text, refreshed.getText('md').toString(), 'a late empty seed cannot blank the rebuild')
    assert.deepEqual(sent, [])
    ctx.cleanup()
  } finally {
    original.destroy()
    refreshed.destroy()
  }
})

test('a failed load for an old tab leaves the current note mounted', async () => {
  const ctx = {
    useCallback: (callback) => callback,
    call: async () => {
      throw new Error('old tab closed')
    },
    spaceIdRef: { current: 'space' },
    noteIdRef: { current: 'new' },
    pendingSavesRef: { current: new Set() },
    setSelectedNote: () => assert.fail('the current note was unmounted'),
    releaseTitle() {},
    setError() {},
    saveQueue: {}
  }
  runFragment(app, '  const loadNote = useCallback(', '  const flushBody =', ctx)
  assert.equal(await runInNewContext("loadNote('space', 'old')", ctx), null)
})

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

test('space access and sharing a note have distinct names and targets', () => {
  assert.match(read('shell/TitleBar.tsx'), /aria-label="Manage space access"[\s\S]*?run\('space.share'\)/)
  assert.match(read('shell/EditorPane.tsx'), /aria-label="Share or export note"[\s\S]*?run\('note.export'\)/)
  assert.match(read('shell/NoteList.tsx'), /className="button-primary notes-new"[\s\S]*?onClick=\{onNewNote\}/)
})

test('desktop toolbar renders mixed formatting, block style and shortcut labels', () => {
  let expanded = false
  const React = {
    useState: () => [
      expanded,
      (change) => {
        expanded = change(expanded)
      }
    ],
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
  const render = () => loaded.FormatToolbar({ context: { formatting: { bold: 'mixed', heading6: true, link: true } } })
  const compact = render()
  assert.ok(compact.children[0].length < formatToolbar.DESKTOP_TOOLBAR.length)
  assert.equal(compact.children[1].props['aria-expanded'], false)
  compact.children[1].props.onClick()
  const view = render()
  assert.equal(view.children[0].length, formatToolbar.DESKTOP_TOOLBAR.length)
  assert.equal(view.children[1].props['aria-expanded'], true)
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

const editorLookup = app.slice(app.indexOf('function editorFor('), app.indexOf('export default function App()'))
const effectStart = app.indexOf('  useEffect(() => {\n    const pending = pendingJumpRef.current')
const pendingJumpEffect = stripTypeScriptTypes(
  editorLookup + app.slice(effectStart, app.indexOf('  async function goInHistory', effectStart))
)

test('space updates refresh access for the selected space and other spaces', async () => {
  const handler = app.indexOf("if (name === 'space.changed')")
  const effect = app.slice(
    app.lastIndexOf('  useEffect(() => {', handler),
    app.indexOf('\n\n  // Record every note', handler)
  )
  const pending = new Set()
  const notices = []
  const main = { spaceId: 'main', role: 'admin', writable: true, access: 'edit' }
  const other = { spaceId: 'other', role: 'editor', writable: true, access: 'edit' }
  const viewer = { spaceId: 'main', role: 'viewer', writable: true, access: 'viewer' }
  const waiting = { spaceId: 'other', role: null, writable: false, access: 'waiting' }
  let upstream = [main, other]
  let spaces = upstream
  let event
  let cleanup
  let calls = 0
  const fetched = []
  const context = {
    useEffect: (run) => (cleanup = run()),
    onEvent: (callback) => {
      event = callback
      return () => (event = undefined)
    },
    spaceIdRef: { current: 'main' },
    selectedFolderIdRef: { current: null },
    setSpaces: (update) => (spaces = update(spaces)),
    loadSpaces: async () => {
      calls++
      spaces = upstream
    },
    loadFolders: async (id) => fetched.push(id),
    loadNotes() {},
    loadSpaceNotes() {},
    loadDevices() {},
    flushForQuit() {},
    addToast: ({ message }) => notices.push(message),
    reloadOpenNote() {},
    spaceAccessMessage: (access) => access,
    setTimeout: (callback) => (pending.add(callback), callback),
    clearTimeout: (callback) => pending.delete(callback)
  }
  runInNewContext(stripTypeScriptTypes(effect), context)

  upstream = [main, waiting]
  event('space.changed', { spaceId: 'other' })
  event('space.changed', { spaceId: 'other' })
  assert.equal(pending.size, 1)
  for (const run of pending) run()
  pending.clear()
  assert.deepEqual(spaces, [main, waiting])
  assert.equal(calls, 1)
  assert.deepEqual(fetched, [], 'an unselected space does not reload the current folders')

  upstream = [viewer, waiting]
  event('space.changed', { spaceId: 'main' })
  for (const run of pending) run()
  pending.clear()
  assert.deepEqual(spaces, [viewer, waiting])
  assert.deepEqual(fetched, ['main'])
  event('spaces.changed', { spaceId: 'other', access: 'person-removed' })
  assert.deepEqual(notices, ['person-removed'])
  event('space.changed', { spaceId: 'other' })
  cleanup()
  assert.equal(event, undefined)
  assert.equal(pending.size, 0)
})

test('a cross-note heading jump waits for the new note’s preferred mode', () => {
  const jumps = []
  const context = {
    useEffect: (run) => run(),
    pendingJumpRef: { current: { spaceId: 'space', noteId: 'next', heading: 'Details' } },
    selectedSpaceId: 'space',
    currentTabs: { active: 'next' },
    activeMode: 'live',
    openIn: 'reading',
    headingLineFor: () => 1,
    activeEditorRef: {
      current: {
        spaceId: 'space',
        noteId: 'next',
        getText: () => '# Details',
        scrollToLine: (line) => jumps.push(line)
      }
    }
  }
  runInNewContext(pendingJumpEffect, context)
  assert.deepEqual(jumps, [])
  assert.ok(context.pendingJumpRef.current)
  context.activeMode = 'reading'
  runInNewContext(pendingJumpEffect, context)
  assert.deepEqual(jumps, [1])
  assert.equal(context.pendingJumpRef.current, null)
})

test('a cross-note search jump waits for the preferred mode and the editor in the destination space', () => {
  const jumps = []
  const context = {
    useEffect: (run) => run(),
    pendingJumpRef: { current: { spaceId: 'destination', noteId: 'next', line: 7 } },
    selectedSpaceId: 'destination',
    currentTabs: { active: 'next' },
    activeMode: 'live',
    openIn: 'reading',
    activeEditorRef: { current: { spaceId: 'previous', noteId: 'next', scrollToLine: (line) => jumps.push(line) } }
  }
  runInNewContext(pendingJumpEffect, context)
  assert.deepEqual(jumps, [])
  context.activeMode = 'reading'
  runInNewContext(pendingJumpEffect, context)
  assert.deepEqual(jumps, [])
  assert.ok(context.pendingJumpRef.current)
  context.activeEditorRef.current.spaceId = 'destination'
  runInNewContext(pendingJumpEffect, context)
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
  const start = editor.indexOf(
    '  useEffect(() => {\n    if (!shortcuts) return\n    function onKey(event: KeyboardEvent)'
  )
  const end = editor.indexOf('\n  useEffect(', start + 1)
  const listeners = []
  let closed = 0
  const context = {
    shortcuts: false,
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
  }
  const effect = stripTypeScriptTypes(editor.slice(start, end))
  runInNewContext(effect, context)
  assert.equal(listeners.length, 0, 'the idle pane of split view ignores the find keys')
  runInNewContext(effect, { ...context, shortcuts: true })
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

test('the always-mounted link preview does not count as an open dialog', () => {
  // App shortcuts and Find stop while any [role=dialog] exists, so this box would disable them for every open note.
  const hover = fs.readFileSync(new URL('../../../packages/editor/src/wikilink-hover.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(hover, /setAttribute\('role', '(alert)?dialog'\)/)
})
