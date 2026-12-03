const test = require('brittle')
const tmp = require('test-tmp')
const createTestnet = require('hyperdht/testnet')
const b4a = require('b4a')
const Y = require('yjs')
const SpacesCore = require('../lib/core')

async function waitFor(fn, ms = 60000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await fn()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('waitFor timeout')
}

const EDITS = 20

// Requirement: p95 edit -> remote apply < 1500 ms on a local hyperdht testnet.
// Two SpacesCore devices in one shared space; A sends incremental Yjs updates
// through the real noteUpdate path; latency is measured from just before A's
// call until B emits note.remoteUpdate carrying that edit.
test('v2 latency: p95 edit -> remote apply < 1500 ms (two devices, shared space)', async function (t) {
  t.timeout(180000)
  const tn = await createTestnet(3)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await b.open()
  t.teardown(() => tn.destroy())
  t.teardown(() => a.close())
  t.teardown(() => b.close())

  const shared = await a.createSharedSpace('Latency')
  const spaceId = shared.id
  const invite = await a.createInvite({ spaceId, role: 'editor' })
  await b.joinSpace({ invite: invite.invite })
  await waitFor(() => {
    const s = b.spaces.get(spaceId)
    return s && s.writable
  })

  // Local Yjs doc on A, emitting incremental updates.
  const doc = new Y.Doc()
  const text = doc.getText('md')
  let lastUpdate = null
  doc.on('update', (u) => {
    lastUpdate = b4a.toString(u, 'base64')
  })

  text.insert(0, 'start\n')
  const { folderId } = await a.folderCreate({ spaceId, name: 'Lat', order: 'a0' })
  const { noteId } = await a.noteCreate({ spaceId, folderId, name: 'Doc', order: 'a0', update: lastUpdate })

  // Warm up: wait until B has the note and the connection is established.
  await waitFor(async () => {
    try {
      return (await b.noteGet({ spaceId, noteId })).body === 'start\n'
    } catch {
      return false
    }
  })

  await a.notesOpen({ spaceId, noteId })
  await b.notesOpen({ spaceId, noteId })
  await waitFor(() => [...a.spaces.get(spaceId).live.channels].some((e) => e.notes.has(noteId)))

  const latencies = []
  for (let i = 0; i < EDITS; i++) {
    text.insert(text.length, 'edit-' + i + ';')
    const update = lastUpdate

    const arrived = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        b.off('event', onEvent)
        reject(new Error('edit ' + i + ' never arrived'))
      }, 15000)
      function onEvent(name, data) {
        if (name !== 'note.remoteUpdate' || data.noteId !== noteId || data.update !== update) return
        clearTimeout(timer)
        b.off('event', onEvent)
        resolve(Date.now())
      }
      b.on('event', onEvent)
    })

    const start = Date.now()
    await a.noteUpdate({ spaceId, noteId, update })
    const end = await arrived
    latencies.push(end - start)
  }

  const sorted = latencies.slice().sort((x, y) => x - y)
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)]
  const p50 = q(0.5)
  const p95 = q(0.95)
  const max = sorted[sorted.length - 1]
  console.log('# v2 latency ms p50=' + p50 + ' p95=' + p95 + ' max=' + max + ' all=' + latencies.join(','))
  t.ok(p95 < 1500, 'p95 edit -> remote apply < 1500 ms (p50=' + p50 + ' p95=' + p95 + ' max=' + max + ')')
})
