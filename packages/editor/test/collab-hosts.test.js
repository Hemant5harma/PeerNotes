const test = require('brittle')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { transformSync } = require('esbuild')

const root = path.resolve(__dirname, '../../..')
const desktop = source('apps/desktop/src/App.tsx')
const mobile = source('apps/mobile/src/screens/Editor.tsx')
const noteEditor = source('apps/desktop/src/components/NoteEditor.tsx')
const bridgeModules = Promise.all([import('../src/bridge.ts'), import('yjs')])
const saveQueueModule = import('../../../apps/mobile/src/saveQueue.ts')

function source(file) {
  return fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n')
}

function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

// Exercise the actual host callbacks with RPCs, React effects and timers supplied
// by the harness, without launching Electron or a React Native WebView.
function runFragment(text, start, end, context, exposed = '') {
  const from = text.indexOf(start)
  const to = text.indexOf(end, from + start.length)
  if (from < 0 || to < 0) throw new Error('Host callback boundaries changed')
  const code = text.slice(from, to) + (exposed ? `\nglobalThis.exposed = ${exposed}` : '')
  vm.runInNewContext(transformSync(code, { loader: 'tsx', format: 'cjs' }).code, context)
  return context.exposed
}

class ApiError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

function pollHarness(call) {
  const applied = []
  const context = {
    selectedSpaceId: 'space',
    selectedNoteId: 'note',
    selectedNote: {},
    spaceIdRef: { current: 'space' },
    noteIdRef: { current: 'note' },
    editorRef: {
      current: {
        spaceId: 'space',
        noteId: 'note',
        encodeStateVector: () => 'vector',
        applyRemoteUpdate: (u) => applied.push(u)
      }
    },
    reloadRef: { current: null },
    reloadEpochRef: { current: 0 },
    call,
    ApiError,
    setInterval: (fn) => {
      context.poll = fn
    },
    clearInterval: () => {},
    useEffect: (fn) => {
      context.cleanup = fn()
    }
  }
  runFragment(desktop, '  // Catch missed push events', '  const reloadOpenNote', context)
  return { context, applied }
}

test('desktop safety poll sends the state vector and applies only the returned diff', async (t) => {
  const calls = []
  const { context, applied } = pollHarness(async (method, params) => {
    calls.push({ method, ...params })
    return { update: 'delta' }
  })
  await context.poll()
  t.alike(calls, [{ method: 'notes.diff', spaceId: 'space', noteId: 'note', stateVector: 'vector' }])
  t.alike(applied, ['delta'])
  context.cleanup()
})

