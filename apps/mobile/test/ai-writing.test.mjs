import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as ai from '@peernotes/shared/ai'
import * as note from '../src/ai/note.ts'
import * as folderTree from '../src/folderTree.ts'
import * as permissions from '../src/canWrite.ts'
import { component, find, flush, nodes, read, text } from './component-harness.mjs'

const prompt = { system: 'Fix spelling.', user: 'A sample.' }
const custom = { enabled: true, provider: 'custom', address: 'https://first.example/v1', model: 'writer' }
const sampleKey = 'fixture-credential'
const labelled = (tree, label) => find(tree, (node) => (node.props?.label ?? node.props?.accessibilityLabel) === label)
const sampleResponse = (value) => ({
  status: 200,
  headers: new Headers(),
  json: async () => ({ choices: [{ message: { content: value } }] })
})

function setupStore({ secure, fetch } = {}) {
  const local = new Map()
  const store = component('../src/ai/settings.ts', {
    expo: { requireOptionalNativeModule: () => secure ?? null },
    'expo/fetch': { fetch },
    '@peernotes/shared/ai': ai,
    '../settings': {
      getSetting: (name, fallback) => local.get(name) ?? fallback,
      setSetting: async (name, value) => {
        local.set(name, value)
      },
      useSetting: (name, fallback) => [local.get(name) ?? fallback, (value) => local.set(name, value)]
    }
  }).exports
  return { store, local }
}

test('AI defaults off, refuses HTTP, and binds the credential to its provider and exact address', async () => {
  const requests = []
  let stored = ''
  let deleted = 0
  const { store, local } = setupStore({
    secure: {
      get: async () => stored,
      set: async (value) => {
        stored = value
        return true
      },
      delete: async () => {
        stored = ''
        deleted++
        return true
      }
    },
    fetch: async (url, options) => {
      requests.push({
        url,
        redirect: options.redirect,
        credentials: options.credentials,
        authorized: !!options.headers.Authorization
      })
      if (url.includes('offline.example')) throw new Error(sampleKey)
      if (url.includes('echo.example')) return sampleResponse(sampleKey)
      return sampleResponse('Edited.')
    }
  })
  assert.equal(store.useWritingSettings()[0].enabled, false)
  assert.equal(await store.writingReady(store.useWritingSettings()[0]), false)
  await assert.rejects(store.runWriting(custom, prompt, new AbortController().signal), { code: 'CANCELLED' })
  assert.equal(requests.length, 0)
  local.set(store.AI_SETTINGS, custom)
  assert.equal(await store.saveKey(custom, sampleKey), true)
  assert.deepEqual(await store.keyStatus(custom), { present: true, saved: true, available: true })
  assert.ok(!JSON.stringify([...local.values()]).includes(sampleKey))
  const run = (settings) => {
    local.set(store.AI_SETTINGS, settings)
    return store.runWriting(settings, prompt, new AbortController().signal)
  }
  assert.equal(await run(custom), 'Edited.')
  await run({ ...custom, address: 'https://second.example/v1' })
  await assert.rejects(run({ ...custom, provider: 'openai' }), { code: 'BAD_KEY' })
  await assert.rejects(run({ ...custom, provider: 'ollama', address: 'http://192.168.1.20:11434/v1' }), {
    message: 'Ollama over HTTP is not supported on Android. Use an HTTPS address.'
  })
  await assert.rejects(run({ ...custom, address: 'https://offline.example/v1' }), { code: 'OFFLINE' })
  const echo = { ...custom, address: 'https://echo.example/v1' }
  await store.saveKey(echo, sampleKey)
  await assert.rejects(run(echo), { code: 'SERVER', message: new ai.AiError('SERVER').message })
  assert.deepEqual(requests.slice(0, 2), [
    { url: 'https://first.example/v1/chat/completions', redirect: 'error', credentials: 'omit', authorized: true },
    { url: 'https://second.example/v1/chat/completions', redirect: 'error', credentials: 'omit', authorized: false }
  ])
  await store.recordAiConsent('space', custom)
  assert.equal(await store.eraseWritingSettings(), true)
  assert.equal(deleted, 1)
  assert.equal(stored, '')
  assert.equal(store.useWritingSettings()[0].enabled, false)
  assert.equal(store.hasAiConsent('space', custom), false)
})

