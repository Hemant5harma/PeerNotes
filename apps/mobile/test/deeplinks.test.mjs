// Deep-link parsing, share planning and launcher capture.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { canWrite } from '../src/canWrite.ts'
import { stripTypeScriptTypes } from 'node:module'
import { compileFunction } from 'node:vm'
import { resolveCurrentSpace } from '../src/currentSpace.ts'
import * as parsed from '../src/deeplinkParse.ts'
import { component, compile, flush, read } from './component-harness.mjs'

const { linkNeedsConfirm, parseDeepLink, planShare, shareNoteName, sharePreview } = parsed

// Only code links start a join; other peernotes:// hosts are unknown.
for (const url of ['peernotes://join?i=ybndrfg8ejkmcpqx', 'peernotes://join']) {
  assert.equal(parseDeepLink(url), null)
}
assert.deepEqual(parseDeepLink('peernotes://link?c=12345678'), { kind: 'link', code: '12345678' })
assert.equal(parseDeepLink('peernotes://link?c=1234'), null)

// parseDeepLink: new / today shortcuts.
assert.deepEqual(parseDeepLink('peernotes://new'), { kind: 'new' })
assert.deepEqual(parseDeepLink('peernotes://today'), { kind: 'today' })

// parseDeepLink: share text is URL-decoded (also '+' as space); empty or broken text is rejected.
assert.deepEqual(parseDeepLink('peernotes://share?text=Hello%20world'), { kind: 'share', text: 'Hello world' })
assert.deepEqual(parseDeepLink('peernotes://share?text=hi+there'), { kind: 'share', text: 'hi there' })
assert.deepEqual(parseDeepLink('peernotes://share?x=1&text=a&y=2'), { kind: 'share', text: 'a' })
assert.deepEqual(parseDeepLink('peernotes://share?text=%20hi%20'), { kind: 'share', text: ' hi ' })
assert.equal(parseDeepLink('peernotes://share?text=%20%20'), null)
assert.equal(parseDeepLink('peernotes://share?other=1'), null)
assert.equal(parseDeepLink('peernotes://share'), null)
assert.equal(parseDeepLink('peernotes://share?text=%zz'), null)

// parseDeepLink: anything else is garbage.
assert.equal(parseDeepLink(null), null)
assert.equal(parseDeepLink(''), null)
assert.equal(parseDeepLink('https://example.com/join?i=x'), null)
assert.equal(parseDeepLink('peernotes://'), null)
assert.equal(parseDeepLink('peernotes://unknown?text=hi'), null)

// shareNoteName: first non-empty line, trimmed, at most 60 characters.
assert.equal(shareNoteName('Shopping list\nmilk'), 'Shopping list')
assert.equal(shareNoteName('\n  \nFirst line  '), 'First line')
assert.equal(shareNoteName('  padded  '), 'padded')
assert.equal(shareNoteName('x'.repeat(100)), 'x'.repeat(60))
assert.equal(shareNoteName(''), 'Shared note')
assert.equal(shareNoteName('\n\n'), 'Shared note')

// planShare: everything a share link wants to do, decided purely.
assert.deepEqual(planShare('Hello world'), { name: 'Hello world', text: 'Hello world', preview: 'Hello world' })
assert.deepEqual(planShare('Title\nBody text'), {
  name: 'Title',
  text: 'Title\nBody text',
  preview: 'Title\nBody text'
})
assert.equal(planShare('\n\n').name, 'Shared note')

// planShare: preview is the first 120 characters, with "…" only when it was cut.
assert.equal(planShare('a'.repeat(120)).preview, 'a'.repeat(120))
assert.equal(planShare('b'.repeat(121)).preview, 'b'.repeat(120) + '…')
const long = planShare('c'.repeat(500))
assert.equal(long.preview, 'c'.repeat(120) + '…')
assert.equal(long.preview.length, 121)
assert.equal(long.name, 'c'.repeat(60))
assert.equal(long.text, 'c'.repeat(500)) // the note keeps the full text