test('desktop drops polls invalidated by reload, space switch, or unmount', async (t) => {
  for (const invalidate of [
    (ctx) => {
      ctx.reloadEpochRef.current++
    },
    (ctx) => {
      ctx.spaceIdRef.current = 'another-space'
    },
    (ctx) => {
      ctx.cleanup()
    }
  ]) {
    let finish
    const { context, applied } = pollHarness(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const poll = context.poll()
    invalidate(context)
    finish({ update: 'stale' })
    await poll
    t.alike(applied, [])
  }
})

test('desktop does not poll or reload the previous editor while the next note loads', async (t) => {
  const { context, applied } = pollHarness(() => t.fail('polled with the previous note state vector'))
  context.editorRef.current.noteId = 'previous-note'
  await context.poll()
  t.alike(applied, [])
  context.useCallback = (fn) => fn
  context.setError = () => {}
  const reload = runFragment(
    desktop,
    '  const reloadOpenNote',
    '  useEffect(() => {\n    function onBlur',
    context,
    'reloadOpenNote'
  )
  await reload('space', 'note')
  t.is(context.reloadRef.current, null)
})

test('desktop reload requests full cached state and retains edits acknowledged during the read', async (t) => {
  let finish
  const calls = []
  const applied = []
  const pending = { spaceId: 'space', noteId: 'note', update: 'pending' }
  const context = {
    useCallback: (fn) => fn,
    editorRef: { current: { spaceId: 'space', noteId: 'note', reload: (...args) => applied.push(args) } },
    pendingSavesRef: { current: new Set([pending]) },
    reloadRef: { current: null },
    reloadEpochRef: { current: 0 },
    spaceIdRef: { current: 'space' },
    noteIdRef: { current: 'note' },
    setError: (err) => t.fail(err),
    userMessage: String,
    call: (method, params) => {
      calls.push({ method, ...params })
      return new Promise((resolve) => {
        finish = resolve
      })
    }
  }
  const reload = runFragment(
    desktop,
    '  const reloadOpenNote',
    '  useEffect(() => {\n    function onBlur',
    context,
    'reloadOpenNote'
  )
  const loading = reload('space', 'note')
  context.pendingSavesRef.current.delete(pending)
  context.reloadRef.current.updates.push('typed-during-read')
  finish({ update: 'fresh', ydoc: 'stale' })
  await loading
  t.alike(plain(calls), [{ method: 'notes.diff', spaceId: 'space', noteId: 'note', stateVector: 'AA==' }])
  t.alike(plain(applied), [['fresh', ['pending', 'typed-during-read']]])
})

for (const code of ['NOT_READY']) {
  test('desktop reload reports ' + code + ' without losing pending edits', async (t) => {
    const calls = []
    const applied = []
    const errors = []
    const context = {
      useCallback: (fn) => fn,
      ApiError,
      editorRef: { current: { spaceId: 'space', noteId: 'note', reload: (...args) => applied.push(args) } },
      pendingSavesRef: { current: new Set([{ spaceId: 'space', noteId: 'note', update: 'pending' }]) },
      reloadRef: { current: null },
      reloadEpochRef: { current: 0 },
      spaceIdRef: { current: 'space' },
      noteIdRef: { current: 'note' },
      setError: (err) => errors.push(err),
      userMessage: (err) => err.code,
      call: async (method, params) => {
        calls.push({ method, ...params })
        if (method === 'notes.diff') throw new ApiError(code)
        return {}
      }
    }
    const reload = runFragment(
      desktop,
      '  const reloadOpenNote',
      '  useEffect(() => {\n    function onBlur',
      context,
      'reloadOpenNote'
    )
    await reload('space', 'note')
    t.alike(plain(calls), [{ method: 'notes.diff', spaceId: 'space', noteId: 'note', stateVector: 'AA==' }])
    t.alike(plain(applied), [])
    t.alike(errors, [code])
    t.is(context.reloadRef.current, null)
  })
}

test('desktop close waits for journal acknowledgement and closes only once', async (t) => {
  const calls = []
  let acknowledge
  const saving = new Promise((resolve) => {
    acknowledge = resolve
  })
  const context = {
    boundRef: { current: { spaceId: 'space', noteId: 'note' } },
    savesRef: { current: new Set() },
    reloadTimerRef: { current: null },
    call: async (method) => {
      calls.push(method)
    },
    ApiError,
    addToast: (err) => t.fail(err.message),
    clearTimeout,
    emitPending: () => {
      context.savesRef.current.add(saving)
    },
    window: {
      addEventListener: (_event, fn) => {
        context.unload = fn
      },
      removeEventListener: () => {}
    },
    useEffect: (fn) => {
      context.cleanup = fn()
    }
  }
  runFragment(
    noteEditor,
    '  useEffect(() => {\n    const bound = boundRef.current',
    '  useEffect(() => {\n    if (!parentRef.current)',
    context
  )
  context.unload()
  context.cleanup()
  await Promise.resolve()
  t.alike(calls, ['notes.open'])
  acknowledge()
  await new Promise((resolve) => setImmediate(resolve))
  t.alike(calls, ['notes.open', 'notes.close'])
})

test('desktop rebuild replaces the doc, preserves pending edits and keeps the 50 ms flush', async (t) => {
  const [, Y] = await bridgeModules
  const b4a = require('b4a')
  const saved = new Y.Doc()
  saved.getText('md').insert(0, 'saved')
  const local = new Y.Doc()
  Y.applyUpdate(local, Y.encodeStateAsUpdate(saved))
  const vector = Y.encodeStateVector(local)
  local.getText('md').insert(0, 'pending ')
  const pending = Y.encodeStateAsUpdate(local, vector)
  const ref = (current = null) => ({ current })
  const infoEvents = []
  const context = {
    Y,
    b4a,
    documentVersion: 1,
    useEffect: (fn) => {
      context.cleanup = fn()
    },
    parentRef: ref({ addEventListener: () => {}, removeEventListener: () => {}, contains: () => false }),
    document: { activeElement: null },
    focusOnMount: true,
    timerRef: ref(),
    pendingRef: ref([]),
    editorRef: ref(),
    infoListeners: ref(new Set([(event) => infoEvents.push(event)])),
    reloadSeedRef: ref({ state: b4a.toString(Y.encodeStateAsUpdate(saved), 'base64'), pending: [pending] }),
    reloadPositionRef: ref(),
    initialState: '',
    initialText: 'stale text',
    spaceId: 'space',
    noteId: 'note',
    loadNotePosition: () => undefined,
    modeRef: ref('live'),
    webImagesRef: ref(false),
    originalImagesRef: ref(false),
    spellCheckRef: ref(false),
    disabledRef: ref(false),
    showCursorsRef: ref(false),
    displayNameRef: ref('Me'),
    personIdRef: ref('person'),
    getNoteTitlesRef: ref(),
    onContextRef: ref(),
    setTimeout: (_fn, ms) => {
      context.delay = ms
      return 1
    },
    clearTimeout: () => {},
    emitPending: () => {
      context.emitted = context.pendingRef.current.splice(0)
    },
    createEditor: ({ doc }) => ({
      getYDoc: () => doc,
      getPosition: () => ({ line: 1, anchor: 0, head: 0 }),
      focus: () => {},
      destroy: () => {},
      setSpellCheck: () => {},
      setShowCursors: () => {},
      setPresenceUser: () => {},
      view: { state: { selection: { main: { anchor: 0, head: 0 } } }, scrollDOM: { scrollTop: 0 }, hasFocus: false }
    })
  }
  const origin = runFragment(noteEditor, 'const SAVE_DEBOUNCE_MS', 'export const NoteEditor', context, 'REMOTE_ORIGIN')
  runFragment(
    noteEditor,
    '  useEffect(() => {\n    if (!parentRef.current)',
    '  useEffect(() => {\n    editorRef.current?.setMode',
    context
  )
  const doc = context.editorRef.current.getYDoc()
  t.is(doc.getText('md').toString(), 'pending saved')
  t.is(context.pendingRef.current.length, 0, 'replaying pending updates does not echo')
  t.alike(infoEvents, ['change'], 'a rebuilt editor refreshes the note info')
  doc.transact(() => doc.getText('md').insert(0, 'remote '), origin)
  t.is(context.pendingRef.current.length, 0, 'remote updates do not echo')
  doc.getText('md').insert(0, 'new ')
  t.alike(infoEvents, ['change', 'change', 'change'], 'local and remote text changes refresh the note info')
  t.is(context.delay, 50)
  context.reloadSeedRef.current = { state: '', pending: [] }
  context.cleanup()
  t.is(context.emitted.length, 1, 'cleanup still flushes immediately')
  t.is(context.reloadSeedRef.current.pending.length, 1, 'typing before rebuild is retained')
  saved.destroy()
  local.destroy()
})

async function desktopReloadHarness(t) {
  const [, Y] = await bridgeModules
  const { Editor } = await import('../src/editor.ts')
  const b4a = require('b4a')
  const saved = new Y.Doc()
  saved.getText('md').insert(0, 'saved')
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(saved))
  const text = doc.getText('md')
  const undo = new Y.UndoManager(text)
  const editor = Object.assign(Object.create(Editor.prototype), {
    ydoc: doc,
    remoteQueue: [],
    remoteTimer: null,
    view: { compositionStarted: false }
  })
  const context = {
    Y,
    b4a,
    ref: {},
    boundRef: { current: { noteId: 'note', spaceId: 'space' } },
    editorRef: { current: editor },
    reloadSeedRef: { current: null },
    reloadTimerRef: { current: null },
    pendingRef: { current: [] },
    timerRef: { current: null },
    emitPending() {},
    setTimeout: (fn) => (context.resumeReload = fn),
    clearTimeout() {},
    rebuilds: 0,
    setDocumentVersion: () => context.rebuilds++,
    openFind() {},
    useImperativeHandle: (ref, create) => (ref.current = create())
  }
  const origin = runFragment(noteEditor, 'const SAVE_DEBOUNCE_MS', 'export const NoteEditor', context, 'REMOTE_ORIGIN')
  runFragment(noteEditor, '  useImperativeHandle(', '  /** Merge pending local updates', context)
  t.teardown(() => {
    undo.destroy()
    doc.destroy()
    saved.destroy()
  })
  const encode = (update) => b4a.toString(update, 'base64')
  return {
    Y,
    doc,
    text,
    undo,
    saved,
    editor,
    context,
    origin,
    reload: (pending = []) => context.ref.current.reload(encode(Y.encodeStateAsUpdate(saved)), pending.map(encode))
  }
}