test('secure entry keeps the credential out of props and uses memory when storage fails', async () => {
  const { store, local } = setupStore({
    secure: {
      get: async () => null,
      set: async () => {
        throw new Error(sampleKey)
      },
      delete: async () => true
    }
  })
  local.set(store.AI_SETTINGS, custom)
  const screen = component(
    '../src/ai/AiSettings.tsx',
    {
      'react-native': {
        StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
        Switch: 'Switch',
        Text: 'Text',
        TextInput: 'TextInput',
        View: 'View'
      },
      '@peernotes/shared/ai': ai,
      '../screens/AccountSection': { SettingsHeading: 'SettingsHeading', SettingsRow: 'SettingsRow' },
      '../theme': { useTheme: () => ({ colors: {} }) },
      './settings': store
    },
    'AiSettings'
  )
  screen.render()
  screen.effects()
  await flush()
  let tree = screen.render()
  assert.match(text(tree), /provider may charge/)
  for (const label of ['Turn on AI writing', 'Provider', 'Address', 'API key', 'Model ID', 'Test connection']) {
    assert.ok(labelled(tree, label))
  }
  labelled(tree, 'API key').props.onPress()
  tree = screen.render()
  const input = labelled(tree, 'New API key')
  assert.equal(input.props.secureTextEntry, true)
  assert.equal(input.props.importantForAutofill, 'no')
  input.props.onChangeText(sampleKey)
  tree = screen.render()
  assert.equal(labelled(tree, 'New API key').props.value, undefined)
  assert.ok(!JSON.stringify(tree).includes(sampleKey))
  labelled(tree, 'Save key').props.onPress()
  await flush()
  await flush()
  assert.deepEqual(await store.keyStatus(custom), { present: true, saved: false, available: false })
  tree = screen.render()
  assert.match(labelled(tree, 'API key').props.detail, /stay in memory/)
  assert.equal(labelled(tree, 'API key').props.action, 'Replace')
  assert.ok(labelled(tree, 'Remove key'))
  assert.ok(!JSON.stringify(tree).includes(sampleKey))
  for (const path of ['../src/ai/settings.ts', '../src/ai/AiSettings.tsx', '../src/ai/NoteAiSheet.tsx']) {
    assert.doesNotMatch(read(path), /\bconsole\.|\blogger\./)
  }
})

const doc = '---\r\ncolour: blue\r\n---\r\nBody'
const emptySelection = { from: 0, to: 0, text: '' }

test('summary, tasks and selection edits preserve the rest of the note', () => {
  const source = { text: doc, selection: emptySelection }
  const front = ai.splitAiFrontMatter(doc).frontMatter
  const summary = note.noteEdit(source, 'summary', front + 'Short', front)
  assert.equal(summary.insert, front + '## Summary\r\n\r\nShort\r\n\r\nBody')
  assert.equal(summary.expected, doc)
  assert.equal(summary.expectedLength, doc.length)
  assert.equal(
    note.noteEdit(source, 'tasks', front + '- [ ] Item', front).insert,
    doc + '\r\n\r\n## Tasks\r\n\r\n- [ ] Item\r\n'
  )
  const picked = { text: doc, selection: { from: front.length, to: doc.length, text: 'Body' } }
  assert.equal(note.noteEdit(picked, 'grammar', 'Edited', '').insert, front + 'Edited')
  assert.throws(() => note.textForAction({ text: doc, selection: { from: 0, to: 3, text: '---' } }, 'grammar'))
})

