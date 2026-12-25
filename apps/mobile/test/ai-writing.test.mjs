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

function setupSheet(options = {}, account) {
  const { store, local } = account ?? setupStore()
  if (!account) local.set(store.AI_SETTINGS, custom)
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
            return { folderIds: options.excludeFolder ? [] : ['projects'] }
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
      './settings': account
        ? store
        : {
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

const plan = { enabled: true, provider: 'chatgpt', address: '', model: 'model-a' }
const settle = () => new Promise((resolve) => setImmediate(resolve))
function planStore(deferredRefresh) {
  const requests = []
  const secret = 'fixture-access-token'
  let record = ''
  let nonce,
    state,
    closed = false
  const callback = 'http://127.0.0.1:43123/auth/callback'
  const secure = {
    getChatGPT: async () => record,
    setChatGPT: async (value) => {
      record = value
      return true
    },
    deleteChatGPT: async () => {
      record = ''
      return true
    },
    delete: async () => true,
    random: async () => 'a'.repeat(43),
    sha256: async () => 'b'.repeat(43),
    listen: async (value) => {
      state = value
      return callback
    },
    authorize: async (uri, url) => {
      assert.equal(uri, callback)
      const params = new URL(url).searchParams
      assert.equal(params.get('state'), state)
      assert.equal(params.get('redirect_uri'), uri)
      nonce = params.get('nonce')
      return uri + '?state=' + state + '&client_id=local&code=test'
    },
    close: async () => {
      closed = true
    },
    verify: async (_, signature) => signature === 'test'
  }
  const { store, local } = setupStore({
    secure,
    fetch: async (url, init) => {
      requests.push({ url, init })
      if (url.endsWith('/oauth/token')) {
        const refresh = init.body.includes('grant_type=refresh_token')
        if (refresh) await deferredRefresh.promise
        const jwt =
          [
            { kid: 'fixture', alg: 'RS256' },
            { exp: Date.now() / 1000 + 3600, aud: 'local', sub: 'fixture', iss: 'https://auth.openai.com', nonce }
          ]
            .map((v) => Buffer.from(JSON.stringify(v)).toString('base64url'))
            .join('.') + '.test'
        return Response.json({
          access_token: secret,
          id_token: jwt,
          token_type: 'Bearer',
          ...(deferredRefresh && { refresh_token: 'fixture-refresh-token' }),
          expires_in: deferredRefresh && !refresh ? 1 : 3600,
          scope: 'chatgpt.tokens.use.direct'
        })
      }
      if (url.endsWith('/jwks.json'))
        return Response.json({ keys: [{ kid: 'fixture', kty: 'RSA', n: 'fixture', e: 'fixture' }] })
      if (url.endsWith('/models'))
        return Response.json({ models: [{ slug: plan.model, display_name: 'Test model', visibility: 'list' }] })
      return new Response(
        'data: {"type":"response.output_text.delta","delta":"42"}\n\ndata: {"type":"response.completed"}\n\n'
      )
    }
  })
  local.set(store.AI_SETTINGS, plan)
  return { store, local, requests, secret, closed: () => closed, record: () => record }
}

test('Android ChatGPT uses the browser, keystore and account model catalog, never an API key', async () => {
  const { store, local, requests, secret, record, closed } = planStore()
  assert.equal(await store.saveKey(plan, sampleKey), false)
  assert.equal(await store.writingReady(plan), false)
  const alerts = []
  const mocks = {
    'react-native': {
      StyleSheet: { create: (styles) => styles },
      Alert: { alert: (title) => alerts.push(title) },
      Text: 'Text'
    },
    '@peernotes/shared/ai': ai,
    '../screens/AccountSection': { SettingsHeading: 'SettingsHeading', SettingsRow: 'SettingsRow' },
    '../theme': { useTheme: () => ({ colors: {} }) },
    './settings': store
  }
  const parent = component('../src/ai/AiSettings.tsx', mocks, 'AiSettings')
  const tree = parent.render()
  assert.ok(
    !nodes(tree).some((node) =>
      ['API key', 'Model ID', 'Address'].includes(node.props?.label ?? node.props?.accessibilityLabel)
    )
  )
  const screen = component('../src/ai/AiSettings.tsx', mocks, 'ChatGPTSettings', true)
  const render = () =>
    screen.render({
      settings: local.get(store.AI_SETTINGS),
      save: async (value) => local.set(store.AI_SETTINGS, value)
    })
  render()
  screen.effects()
  await settle()
  labelled(render(), 'Continue with ChatGPT').props.onPress()
  await settle()
  assert.equal(closed(), true)
  assert.match(alerts[0], /ChatGPT plan/)
  assert.ok(record().includes(secret))
  assert.ok(!JSON.stringify([...local.values()]).includes(secret))
  assert.ok(!JSON.stringify(render()).includes(secret))
  labelled(render(), 'Test model').props.onPress()
  assert.equal(local.get(store.AI_SETTINGS).model, plan.model)
  assert.equal(await store.writingReady(plan), true)
  assert.equal(await store.runWriting(plan, prompt, new AbortController().signal), '42')
  for (const { url, init } of requests) {
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    if (init.headers.Authorization) assert.equal(new URL(url).origin, 'https://api.openai.com')
  }
  labelled(render(), 'Sign out').props.onPress()
  await settle()
  assert.equal(await store.writingReady(plan), false)
  assert.ok(!record().includes(secret))
  assert.ok(labelled(render(), 'Continue with ChatGPT'))
  await store.eraseWritingSettings()
  assert.equal(record(), '')
})

test('text and folder privacy are checked again after ChatGPT token refresh before sending', async () => {
  for (const target of ['private', 'excludeFolder']) {
    const refresh = Promise.withResolvers()
    const account = planStore(refresh)
    await account.store.chatGPT.signIn()
    const options = {}
    const ui = setupSheet(options, account)
    ui.start()
    await settle()
    labelled(ui.render(), target === 'private' ? 'Summarise' : 'Suggest a folder').props.onPress()
    await settle()
    const checks = () => ui.calls.filter((method) => method === 'privacy.writing').length
    assert.equal(checks(), 1)
    assert.match(account.requests.at(-1).init.body, /grant_type=refresh_token/)
    options[target] = true
    refresh.resolve()
    await settle()
    assert.equal(checks(), 2)
    assert.match(text(ui.render()), /AI access changed/)
    assert.equal(
      account.requests.some(({ url }) => url.endsWith('/responses')),
      false
    )
    assert.doesNotMatch(JSON.stringify(account.requests), /Some writing|Projects|Confidential budget/)
  }
})

test('ChatGPT fails closed without secure storage and never sends a page to another provider', async () => {
  const { store, local } = setupStore()
  local.set(store.AI_SETTINGS, plan)
  await assert.rejects(store.chatGPT.signIn(), { code: 'CHATGPT_STORAGE' })
  assert.equal(await store.writingReady(plan), false)
  local.set(store.AI_SETTINGS, custom)
  await assert.rejects(
    store.runWriting(
      custom,
      ai.handwritingPrompt('data:image/png;base64,iVBORw0KGgoAAA='),
      new AbortController().signal
    ),
    { code: 'MODEL_NOT_FOUND' }
  )
})

test('ChatGPT page transcription requires consent, rechecks privacy before upload and exposes only the PNG', async () => {
  for (const scenario of ['private', 'revoked', 'stale', 'background', 'allowed']) {
    const { store, requests } = planStore()
    await store.chatGPT.signIn()
    const image = 'data:image/png;base64,iVBORw0KGgoAAA='
    let checks = 0,
      rendered = 0,
      background
    const screen = component(
      '../src/ai/PageTranscription.tsx',
      {
        'react-native': {
          StyleSheet: { create: (styles) => styles },
          Text: 'Text',
          AppState: {
            addEventListener: (_, handler) => {
              background = handler
              return { remove() {} }
            }
          }
        },
        'expo-clipboard': {},
        'lucide-react-native': {},
        '@peernotes/shared/ai': ai,
        '../api': {
          call: async (method) => {
            if (method === 'notes.inkRead') return { body: 'fixture-body' }
            assert.equal(method, 'privacy.handwriting')
            checks++
            return { allowed: scenario !== 'private' && !(scenario === 'revoked' && checks === 2) }
          }
        },
        '../components/NoteActionsSheet': { ActionPanel: 'ActionPanel', ActionRow: 'ActionRow' },
        '../theme': { useTheme: () => ({ colors: {} }) },
        '../nav': { useNav: () => ({}) },
        './settings': store
      },
      'PageTranscription'
    )
    const props = {
      noteId: 'fixture-note',
      spaceId: 'fixture-space',
      page: { id: 'first', number: 1 },
      session: {
        book: {
          visible: [
            { id: 'first', paper: 'plain', strokes: new Map([['x', { id: 'raw-stroke', points: [1, 1, 1] }]]) },
            { id: 'second' }
          ]
        },
        matchesSaved: (body) => scenario !== 'stale' && body === 'fixture-body'
      },
      renderImage: async (snapshot) => {
        rendered++
        assert.doesNotMatch(snapshot, /second/)
        if (scenario === 'background') background('background')
        return image
      },
      onClose() {}
    }
    const render = () => screen.render(props)
    const uploads = () => requests.filter(({ url }) => url.endsWith('/responses'))
    const tree = render()
    screen.effects()
    assert.equal(checks, 0)
    assert.equal(uploads().length, 0)
    labelled(tree, 'Send this page').props.onPress()
    await settle()
    assert.equal(rendered, scenario === 'private' || scenario === 'stale' ? 0 : 1)
    assert.equal(uploads().length, scenario === 'allowed' ? 1 : 0)
    if (scenario === 'allowed') {
      assert.equal(checks, 2)
      assert.match(uploads()[0].init.body, /input_image/)
      assert.ok(uploads()[0].init.body.includes(image))
      assert.doesNotMatch(uploads()[0].init.body, /fixture-note|fixture-space|fixture-body|raw-stroke|second/)
      assert.match(text(render()), /42/)
    }
  }
})