test('desktop reload keeps undo and redo for local edits when the refreshed state can merge', async (t) => {
  const { Y, doc, text, undo, saved, editor, context, origin, reload } = await desktopReloadHarness(t)
  const savedVector = Y.encodeStateVector(doc)
  text.insert(0, 'local ')
  const pending = Y.encodeStateAsUpdate(doc, savedVector)
  saved.getText('md').insert(5, ' remote')
  const rejected = new Y.Doc()
  t.teardown(() => rejected.destroy())
  Y.applyUpdate(rejected, Y.encodeStateAsUpdate(saved))
  rejected.getText('md').insert(0, 'rejected ')

  editor.view.compositionStarted = true
  editor.applyRemoteUpdate(Y.encodeStateAsUpdate(rejected), origin)
  reload([pending])
  t.is(text.toString(), 'local saved', 'reload waits for composition')
  editor.view.compositionStarted = false
  context.resumeReload()

  t.is(context.rebuilds, 0, 'the reload keeps the current editor')
  t.is(text.toString(), 'local saved remote')
  t.is(editor.remoteQueue.length, 0, 'old queued live updates cannot reintroduce rejected state')
  undo.undo()
  t.is(text.toString(), 'saved remote', 'undo removes only the local edit')
  undo.redo()
  t.is(text.toString(), 'local saved remote')
})