// Audit 0.1.1: share text cut to 20,000 characters is flagged (&truncated=1) and the
// confirm dialog says so; an uncut share says nothing extra.
assert.deepEqual(parseDeepLink('peernotes://share?text=abc&truncated=1'), {
  kind: 'share',
  text: 'abc',
  truncated: true
})
assert.deepEqual(parseDeepLink('peernotes://share?text=abc&truncated=0'), { kind: 'share', text: 'abc' })
assert.equal(planShare('abc', true).preview, 'abc\n\nOnly the first 20,000 characters will be saved.')
assert.equal(planShare('abc', true).text, 'abc')
assert.equal(planShare('abc').preview, 'abc')
{
  const clipped = 'a'.repeat(20000)
  const link = parseDeepLink('peernotes://share?text=' + clipped + '&truncated=1')
  assert.equal(link.text, clipped)

  // Invoke the real confirmation helper against a fake native Alert.
  const src = readFileSync(new URL('../src/confirm.ts', import.meta.url), 'utf8')
  const confirm = /^export (function confirmShareText\([\s\S]*?^})/m.exec(src)?.[1]
  assert.ok(confirm)
  let message
  const Alert = {
    alert: (_title, text) => {
      message = text
    }
  }
  const run = compileFunction(stripTypeScriptTypes(confirm + '\nconfirmShareText(preview, () => {})'), [
    'Alert',
    'preview',
    'sharePreview'
  ])
  run(Alert, planShare(link.text, link.truncated).preview, sharePreview)
  assert.equal(
    message,
    'a'.repeat(120) + '…\n\nOnly the first 20,000 characters will be saved.',
    'the dialog shows the truncation warning'
  )
}

