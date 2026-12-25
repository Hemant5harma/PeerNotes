import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { aiReady, createWritingConsent, writingEdit, writingInput } from '../src/screens/ai/ai-writing.ts'
import { buildKeymap } from '../src/commands.ts'

// Drive the request hook without Electron, a real editor, or a provider.
// Only the React scheduling and toast boundary are substituted.
let currentHooks
globalThis.aiTestHooks = Object.fromEntries(
  ['useRef', 'useState', 'useCallback', 'useLayoutEffect'].map((method) => [
    method,
    (...args) => currentHooks[method](...args)
  ])
)
const modules = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/useAiWriting.ts')) {
      if (specifier === 'react')
        return {
          shortCircuit: true,
          url: 'data:text/javascript,export const {useRef,useState,useCallback,useLayoutEffect}=globalThis.aiTestHooks'
        }
      if (specifier === '../../hooks/useToasts')
        return {
          shortCircuit: true,
          url: 'data:text/javascript,export const useToasts=()=>({add:globalThis.aiTestToast})'
        }
    }
    return next(specifier, context)
  }
})
const { useAiWriting } = await import('../src/screens/ai/useAiWriting.ts')
modules.deregister()

function fixture({ shared = false, writable = true } = {}) {
  const calls = []
  const toasts = []
  const entries = new Map()
  const main = { noteId: 'note', folderId: 'folder', name: 'Example', body: 'draft text' }
  let info = { provider: 'openai', enabled: true, baseUrl: 'https://example.com/v1', hasKey: true, model: 'model' }
  let selection = { from: 0, to: 0, text: '' }
  let notesGet = () => ({ ...main })
  let versionFails = false
  let request = () => 'Revised text'
  const listeners = new Set()
  const editor = {
    noteId: main.noteId,
    spaceId: 'space',
    getText: () => main.body,
    getSelection: () => selection,
    subscribeInfo(subscriber) {
      listeners.add(subscriber)
      return () => listeners.delete(subscriber)
    },
    applyAiEdit(edit) {
      if (main.body.slice(edit.from, edit.to) !== edit.expected) return false
      main.body = main.body.slice(0, edit.from) + edit.insert + main.body.slice(edit.to)
      listeners.forEach((listen) => listen('change'))
      return true
    },
    flush() {},
    focus() {}
  }
  const src = { note: main, editor: { current: editor }, title: { current: { value: main.name } } }
  const options = {
    activePane: 'main',
    sources: { main: src, side: null },
    space: { spaceId: editor.spaceId, kind: shared ? 'shared' : 'personal', memberCount: shared ? 3 : 1 },
    writable,
    folders: [{ folderId: 'other', name: 'Other' }],
    flush: async () => {},
    hasUnsent: () => false,
    rename: async (_spaceId, _noteId, name) => {
      main.name = name
      src.title.current.value = name
    },
    openSettings: () => calls.push({ method: 'settings' }),
    refresh: () => {}
  }
  globalThis.requestAnimationFrame = (fn) => fn()
  globalThis.localStorage = {
    getItem: (key) => entries.get(key),
    setItem: (key, value) => entries.set(key, value)
  }
  globalThis.window = {
    peernotes: {
      async invoke(method, params) {
        calls.push({ method, params })
        if (versionFails && method === 'notes.saveVersion')
          return { ok: false, error: { code: 'INTERNAL', message: 'Unavailable' } }
        if (method === 'notes.move') main.folderId = params.folderId
        const result =
          method === 'ai.info'
            ? { ...info }
            : method === 'ai.run'
              ? await request(params)
              : method === 'notes.get'
                ? notesGet()
                : {}
        return { ok: true, result }
      }
    }
  }
  globalThis.aiTestToast = (toast) => toasts.push(toast)

  let index = 0
  let effects = []
  const slots = []
  const hooks = {
    useRef(value) {
      return (slots[index++] ??= { current: value })
    },
    useState(initial) {
      const slot = index++
      slots[slot] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [
        slots[slot].value,
        (value) => {
          slots[slot].value = typeof value === 'function' ? value(slots[slot].value) : value
        }
      ]
    },
    useCallback(fn, dependencies) {
      const slot = index++
      const before = slots[slot]
      if (before && dependencies.every((value, item) => value === before.dependencies[item])) return before.fn
      slots[slot] = { fn, dependencies }
      return fn
    },
    useLayoutEffect(effect, dependencies) {
      const slot = index++
      const before = slots[slot]
      if (before && dependencies && dependencies.every((value, item) => value === before.dependencies?.[item])) return
      effects.push(() => {
        before?.cleanup?.()
        slots[slot] = { dependencies, cleanup: effect() }
      })
    }
  }
  const draw = () => {
    currentHooks = hooks
    index = 0
    effects = []
    const result = useAiWriting(options)
    effects.forEach((effect) => effect())
    return result
  }
  return {
    draw,
    main,
    options,
    calls,
    toasts,
    entries,
    setProvider: (provider) => {
      info = { ...info, provider }
    },
    disable: () => {
      info = { ...info, enabled: false }
    },
    select: (from, to) => {
      selection = { from, to, text: main.body.slice(from, to) }
    },
    respond: (callback) => {
      request = callback
    },
    setSaved: (get) => {
      notesGet = get
    },
    failVersion: () => {
      versionFails = true
    },
    edit: (body) => {
      main.body = body
      listeners.forEach((listen) => listen('change'))
    }
  }
}