test('desktop reload still rebuilds when the refreshed state drops a live deletion', async (t) => {
  const { Y, text, saved, editor, context, origin, reload } = await desktopReloadHarness(t)
  const rejected = new Y.Doc()
  t.teardown(() => rejected.destroy())
  Y.applyUpdate(rejected, Y.encodeStateAsUpdate(saved))
  rejected.getText('md').delete(0, 1)
  editor.applyRemoteUpdate(Y.encodeStateAsUpdate(rejected), origin)
  t.is(text.toString(), 'aved')

  reload()

  t.is(context.rebuilds, 1, 'an absent deletion requires replacement even when state vectors match')
})

test('Android reload targets only the requested space and notes', async (t) => {
  let reloads = 0
  const context = {
    useCallback: (fn) => fn,
    spaceId: 'space',
    noteId: 'note',
    reloadNote: () => {
      reloads++
    }
  }
  const onReload = runFragment(
    mobile,
    '  const onReload = useCallback',
    "  useBackendEvent('note.reload'",
    context,
    'onReload'
  )
  onReload({ spaceId: 'other-space' })
  onReload({ spaceId: 'space', noteIds: ['other-note'] })
  onReload({ spaceId: 'space', noteIds: [] })
  t.is(reloads, 0)
  onReload({ spaceId: 'space', noteIds: ['note'] })
  onReload({ spaceId: 'space' })
  t.is(reloads, 2)
})

