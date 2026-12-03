const test = require('brittle')
const tmp = require('test-tmp')
const fs = require('fs')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const SpacesCore = require('../lib/core')
const { Registry } = require('../lib/registry')
const fsx = require('../lib/fsx')
const createDispatcher = require('../lib/dispatcher')
const { withinBlobCap } = require('../lib/download-policy')

async function waitFor(fn, ms = 60000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('waitFor timeout')
}

// C2: registry.json is written atomically: temp file -> fsync -> rename -> fsync dir
test('C2: writeJsonAtomic fsyncs the temp file before the rename, then the directory', async function (t) {
  const dir = await tmp(t)
  const file = path.join(dir, 'registry.json')
  const calls = []
  const realFsync = fs.fsyncSync
  const realRename = fs.renameSync
  fs.fsyncSync = (fd) => {
    calls.push('fsync')
    return realFsync(fd)
  }
  fs.renameSync = (a, b) => {
    calls.push('rename')
    return realRename(a, b)
  }
  try {
    fsx.writeJsonAtomic(file, { version: 1, notebooks: [] })
  } finally {
    fs.fsyncSync = realFsync
    fs.renameSync = realRename
  }
  t.is(calls[0], 'fsync', 'the temp file is fsynced before the rename')
  t.is(calls[1], 'rename')
  t.alike(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, notebooks: [] })
})

test('C2: a crash between the temp write and the rename leaves the old registry loadable', async function (t) {
  const dir = await tmp(t)
  const log = () => {}
  const reg = new Registry(dir, log)
  reg.ensureDirs()
  reg.loadRegistry()
  reg.addEntry({ localId: 'a'.repeat(32), key: 'k1', name: 'One', addedAt: 1 })

  const realRename = fs.renameSync
  fs.renameSync = () => {
    throw new Error('simulated crash before rename')
  }
  try {
    t.exception(() => reg.addEntry({ localId: 'b'.repeat(32), key: 'k2', name: 'Two', addedAt: 2 }))
  } finally {
    fs.renameSync = realRename
  }
  t.ok(fs.existsSync(reg.registryFile + '.tmp'), 'the half-written temp file is left behind')

  const after = new Registry(dir, log)
  const loaded = after.loadRegistry()
  t.alike(
    loaded.notebooks.map((n) => n.key),
    ['k1'],
    'the next start loads the previous registry with all its spaces'
  )
})

// C15
test('C15: account.profile.set with no params is INVALID_INPUT, not INTERNAL', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  await core.ensurePersonalSpace()
  const d = createDispatcher(() => core)
  for (const params of [undefined, null, {}]) {
    const r = await d.handle('account.profile.set', params)
    t.is(r.ok, false)
    t.is(r.error.code, 'INVALID_INPUT', 'params ' + JSON.stringify(params))
  }
  const ok = await d.handle('account.profile.set', { displayName: 'Ada' })
  t.is(ok.ok, true, 'valid params still work')
})

// C1
test('C1: withinBlobCap decision', function (t) {
  const MB = 1024 * 1024
  t.ok(withinBlobCap(50 * MB, 100 * MB), 'under the cap')
  t.ok(withinBlobCap(100 * MB, 100 * MB), 'exactly at the cap')
  t.absent(withinBlobCap(100 * MB + 1, 100 * MB), 'over the cap')
  t.absent(withinBlobCap(undefined, 100 * MB), 'unknown size is not trusted when a cap is set')
  t.ok(withinBlobCap(10 * 1024 * MB, null), 'no cap')
  t.ok(withinBlobCap(10 * 1024 * MB, 0), 'a non-positive cap means no cap')
})

test('C1: SpacesCore maxBlobBytes option', async function (t) {
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  t.is(a.maxBlobBytes, null, 'no cap by default')
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: [], maxBlobBytes: 1024 })
  t.is(b.maxBlobBytes, 1024)
})

// C3
test('C3: two concurrent joins with the same invite run once and share the result', async function (t) {
  t.timeout(120000)
  const tn = await createTestnet(3)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await b.open()
  t.teardown(() => a.close())
  t.teardown(() => b.close())
  t.teardown(() => tn.destroy())

  const shared = await a.createSharedSpace('Shared')
  const invite = await a.createInvite({ spaceId: shared.id, role: 'editor' })
  const other = await a.createInvite({ spaceId: shared.id, role: 'editor' })

  const p1 = b.joinSpace({ invite: invite.invite })
  const p2 = b.joinSpace({ invite: invite.invite })
  const p3 = b.joinSpace({ invite: other.invite })
  p3.catch(() => {})
  let busy = null
  try {
    await p3
  } catch (err) {
    busy = err
  }
  t.is(busy && busy.code, 'BUSY', 'a different invite while one join runs is BUSY')

  const [r1, r2] = await Promise.all([p1, p2])
  t.is(r1.spaceId, shared.id)
  t.alike(r2, r1, 'both calls get the same result')
  await waitFor(() => b.spaces.get(shared.id))
  t.is(b.registry.entries().filter((e) => e.key === shared.id).length, 1, 'the space is registered once')
})
