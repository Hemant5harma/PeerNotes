const test = require('brittle')
const tmp = require('test-tmp')
const { fork } = require('child_process')
const path = require('path')
const { once } = require('events')
const Y = require('yjs')
const SpacesCore = require('../lib/core')
const { testnet, waitFor } = require('./helpers')
const reader = require('../lib/reader')

function message(child) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.off('message', onmessage)
      reject(new Error('child timed out'))
    }, 30000)
    function onmessage(data) {
      clearTimeout(timer)
      child.off('message', onmessage)
      if (data.type === 'error') reject(new Error(data.message))
      else resolve(data)
    }
    child.on('message', onmessage)
  })
}

test('journal replay: a SIGKILL after saved loses no edits and a second device converges', async (t) => {
  t.timeout(120000)
  const tn = await testnet(t)
  const storageDir = await tmp(t)
  const child = fork(path.join(__dirname, 'fixtures', 'journal-crash.js'), [], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  })
  t.teardown(() => {
    if (!child.killed) child.kill('SIGKILL')
  })
  const ready = message(child)
  child.send({ storageDir, bootstrap: tn.bootstrap })
  const { params, invite } = await ready
  const peer = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await peer.open()
  t.teardown(() => peer.close())
  await peer.joinSpace({ invite })
  await waitFor(async () => {
    try {
      return (await peer.noteGet(params)).body === ''
    } catch {
      return false
    }
  })
  const saved = message(child)
  child.send({ type: 'edit' })
  t.is((await saved).durableBody, '', 'saved edit is still journal-only when killed')
  const exited = once(child, 'exit')
  child.kill('SIGKILL')
  await exited
  const reopened = new SpacesCore({ storageDir, bootstrap: tn.bootstrap })
  await reopened.open()
  t.teardown(() => reopened.close())
  t.is((await reopened.noteGet(params)).body, 'survived abrupt kill', 'replay completes before open returns')
  t.is(reopened.spaces.get(params.spaceId).journal._records.length, 0, 'replayed records removed')
  await waitFor(async () => (await peer.noteGet(params)).body === 'survived abrupt kill')
  t.is((await peer.noteGet(params)).body, 'survived abrupt kill', 'second device converged')
})

test('journal replay: invalid Yjs record is skipped and valid records commit before new writes', async (t) => {
  const storageDir = await tmp(t)
  const core = new SpacesCore({ storageDir, bootstrap: [] })
  await core.open()
  const space = await core.createSharedSpace('Replay')
  await space.syncReady
  const { folderId } = await core.folderCreate({ spaceId: space.id, name: 'F' })
  const { noteId } = await core.noteCreateText({ spaceId: space.id, folderId, name: 'N', text: '' })
  const doc = new Y.Doc()
  doc.getText('md').insert(0, 'replayed')
  await space.journal.append(noteId, Buffer.from([255]).toString('base64'))
  await space.journal.append(noteId, Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'))
  doc.destroy()
  await core.close()
  const reopened = new SpacesCore({ storageDir, bootstrap: [] })
  await reopened.open()
  t.teardown(() => reopened.close())
  const params = { spaceId: space.id || space._registryEntry.key, noteId }
  t.is((await reopened.noteGet(params)).body, 'replayed')
  await reopened.noteUpdateText({ ...params, expectedText: 'replayed', text: 'new write after replay' })
  t.is((await reopened.noteGet(params)).body, 'new write after replay')
})

test('journal replay: a transient durable failure does not poison the ready gate', async (t) => {
  const storageDir = await tmp(t)
  const first = new SpacesCore({ storageDir, bootstrap: [] })
  await first.open()
  const space = await first.createSharedSpace('Retry replay')
  await space.syncReady
  const spaceId = space.id
  const { folderId } = await first.folderCreate({ spaceId, name: 'F' })
  const { noteId } = await first.noteCreateText({ spaceId, folderId, name: 'N', text: '' })
  const doc = new Y.Doc()
  doc.getText('md').insert(0, 'replayed')
  await space.journal.append(noteId, Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'))
  await first.close()
  const core = new SpacesCore({ storageDir, bootstrap: [] })
  const start = core._startLive.bind(core)
  core._startLive = (space) => {
    const write = space.write.bind(space)
    let fail = true
    space.write = (type, ...args) => {
      if (type === 'note.update' && fail) {
        fail = false
        return Promise.reject(new Error('transient failure'))
      }
      return write(type, ...args)
    }
    start(space)
  }
  await core.open()
  t.teardown(() => core.close())
  const before = Y.encodeStateVector(doc)
  doc.getText('md').insert(doc.getText('md').length, ' then new edit')
  await core.noteUpdate({ spaceId, noteId, update: Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString('base64') })
  await core.notesClose({ spaceId, noteId })
  t.is((await core.noteGet({ spaceId, noteId })).body, 'replayed then new edit')
  doc.destroy()
})

test('journal replay: read-only records survive reopen and retry when promoted', async (t) => {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  t.teardown(() => a.close())
  const storageDir = await tmp(t)
  let b = new SpacesCore({ storageDir, bootstrap: tn.bootstrap })
  await b.open()
  const person = b.personId
  const space = await a.createSharedSpace('Read only replay')
  const spaceId = space.id
  const invite = await a.createInvite({ spaceId, role: 'editor' })
  await b.joinSpace({ invite: invite.invite })
  const { folderId } = await a.folderCreate({ spaceId, name: 'F' })
  const { noteId } = await a.noteCreateText({ spaceId, folderId, name: 'N', text: '' })
  const params = { spaceId, noteId }
  await waitFor(async () => {
    try {
      return (await b.noteGet(params)).body === ''
    } catch {
      return false
    }
  })
  const doc = new Y.Doc()
  doc.getText('md').insert(0, 'kept pending')
  await b.spaces.get(spaceId).journal.append(noteId, Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'))
  doc.destroy()
  await a.memberUpdate({ spaceId, person, role: 'viewer' })
  await waitFor(async () => (await reader.getPerson(b.spaces.get(spaceId).view, person)).role === 'viewer')
  await b.close()
  b = new SpacesCore({ storageDir, bootstrap: tn.bootstrap })
  await b.open()
  t.teardown(() => b.close())
  t.is((await b.noteGet(params)).body, '', 'viewer replay does not commit')
  t.is(b.spaces.get(spaceId).journal._records.length, 1, 'read-only record retained')
  await a.memberUpdate({ spaceId, person, role: 'editor' })
  await waitFor(async () => (await b.noteGet(params)).body === 'kept pending')
  await waitFor(async () => (await a.noteGet(params)).body === 'kept pending')
  t.is(b.spaces.get(spaceId).journal._records.length, 0, 'promotion retries replay and clears journal')
})