test('Android mount and unmount call open and close', async (t) => {
  {
    const calls = []
    let acknowledge
    const context = {
      useEffect: (fn) => {
        context.cleanup = fn()
      },
      spaceId: 'space',
      noteId: 'note',
      mountedRef: { current: true },
      reloadingRef: { current: false },
      photoWaitersRef: { current: new Map() },
      reloadReadyRef: { current: null },
      noteRef: { current: { name: 'N' } },
      persistRecovery: () => calls.push('journal'),
      leavingAfterSaveRef: { current: false },
      flushRef: {
        current: () =>
          new Promise((resolve) => {
            acknowledge = resolve
          })
      },
      call: async (method) => {
        calls.push(method)
      },
      ApiError,
      applyError: (err) => t.fail(String(err)),
      userMessage: String
    }
    runFragment(
      mobile,
      '  useEffect(() => {\n    mountedRef.current = true',
      '  useEffect(() => {\n    return registerFlush',
      context
    )
    context.cleanup()
    await Promise.resolve()
    t.alike(calls, ['notes.open', 'journal'])
    acknowledge(false)
    await new Promise((resolve) => setImmediate(resolve))
    t.alike(calls, ['notes.open', 'journal', 'notes.close'])
  }
})

test('Android ignores an initial read that races a reload or unmount', async (t) => {
  const { createSaveQueue } = await saveQueueModule
  for (const state of ['reloading', 'unmounted', 'already-loaded']) {
    let finish
    const context = {
      useCallback: (fn) => fn,
      spaceId: 'space',
      noteId: 'note',
      draft: false,
      mountedRef: { current: true },
      reloadingRef: { current: false },
      noteRef: { current: null },
      saveQueue: createSaveQueue(),
      notePreviewWriter: () => () => {},
      setLoadIssue: () => {},
      recoveryJournal: { read: () => ({ title: null, updates: [] }) },
      call: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
      applyError: () => {},
      setNote: () => t.fail('stale read replaced editor state')
    }
    const load = runFragment(
      mobile,
      '  const loadNote = useCallback',
      '  useEffect(() => {\n    void loadNote()',
      context,
      'loadNote'
    )
    context.saveQueue.add(['unsaved'])
    const loading = load()
    if (state === 'reloading') context.reloadingRef.current = true
    if (state === 'unmounted') context.mountedRef.current = false
    if (state === 'already-loaded') context.noteRef.current = { ydoc: 'fresh' }
    finish({ ydoc: 'stale' })
    await loading
    t.alike(context.saveQueue.snapshot(), ['unsaved'])
  }
})