test('ChatGPT requires an active session and keeps shared-space consent separate by account', () => {
  const settings = { enabled: true, provider: 'chatgpt', model: 'vision-1', baseUrl: 'https://api.openai.com/v1' }
  assert.equal(aiReady(settings), false)
  const first = { ...settings, chatgpt: { signedIn: true, activeId: '0' } }
  assert.equal(aiReady(first), true)
  const consent = createWritingConsent(
    () => '',
    () => {}
  )
  consent.remember('space', first)
  assert.equal(consent.has('space', first), true)
  assert.equal(consent.has('space', { ...settings, chatgpt: { signedIn: true, activeId: '1' } }), false)
})

test('toolbar menu adapts to selection and opens settings when AI is off', async () => {
  const f = fixture()
  await f.draw().openMenu('main')
  assert.deepEqual(f.draw().menu.actions, ['tidy', 'summary', 'tasks', 'title', 'folder', 'grammar', 'translate'])
  f.select(0, 5)
  await f.draw().openMenu('main')
  assert.deepEqual(f.draw().menu.actions, ['grammar', 'shorten', 'expand', 'translate'])
  f.disable()
  await f.draw().openMenu('main')
  assert.equal(f.draw().menu, null)
  assert.equal(f.calls.at(-1).method, 'settings')
  assert.equal(buildKeymap(false).get('Ctrl+Shift+Y'), 'aiWriting.open')
})

test('apply rules preserve front matter, add sections, and replace only the selection', () => {
  const body = '---\r\nlabel: value\r\n---\r\nfirst second'
  const full = { from: 0, to: 0, text: '' }
  const summary = writingEdit(body, writingInput(body, full, 'summary'), 'summary', 'Points')
  assert.equal(summary.insert, '---\r\nlabel: value\r\n---\r\n## Summary\r\n\r\nPoints\r\n\r\nfirst second')
  const tasks = writingEdit(body, writingInput(body, full, 'tasks'), 'tasks', '- [ ] A task')
  assert.ok(tasks.insert.endsWith('\r\n\r\n## Tasks\r\n\r\n- [ ] A task\r\n'))
  const selection = { from: body.indexOf('second'), to: body.length, text: 'second' }
  const range = writingInput(body, selection, 'grammar')
  assert.equal(range.text, 'second')
  assert.equal(writingEdit(body, range, 'grammar', 'updated').insert, body.replace('second', 'updated'))
  assert.equal(writingInput(body, { from: 0, to: body.length, text: body }, 'grammar').text, 'first second')
})

async function apply(f) {
  const writing = f.draw()
  assert.equal(writing.dialog.view.phase, 'result')
  await writing.apply(writing.dialog.session, writing.dialog.view)
}

test('Apply saves a version once, changes a note, and offers guarded Undo', async () => {
  const f = fixture()
  await f.draw().start('main', 'grammar')
  await apply(f)
  assert.equal(f.main.body, 'Revised text')
  assert.equal(f.toasts.at(-1).message, 'Applied to the note.')
  f.toasts.at(-1).action.onClick()
  await setImmediate()
  assert.equal(f.main.body, 'draft text')

  f.respond(() => 'New title')
  await f.draw().start('main', 'title')
  await apply(f)
  assert.equal(f.main.name, 'New title')
  f.respond(() => 'other')
  await f.draw().start('main', 'folder')
  await apply(f)
  assert.equal(f.main.folderId, 'other')
  assert.equal(f.calls.filter(({ method }) => method === 'notes.saveVersion').length, 1)
})