// Requests from outside the app always ask, even if a caller supplies a shortcut marker.
for (const kind of ['new', 'today']) {
  for (const query of ['', '?shortcut=1']) {
    const link = parseDeepLink('peernotes://' + kind + query)
    assert.equal(linkNeedsConfirm(link), true, kind + query + ' requires confirmation')
    assert.deepEqual(link, { kind })
  }
}
assert.equal(linkNeedsConfirm(parseDeepLink('peernotes://link?c=12345678')), false) // only fills the Join field
{
  // The native side: Kotlin in the config plugin, so this is a source check.
  const plugin = readFileSync(new URL('../plugins/with-share-and-shortcuts.js', import.meta.url), 'utf8')
  assert.match(
    plugin,
    /if \(clipped\.length < text\.length\) "&truncated=1" else ""/,
    'MainActivity flags cut share text'
  )
  assert.match(plugin, /Uri\.encode\(clipped\) \+ truncated/, 'the share URL includes the flag')
  const handler = readFileSync(new URL('../src/deeplinks.ts', import.meta.url), 'utf8')
  assert.match(
    handler,
    /if \(linkNeedsConfirm\(link\) && !\(await confirmLinkNote\(link\.kind\)\)\) return/,
    'deeplinks.ts asks before new / today'
  )
  assert.match(handler, /planShare\(link\.text, link\.truncated === true\)/)
  assert.match(handler, /confirmShareText\(plan\.preview,/, 'the dialog receives the full preview')
}

// JoinSpace (harden-untrusted-input 2.1): a prefilled code from a link or QR only fills
// the field; joining starts from the "Join space" button, never from an effect on mount.
// The screen imports React Native, so this is a source check.
{
  const src = readFileSync(new URL('../src/screens/JoinSpace.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /\buse(Layout)?Effect\s*\(/, 'JoinSpace must not start a join from an effect')
  assert.match(src, /label="Join space" onPress=\{join\}/, 'join starts from the Join space button')
}

{
  const notices = []
  const calls = []
  const routes = []
  const nav = {
    current: { name: 'starting' },
    push: async (name, params, from) => {
      if (!from || from === nav.current) routes.push([name, params])
    }
  }
  const shared = { spaceId: 'selected', kind: 'shared', writable: true }
  let listen
  let acceptShare
  const asked = []
  let gate = null
  let failCreation = false
  let pendingCreation
  const api = {
    call: async (method, params) => {
      calls.push([method, params])
      if (method === 'spaces.list') return [{ spaceId: 'personal', kind: 'personal', writable: true }, shared]
      if (method === 'folders.list') {
        return params.spaceId === 'personal' ? [{ folderId: 'inbox', parentId: null, name: 'Inbox' }] : []
      }
      if (method === 'folders.create') return { folderId: 'notes' }
      if (method === 'daily.open') return { noteId: 'today' }
      if (method === 'notes.createText') {
        if (failCreation) throw new Error('Storage is unavailable')
        return pendingCreation ?? { noteId: 'draft' }
      }
      assert.fail(`Unexpected RPC: ${method}`)
    }
  }
  const creator = {}
  new Function('require', 'exports', compile(read('../src/newNote.ts')))((id) => {
    assert.equal(id, './api')
    return api
  }, creator)
  const hook = component(
    '../src/deeplinks.ts',
    {
      'react-native': { Alert: { alert: (...args) => notices.push(args) } },
      'expo-linking': {
        getInitialURL: async () => 'peernotes://new',
        addEventListener: (_event, callback) => {
          listen = (url) => callback({ url })
          return { remove() {} }
        }
      },
      './api': api,
      './canWrite': { canWrite },
      './currentSpace': { resolveCurrentSpace },
      './confirm': {
        confirmLinkNote: async (kind) => {
          asked.push(kind)
          return gate ?? true
        },
        confirmShareText: (_preview, save) => {
          acceptShare = save
        }
      },
      './deeplinkParse': parsed,
      './labels': { userMessage: (error) => error.message },
      './nav': { useNav: () => nav },
      './newNote': creator,
      './selectedSpace': { loadSelectedSpace: async () => 'selected' }
    },
    'useDeepLinks'
  )
  hook.render()
  hook.effects()
  await flush()
  assert.deepEqual(calls, [], 'launcher capture waits for startup')
  nav.current = { name: 'home' }
  hook.render()
  hook.effects()
  await flush()
  assert.deepEqual(calls.splice(0), [
    ['spaces.list', {}],
    ['folders.list', { spaceId: 'selected' }],
    ['folders.create', { spaceId: 'selected', name: 'Notes' }],
    ['notes.createText', { spaceId: 'selected', folderId: 'notes', name: 'Untitled', text: '' }]
  ])
  assert.deepEqual(routes.at(-1), ['editor', { spaceId: 'selected', noteId: 'draft', focus: 'body', draft: true }])
  assert.deepEqual(asked, ['new'], 'a new-note link asks before creating')

  nav.current = { name: 'folderNotes', params: { spaceId: 'personal', folderId: 'current-folder' } }
  hook.render()
  listen('peernotes://new')
  await flush()
  assert.deepEqual(calls.splice(0), [
    ['spaces.list', {}],
    ['notes.createText', { spaceId: 'personal', folderId: 'current-folder', name: 'Untitled', text: '' }]
  ])
  assert.deepEqual(routes.at(-1), ['editor', { spaceId: 'personal', noteId: 'draft', focus: 'body', draft: true }])

  failCreation = true
  listen('peernotes://new')
  await flush()
  assert.deepEqual(notices.at(-1), ['Couldn’t create note', 'Storage is unavailable'])
  listen('peernotes://share?text=Shared')
  await flush()
  assert.equal(calls.filter(([method]) => method === 'notes.createText').length, 1)
  acceptShare()
  await flush()
  assert.deepEqual(notices.at(-1), ['Couldn’t save shared text', 'Storage is unavailable'])
  assert.equal(routes.length, 2)

  nav.current = { name: 'home' }
  shared.writable = false
  hook.render()
  listen('peernotes://new')
  await flush()
  assert.deepEqual(notices.at(-1), ['Couldn’t create note', 'This space is read-only.'])
  assert.deepEqual(calls.at(-1), ['spaces.list', {}])

  shared.writable = true
  shared.role = 'viewer'
  calls.length = 0
  listen('peernotes://new')
  await flush()
  assert.equal(notices.at(-1)[1], 'This space is read-only.')
  assert.deepEqual(calls, [['spaces.list', {}]])
  assert.equal(routes.length, 2)

  shared.role = 'editor'
  failCreation = false
  const delayed = Promise.withResolvers()
  pendingCreation = delayed.promise
  listen('peernotes://new')
  await flush()
  assert.equal(calls.at(-1)[0], 'notes.createText')
  nav.current = { name: 'search' }
  hook.render()
  delayed.resolve({ noteId: 'delayed-draft' })
  await flush()
  assert.equal(routes.length, 2, 'a delayed launcher shortcut leaves the new route active')
  pendingCreation = undefined

  // Two links at once: the second prompt waits for the answer to the first.
  let answer
  gate = new Promise((resolve) => (answer = resolve))
  asked.length = 0
  const before = routes.length
  listen('peernotes://new')
  listen('peernotes://today')
  await flush()
  assert.deepEqual(asked, ['new'], 'one link prompt at a time')
  gate = null
  answer(false)
  await flush()
  assert.deepEqual(asked, ['new', 'today'])
  assert.equal(routes.length, before + 1)
  assert.equal(routes.at(-1)[1].noteId, 'today', 'cancelling the first link keeps the second')

  calls.length = 0
  await Promise.all([
    creator.createNewNote('selected', null, 'note'),
    creator.createNewNote('selected', null, 'checklist')
  ])
  assert.equal(calls.filter(([method]) => method === 'folders.create').length, 1)
  assert.deepEqual(
    calls.filter(([method]) => method === 'notes.createText').map(([, params]) => params.folderId),
    ['notes', 'notes']
  )
}

console.log('deeplinks.test: ok')