for (const code of [null, 'NOT_READY']) {
  test(
    code
      ? 'Android reload reports an unavailable snapshot'
      : 'Android reload replays peer deltas after opening the snapshot',
    async (t) => {
      const { createSaveQueue } = await saveQueueModule
      const saveQueue = createSaveQueue()
      const reloadingRef = { current: false }
      const replies = new Map()
      saveQueue.add(['inflight'])
      const sending = saveQueue.drain(
        (update) => new Promise((resolve) => replies.set(update, resolve)),
        () => {},
        () => !reloadingRef.current
      )
      saveQueue.add(['waiting'])
      t.alike([...replies.keys()], ['inflight', 'waiting'])
      const messages = []
      const calls = []
      const errors = []
      const context = {
        useCallback: (fn) => fn,
        spaceId: 'space',
        noteId: 'note',
        ApiError,
        setTimeout,
        clearTimeout,
        FLUSH_ACK_TIMEOUT_MS: 1000,
        reloadingRef,
        leavePendingRef: { current: false },
        uploadsRef: { current: 0 },
        flushRequestRef: { current: 0 },
        reloadAgainRef: { current: false },
        reloadErrorRef: { current: null },
        reloadNoteRef: { current: null },
        saveQueue,
        webVersionRef: { current: 0 },
        rendererLostRef: { current: false },
        photoWaitersRef: { current: new Map() },
        reloadReadyRef: { current: null },
        reloadPendingRef: { current: [] },
        openedRef: { current: true },
        mountedRef: { current: true },
        queuedRemoteRef: { current: ['rejected-live-state'] },
        isHandwritten: (await import('../../shared/src/ink.ts')).isHandwritten,
        noteRef: { current: { ydoc: 'stale', name: 'N', body: 'Existing text' } },
        postToWebRef: {
          current: (type, payload) => {
            messages.push({ type, payload })
          }
        },
        call: async (method, params) => {
          calls.push({ method, ...params })
          if (method === 'notes.diff' && code) throw new ApiError(code)
          return method === 'notes.diff' ? { update: 'fresh', ydoc: 'stale' } : { ydoc: 'unused', name: 'N' }
        },
        setWebReady: (ready) => {
          context.ready = ready
        },
        setWebOpened: (opened) => {
          context.opened = opened
        },
        setWebVersion: (version) => {
          context.version = version
        },
        setNote: (note) => {
          context.note = note
        },
        applyError: (err) => errors.push(err),
        userMessage: (err) => err.code,
        sendPending: () => {}
      }
      const reload = runFragment(
        mobile,
        '  const reloadNote = useCallback',
        '  const onRendererGone = useCallback',
        context,
        'reloadNote'
      )
      const receivePeerUpdate = runFragment(
        mobile,
        '  const onRemoteUpdate = useCallback',
        "  useBackendEvent('note.remoteUpdate'",
        { ...context, postToWeb: context.postToWebRef.current },
        'onRemoteUpdate'
      )
      const peerEdit = (update, noteId = 'note') => receivePeerUpdate({ spaceId: 'space', noteId, update })
      const loading = reload()
      t.is(messages[0].payload.name, 'prepareReload')
      peerEdit('during-prepare')
      peerEdit('unrelated', 'other')
      saveQueue.add(['webview-batch'])
      replies.get('waiting')()
      await Promise.resolve()
      t.alike(saveQueue.snapshot(), ['inflight', 'webview-batch'])
      replies.get('inflight')()
      await sending
      t.absent(replies.has('webview-batch'), 'reload pauses admissions as the window frees up')
      context.reloadReadyRef.current.finish(true)
      await Promise.resolve()
      peerEdit('during-snapshot')
      await loading
      t.alike(plain(calls), [{ method: 'notes.diff', spaceId: 'space', noteId: 'note', stateVector: 'AA==' }])
      if (code === 'NOT_READY') {
        t.is(context.reloadErrorRef.current, code)
        t.is(context.reloadingRef.current, false)
        t.is(context.noteRef.current.ydoc, 'stale')
        return
      }
      t.alike(errors, [null])
      t.alike(plain(context.reloadPendingRef.current), ['inflight', 'waiting', 'webview-batch'])
      t.is(context.ready, false)
      t.is(context.opened, false)
      t.is(context.version, 1)
      peerEdit('during-remount')
      t.is(messages.length, 1, 'peer updates wait for the new WebView')
      runFragment(mobile, '  // Open the note in the editor', '  const reloadNote =', {
        ...context,
        webReady: true,
        note: context.note,
        draft: false,
        getWrappedCodeLines: () => [4],
        flushTitle: async () => {},
        postToWeb: context.postToWebRef.current,
        useEffect: (fn) => fn()
      })
      t.alike(plain(messages.slice(1)), [
        {
          type: 'open',
          payload: {
            stateB64: 'fresh',
            pendingUpdates: ['inflight', 'waiting', 'webview-batch'],
            wrappedCodeLines: [4]
          }
        },
        ...['during-prepare', 'during-snapshot', 'during-remount'].map((updateB64) => ({
          type: 'applyRemote',
          payload: { updateB64 }
        }))
      ])
      t.is(context.queuedRemoteRef.current.length, 0)
      t.is(context.note.ydoc, 'fresh')
      t.is(context.note.name, 'N', 'reload retains note metadata')
    }
  )
}