function setupSheet(options = {}) {
  const { store, local } = setupStore()
  local.set(store.AI_SETTINGS, custom)
  let body = 'Some writing.'
  let name = 'Note'
  let latestSignal
  let finishRequest
  let onAppState
  let closed = 0
  const requests = []
  const calls = []
  const edits = []
  const metadata = []
  const routes = []
  const sheet = component(
    '../src/ai/NoteAiSheet.tsx',
    {
      'react-native': {
        ActivityIndicator: 'ActivityIndicator',
        AppState: {
          addEventListener: (_, handler) => {
            onAppState = handler
            return { remove() {} }
          }
        },
        Keyboard: { dismiss() {} },
        Platform: { OS: 'android' },
        StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
        Text: 'Text',
        TextInput: 'TextInput',
        ToastAndroid: { show() {}, SHORT: 0 }
      },
      'expo-clipboard': { setStringAsync: async () => true },
      'lucide-react-native': {
        Check: 'Check',
        ClipboardCopy: 'ClipboardCopy',
        RotateCcw: 'RotateCcw',
        Sparkles: 'Sparkles',
        X: 'X'
      },
      '@peernotes/shared/ai': ai,
      '../api': {
        call: async (method) => {
          calls.push(method)
          if (method === 'notes.get') return { body, name, folderId: 'root' }
          if (method === 'folders.list')
            return [
              { folderId: 'projects', name: 'Projects', parentId: null },
              { folderId: 'secret', name: 'Confidential budget', parentId: null }
            ]
          if (method === 'privacy.writing') {
            if (options.private) throw new Error('Item unavailable')
            return { folderIds: ['projects'] }
          }
          if (method === 'members.list') return { persons: [{ status: 'active', isMe: true }, { status: 'active' }] }
          if (method === 'spaces.list') return [{ spaceId: 'space', role: 'editor', writable: true }]
        }
      },
      '../canWrite': permissions,
      '../components/NoteActionsSheet': { ActionPanel: 'ActionPanel', ActionRow: 'ActionRow' },
      '../folderTree': folderTree,
      '../nav': { useNav: () => ({ push: (...route) => routes.push(route) }) },
      '../theme': { useTheme: () => ({ colors: {} }) },
      './note': note,
      './settings': {
        ...store,
        runWriting: async (_, prompt, signal) => {
          latestSignal = signal
          requests.push(prompt)
          return new Promise((resolve) => {
            finishRequest = resolve
          })
        }
      }
    },
    'NoteAiSheet'
  )
  const props = {
    spaceId: 'space',
    noteId: 'note',
    writable: true,
    shared: false,
    reading: false,
    bridge: {
      snapshot: async () => ({
        text: body,
        selection: options.selection ? { from: 0, to: 4, text: body.slice(0, 4) } : emptySelection
      }),
      apply: async (edit) => {
        calls.push('editor.apply')
        edits.push(edit)
        return true
      }
    },
    currentTitle: () => name,
    flushNote: async () => true,
    onMetadata: (changes) => metadata.push(changes),
    onClose: () => {
      closed++
    },
    ...options
  }
  return {
    store,
    local,
    requests,
    calls,
    edits,
    metadata,
    routes,
    render: () => sheet.render(props),
    start: () => {
      sheet.render(props)
      return sheet.effects()[0]
    },
    changed: () => {
      body += ' New line.'
    },
    renamed: () => {
      name = 'Renamed'
    },
    reply: (value = 'A result.') => finishRequest(value),
    signal: () => latestSignal,
    background: () => onAppState('background'),
    closed: () => closed
  }
}

test('note menu follows the selection and opens settings when AI writing is off', async () => {
  for (const [selection, expected] of [
    [
      false,
      [
        'Clean up',
        'Summarise',
        'Find tasks',
        'Suggest a title',
        'Suggest a folder',
        'Fix grammar',
        'Translate',
        'Cancel'
      ]
    ],
    [true, ['Fix grammar', 'Shorten', 'Expand', 'Translate', 'Cancel']]
  ]) {
    const ui = setupSheet({ selection })
    ui.start()
    await flush()
    assert.deepEqual(
      nodes(ui.render())
        .filter((node) => node.type === 'ActionRow')
        .map((node) => node.props.label),
      expected
    )
  }
  const ui = setupSheet()
  ui.local.set(ui.store.AI_SETTINGS, { ...custom, enabled: false })
  ui.start()
  await flush()
  assert.deepEqual(ui.routes, [['settings', { page: 'ai' }]])
  assert.equal(ui.requests.length, 0)
})

test('a changed note is rejected and leaving aborts the provider without a late preview', async () => {
  const stale = setupSheet()
  stale.start()
  await flush()
  labelled(stale.render(), 'Clean up').props.onPress()
  await flush()
  stale.changed()
  stale.reply()
  await flush()
  assert.match(text(stale.render()), /This note changed\. Run it again\./)
  assert.equal(stale.edits.length, 0)

  const leaving = setupSheet()
  const unmount = leaving.start()
  await flush()
  labelled(leaving.render(), 'Fix grammar').props.onPress()
  await flush()
  assert.equal(leaving.signal().aborted, false)
  unmount()
  assert.equal(leaving.signal().aborted, true)
  leaving.reply()
  await flush()
  assert.doesNotMatch(text(leaving.render()), /A result/)
  assert.equal(leaving.edits.length, 0)
})

