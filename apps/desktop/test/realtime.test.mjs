import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const editor = read('../src/components/NoteEditor.tsx')
const app = read('../src/App.tsx')
const plain = (value) => JSON.parse(JSON.stringify(value))
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

// Execute the actual effects with controlled RPCs and component lifetimes.
function run(source, start, end, context) {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  assert.ok(from >= 0 && to > from, 'effect boundaries exist')
  const code = ts.transpileModule(source.slice(from, to), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  vm.runInNewContext(code, context)
}

// Switching notes, closing a tab and unmounting all retire the mounted editor.
// Its close must keep the original ids even after the next editor opens.
for (const cause of ['switch', 'tab close', 'unmount']) {
  const calls = []
  let acknowledge
  const saving = new Promise((resolve) => {
    acknowledge = resolve
  })
  const mount = (noteId) => {
    const ctx = {
      boundRef: { current: { spaceId: 'space', noteId } },
      savesRef: { current: new Set() },
      reloadTimerRef: { current: null },
      emitPending: () => ctx.savesRef.current.add(saving),
      call: async (method, params) => {
        calls.push({ method, ...params })
      },
      ApiError: Error,
      addToast: () => assert.fail('unexpected toast'),
      clearTimeout,
      window: {
        addEventListener: (_name, fn) => {
          ctx.unload = fn
        },
        removeEventListener() {}
      },
      useEffect: (fn) => {
        ctx.cleanup = fn()
      }
    }
    run(
      editor,
      '  useEffect(() => {\n    const bound = boundRef.current',
      '  useEffect(() => {\n    if (!parentRef.current)',
      ctx
    )
    return ctx
  }
  const first = mount('first')
  first.cleanup()
  const next = cause === 'switch' ? mount('next') : null
  first.unload()
  await flush()
  assert.equal(
    calls.some((c) => c.method === 'notes.close'),
    false,
    `${cause} waits for saving`
  )
  acknowledge()
  await flush()
  assert.deepEqual(
    calls.filter((c) => c.method === 'notes.close'),
    [{ method: 'notes.close', spaceId: 'space', noteId: 'first' }]
  )
  next?.cleanup()
  await flush()
}

// Poll with a real vector value from the mounted editor; apply only the diff.
{
  const calls = []
  const applied = []
  const ctx = {
    selectedSpaceId: 'space',
    selectedNoteId: 'note',
    selectedNote: {},
    spaceIdRef: { current: 'space' },
    noteIdRef: { current: 'note' },
    reloadRef: { current: null },
    reloadEpochRef: { current: 0 },
    editorRef: {
      current: {
        spaceId: 'space',
        noteId: 'note',
        encodeStateVector: () => 'vector',
        applyRemoteUpdate: (u) => applied.push(u)
      }
    },
    call: async (method, params) => {
      calls.push({ method, ...params })
      return { update: 'missing' }
    },
    ApiError: Error,
    useEffect: (fn) => {
      ctx.cleanup = fn()
    },
    setInterval: (fn, ms) => {
      ctx.poll = fn
      assert.equal(ms, 5000)
    },
    clearInterval() {}
  }
  run(app, '  // Catch missed push events', '  const reloadOpenNote', ctx)
  await ctx.poll()
  assert.deepEqual(plain(calls), [{ method: 'notes.diff', spaceId: 'space', noteId: 'note', stateVector: 'vector' }])
  assert.deepEqual(applied, ['missing'])
  ctx.cleanup()
}

// The default must survive document rebuilds before settings have loaded.
for (const setting of [undefined, true, false]) {
  const ctx = { showCursors: setting, useRef: (current) => ({ current }) }
  run(editor, '  const showCursorsRef =', '  const displayNameRef =', ctx)
  vm.runInNewContext('globalThis.show = showCursorsRef.current', ctx)
  assert.equal(ctx.show, setting !== false)
}

// Presence event subscriptions read the current editor ref after a reload.
{
  const first = []
  const rebuilt = []
  const ctx = {
    spaceId: 'space',
    noteId: 'note',
    editorRef: { current: { applyPresence: (u) => first.push(u) } },
    useEffect: (fn) => fn(),
    onEvent: (fn) => {
      ctx.event = fn
      return () => {}
    }
  }
  run(
    editor,
    '  useEffect(() => {\n    if (!spaceId || !noteId) return',
    '  useEffect(() => {\n    if (!personId)',
    ctx
  )
  ctx.event('presence.update', { spaceId: 'other', noteId: 'note', update: 'wrong' })
  ctx.event('presence.update', { spaceId: 'space', noteId: 'other', update: 'wrong' })
  ctx.event('presence.update', { spaceId: 'space', noteId: 'note', update: 'first' })
  ctx.editorRef.current = { applyPresence: (u) => rebuilt.push(u) }
  ctx.event('presence.update', { spaceId: 'space', noteId: 'note', update: 'rebuilt' })
  assert.deepEqual(first, ['first'])
  assert.deepEqual(rebuilt, ['rebuilt'])
}

console.log('PASS desktop realtime lifecycle, diff and presence regressions')