function fakeBridge(createBridgeCore, Y) {
  const doc = new Y.Doc()
  const messages = []
  const locals = []
  const editor = {
    view: { compositionStarted: false, contentDOM: {} },
    getYDoc: () => doc,
    getText: () => doc.getText('md').toString(),
    setReadOnly: (on) => {
      editor.readOnly = on
    },
    applyRemoteUpdate: (update, origin) => Y.applyUpdate(doc, update, origin)
  }
  const controller = createBridgeCore({
    editor,
    onLocalUpdate: (update) => {
      locals.push(update)
      messages.push({ type: 'localUpdate' })
    },
    postToHost: (msg) => messages.push(msg),
    applyTheme: () => {},
    setToolbar: () => {},
    blurActive: () => {},
    setNoteTitles: () => {}
  })
  return { controller, doc, editor, messages, locals }
}

test('WebView batches at 50 ms and does not echo seeded or remote updates', async (t) => {
  const [{ createBridgeCore }, Y] = await bridgeModules
  const host = fakeBridge(createBridgeCore, Y)
  const seed = new Y.Doc()
  seed.getText('md').insert(0, 'seed')
  host.controller.handle({
    type: 'open',
    payload: { stateB64: Buffer.from(Y.encodeStateAsUpdate(seed)).toString('base64') }
  })
  seed.getText('md').insert(0, 'remote ')
  host.controller.handle({
    type: 'applyRemote',
    payload: { updateB64: Buffer.from(Y.encodeStateAsUpdate(seed)).toString('base64') }
  })
  host.doc.getText('md').insert(0, 'one ')
  host.doc.getText('md').insert(0, 'two ')
  await new Promise((resolve) => setTimeout(resolve, 100))
  t.is(host.locals.length, 1)
  const delta = new Y.Doc()
  Y.applyUpdate(delta, Y.encodeStateAsUpdate(seed))
  Y.applyUpdate(delta, Buffer.from(host.locals[0], 'base64'))
  t.is(delta.getText('md').toString(), 'two one remote seed')
  host.controller.destroy()
  host.doc.destroy()
  seed.destroy()
  delta.destroy()
})

test('WebView reload waits for IME and replays local deltas into a fresh doc without echo', async (t) => {
  const [{ createBridgeCore }, Y] = await bridgeModules
  const old = fakeBridge(createBridgeCore, Y)
  const saved = new Y.Doc()
  saved.getText('md').insert(0, 'saved')
  const stateB64 = Buffer.from(Y.encodeStateAsUpdate(saved)).toString('base64')
  old.controller.handle({ type: 'open', payload: { stateB64 } })
  const rejected = new Y.Doc()
  Y.applyUpdate(rejected, Y.encodeStateAsUpdate(saved))
  rejected.getText('md').insert(5, ' rejected')
  old.controller.handle({
    type: 'applyRemote',
    payload: { updateB64: Buffer.from(Y.encodeStateAsUpdate(rejected)).toString('base64') }
  })
  old.editor.view.compositionStarted = true
  old.doc.getText('md').insert(0, 'local ')
  old.controller.handle({ type: 'command', payload: { name: 'prepareReload' } })
  t.not(old.editor.readOnly, true, 'composition stays editable until its final update')
  t.is(old.messages.length, 0)
  old.doc.getText('md').insert(0, 'IME ')
  old.editor.view.compositionStarted = false
  await new Promise((resolve) => setTimeout(resolve, 35))
  t.is(old.editor.readOnly, true)
  t.alike(
    old.messages.map((msg) => msg.type),
    ['localUpdate', 'reloadReady']
  )
  const fresh = fakeBridge(createBridgeCore, Y)
  fresh.controller.handle({ type: 'open', payload: { stateB64, pendingUpdates: old.locals } })
  t.is(fresh.doc.getText('md').toString(), 'IME local saved')
  t.is(fresh.locals.length, 0)
  for (const host of [old, fresh]) {
    host.controller.destroy()
    host.doc.destroy()
  }
  saved.destroy()
  rejected.destroy()
})