test('a failed version save still allows Apply and Undo, while a viewer cannot apply', async () => {
  const f = fixture()
  f.failVersion()
  await f.draw().start('main', 'grammar')
  await apply(f)
  assert.equal(f.toasts.at(-1).message, 'Applied. Could not save a version.')
  f.toasts.at(-1).action.onClick()
  await setImmediate()
  assert.equal(f.main.body, 'draft text')

  const viewer = fixture({ writable: false })
  await viewer.draw().start('main', 'summary')
  assert.equal(viewer.draw().dialog.view.phase, 'result')
  await apply(viewer)
  assert.equal(viewer.main.body, 'draft text')
  assert.ok(!viewer.calls.some(({ method }) => method === 'notes.saveVersion'))
})

test('Apply refuses even when the edit is outside the selection or already persisted by another device', async () => {
  const f = fixture()
  f.select(0, 5)
  await f.draw().start('main', 'grammar')
  f.edit('draft new text')
  await apply(f)
  assert.equal(f.main.body, 'draft new text')
  assert.equal(f.draw().dialog.view.message, 'This note changed. Run it again.')

  await f.draw().start('main', 'grammar')
  f.setSaved(() => ({ ...f.main, body: 'A remote edit' }))
  await apply(f)
  assert.equal(f.main.body, 'draft new text')
  assert.equal(f.draw().dialog.view.message, 'This note changed. Run it again.')
})

test('changing notes or spaces cancels a request and discards late replies', async () => {
  for (const switchSpace of [false, true]) {
    const f = fixture()
    let release
    f.respond(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    const result = f.draw().start('main', 'grammar')
    await setImmediate()
    const run = f.calls.find(({ method }) => method === 'ai.run')
    assert.ok(run)
    if (switchSpace) f.options.space = { ...f.options.space, spaceId: 'another-space' }
    else f.options.sources.main = { ...f.options.sources.main, note: { ...f.main, noteId: 'another-note' } }
    f.draw()
    assert.equal(f.draw().dialog, null)
    assert.equal(f.calls.find(({ method }) => method === 'ai.cancel').params.requestId, run.params.requestId)
    release('Late result')
    await result
    assert.equal(f.draw().dialog, null)
    assert.equal(f.main.body, 'draft text')
  }
})

test('a shared-space request needs consent once per space and provider, and remembers the translation language', async () => {
  const f = fixture({ shared: true })
  await f.draw().start('main', 'translate')
  assert.equal(f.draw().dialog.view.phase, 'language')
  f.draw().translate('French')
  await setImmediate()
  assert.equal(f.draw().dialog.view.phase, 'consent')
  assert.ok(!f.calls.some(({ method }) => method === 'ai.run'))

  f.draw().accept()
  await setImmediate()
  assert.equal(f.draw().dialog.view.phase, 'result')
  assert.equal(f.calls.find(({ method }) => method === 'ai.run').params.language, 'French')
  assert.equal(f.draw().language, 'French')
  await f.draw().start('main', 'grammar')
  assert.equal(f.draw().dialog.view.phase, 'result')

  f.setProvider('claude')
  await f.draw().start('main', 'grammar')
  assert.equal(f.draw().dialog.view.phase, 'consent')
  f.draw().close()
  f.setProvider('openai')
  f.options.space = { ...f.options.space, spaceId: 'another-space' }
  f.options.sources.main.editor.current.spaceId = 'another-space'
  f.draw()
  await f.draw().start('main', 'grammar')
  assert.equal(f.draw().dialog.view.phase, 'consent')
  assert.equal([...f.entries.values()].filter((v) => v === '1').length, 1)
})

test('a custom provider at a new address needs consent again', () => {
  const stored = new Map()
  const consent = createWritingConsent(
    (key) => stored.get(key) ?? '',
    (key, value) => stored.set(key, value)
  )
  const first = { provider: 'custom', baseUrl: 'https://one.example/v1' }
  consent.remember('space', first)
  assert.equal(consent.has('space', first), true)
  assert.equal(consent.has('space', { ...first, baseUrl: 'https://two.example/v1' }), false)
})

test('a queued menu selection does not send text from a note opened in the meantime', async () => {
  const f = fixture()
  let frame
  globalThis.requestAnimationFrame = (callback) => {
    frame = callback
  }
  f.draw().choose('main', 'grammar')
  f.options.sources.main = { ...f.options.sources.main, note: { ...f.main, noteId: 'another-note' } }
  f.draw()
  frame()
  await setImmediate()
  assert.ok(!f.calls.some(({ method }) => method === 'ai.info' || method === 'ai.run'))
})