test('backgrounding cancels a running request and preserves an open result', async () => {
  const running = setupSheet()
  running.start()
  await flush()
  labelled(running.render(), 'Fix grammar').props.onPress()
  await flush()
  running.background()
  assert.equal(running.signal().aborted, true)
  running.reply()
  await flush()
  assert.match(text(running.render()), /Request cancelled/)
  assert.doesNotMatch(text(running.render()), /A result/)

  const finished = setupSheet()
  finished.start()
  await flush()
  labelled(finished.render(), 'Fix grammar').props.onPress()
  await flush()
  finished.reply()
  await flush()
  finished.background()
  assert.match(text(finished.render()), /A result/)
})

test('AI writing blocks private notes and removes excluded folders before sending', async () => {
  const blocked = setupSheet({ private: true })
  blocked.start()
  await flush()
  labelled(blocked.render(), 'Summarise').props.onPress()
  await flush()
  assert.ok(blocked.calls.includes('privacy.writing'))
  assert.equal(blocked.requests.length, 0)
  const allowed = setupSheet()
  allowed.start()
  await flush()
  labelled(allowed.render(), 'Suggest a folder').props.onPress()
  await flush()
  assert.equal(allowed.requests.length, 1)
  assert.match(JSON.stringify(allowed.requests), /Projects/)
  assert.doesNotMatch(JSON.stringify(allowed.requests), /Confidential budget|secret/)
  allowed.reply('projects')
  await flush()
})

test('shared spaces ask once before sending, and read-only results cannot apply', async () => {
  const ui = setupSheet({ shared: true, writable: false })
  ui.start()
  await flush()
  labelled(ui.render(), 'Summarise').props.onPress()
  await flush()
  assert.match(text(ui.render()), /Notes from this space will be sent to Custom\. Other people wrote some of this\./)
  assert.equal(ui.requests.length, 0)
  labelled(ui.render(), 'Continue').props.onPress()
  await flush()
  await flush()
  assert.equal(ui.requests.length, 1)
  ui.reply()
  await flush()
  assert.equal(labelled(ui.render(), 'Apply').props.disabled, true)
  assert.equal(ui.store.hasAiConsent('space', custom), true)
  assert.equal(ui.store.hasAiConsent('other-space', custom), false)
  assert.equal(ui.store.hasAiConsent('space', { ...custom, address: 'https://other.example' }), false)
  labelled(ui.render(), 'Try again').props.onPress()
  await flush()
  assert.equal(ui.requests.length, 2)
  assert.equal(ui.calls.filter((method) => method === 'members.list').length, 1)
})

test('title and folder suggestions apply through the note metadata calls', async () => {
  for (const [label, value, preview, method, metadata] of [
    ['Suggest a title', 'Project update', 'Project update', 'notes.rename', { name: 'Project update' }],
    ['Suggest a folder', 'projects', 'Projects', 'notes.move', { folderId: 'projects' }]
  ]) {
    const ui = setupSheet()
    ui.start()
    await flush()
    labelled(ui.render(), label).props.onPress()
    await flush()
    ui.reply(value)
    await flush()
    assert.ok(text(ui.render()).includes(preview))
    labelled(ui.render(), 'Apply').props.onPress()
    await flush()
    await flush()
    assert.ok(ui.calls.includes(method))
    assert.deepEqual(ui.metadata, [metadata])
    assert.equal(ui.edits.length, 0)
  }
})

test('applying saves a version first and checks the latest note metadata', async () => {
  const ui = setupSheet()
  ui.start()
  await flush()
  labelled(ui.render(), 'Summarise').props.onPress()
  await flush()
  ui.reply()
  await flush()
  labelled(ui.render(), 'Apply').props.onPress()
  await flush()
  await flush()
  assert.equal(ui.edits[0].insert, '## Summary\n\nA result.\n\nSome writing.')
  assert.equal(ui.calls.filter((method) => method === 'notes.saveVersion').length, 1)
  assert.ok(ui.calls.indexOf('notes.saveVersion') < ui.calls.indexOf('editor.apply'))
  assert.equal(ui.closed(), 1)

  const moved = setupSheet()
  moved.start()
  await flush()
  labelled(moved.render(), 'Summarise').props.onPress()
  await flush()
  moved.reply()
  await flush()
  moved.renamed()
  labelled(moved.render(), 'Apply').props.onPress()
  await flush()
  await flush()
  assert.match(text(moved.render()), /This note changed\. Run it again\./)
  assert.equal(moved.edits.length, 0)
})
