const test = require('brittle')
const tmp = require('test-tmp')
const fs = require('fs')
const path = require('path')
const b4a = require('b4a')
const Protomux = require('protomux')
const c = require('compact-encoding')
const SpacesCore = require('../lib/core')
const Versions = require('../lib/versions')
const reader = require('../lib/reader')
const { VERSION_PROTOCOL } = require('../lib/constants')
const { SCHEMA_VERSION } = require('../lib/constants')
const { testnet, waitFor, fakeView } = require('./helpers')

async function makeCore(t, tn, options = {}) {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap, platform: 'windows', ...options })
  await core.open()
  t.teardown(() => core.close())
  return core
}

async function link(a, b) {
  await a.ensurePersonalSpace()
  await b.ensurePersonalSpace()
  let request = null
  const onEvent = (name, data) => {
    if (name === 'link.request') request = data
  }
  a.on('event', onEvent)
  try {
    const invite = await a.accountLinkCreate()
    const joining = b.accountLinkJoin({ code: invite.code, deviceName: 'Phone' })
    joining.catch(() => {}) // keep the approval wait from leaving a rejection unhandled
    await waitFor(() => request !== null, 60000)
    await a.linkRespond({ linkId: invite.linkId, requestId: request.requestId, allow: true })
    await joining
  } finally {
    a.removeListener('event', onEvent)
  }
}

async function remote(core, personId = core.personId) {
  const personal = core.account.personal()
  return (await core.devicesVersions()).find(
    (device) => device.personId === personId && device.writer !== (personal && personal.myWriter)
  )
}

test('versions: received reports survive channel close and shutdown during lookup', async function (t) {
  for (const shutdown of [false, true]) {
    const net = 'ab'.repeat(32)
    const writer = 'cd'.repeat(32)
    const view = fakeView()
    await view.put('device/' + writer, { net, writer, status: 'active' })
    const core = {
      storageDir: await tmp(t),
      platform: 'unknown',
      now: () => 42,
      spaces: new Map([['space', { view, track: (promise) => promise }]]),
      opened: false,
      log: () => {}
    }
    const versions = new Versions(core, { appVersion: '0.1.0', enabled: true })
    const entry = { net, report: null, channel: { close: () => versions.channels.delete('conn') } }
    versions.channels.set('conn', entry)
    versions._onWire(
      entry,
      b4a.from(JSON.stringify({ v: 1, app: '0.9.0', schema: SCHEMA_VERSION, platform: 'android' }))
    )
    if (shutdown) await versions.stop()
    else {
      versions.channels.delete('conn')
      await versions.job
    }
    const reopened = new Versions(core, { appVersion: '0.1.0', enabled: true })
    reopened.load()
    t.alike(
      reopened.reports.get(net),
      { app: '0.9.0', schema: SCHEMA_VERSION, seenAt: 42 },
      shutdown ? 'shutdown flushes pending metadata' : 'channel close preserves pending metadata'
    )
  }
})

test('versions: unusable local cache does not block opening or writing', async function (t) {
  for (const kind of ['corrupt', 'directory']) {
    const storageDir = await tmp(t)
    const file = path.join(storageDir, 'versions.json')
    if (kind === 'corrupt') fs.writeFileSync(file, '{broken')
    else fs.mkdirSync(file)
    const core = await makeCore(t, { bootstrap: [] }, { storageDir })
    const space = await core.ensurePersonalSpace()
    t.ok(space.writable, kind + ' cache leaves the space writable')
    t.is(core.versions.reports.size, 0, 'starts with an empty cache')
  }
})

test('versions: existing shared devices announce missing net metadata idempotently', async function (t) {
  const core = await makeCore(t, { bootstrap: [] })
  const deviceMeta = core._deviceMeta
  core._deviceMeta = () => ({}) // a shared space created by an older engine
  let shared
  try {
    shared = await core.createSharedSpace('Existing')
  } finally {
    core._deviceMeta = deviceMeta
  }
  const before = await reader.getDevice(shared.view, shared.myWriter)
  t.absent(before.net)
  await core.account.ensureSpaceNetsAnnounced()
  const after = await reader.getDevice(shared.view, shared.myWriter)
  t.is(after.net, core.swarm.keyPair.publicKey.toString('hex'))
  t.is(after.label, before.label, 'label is preserved')
  const length = shared.base.local.length
  await core.account.ensureSpaceNetsAnnounced()
  t.is(shared.base.local.length, length, 'unchanged metadata appends nothing')
})

test('versions: account devices exchange once, emit changes, and persist locally', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn, { appVersion: '0.9.0' })
  const b = await makeCore(t, tn, { appVersion: '0.9.0-beta.2', platform: 'android' })
  const events = []
  a.on('event', (name) => {
    if (name === 'versions.changed') events.push(name)
  })
  await link(a, b)
  await waitFor(async () => {
    const av = await remote(a)
    const bv = await remote(b)
    // The version channel and the replicated device label arrive independently.
    return av?.app === '0.9.0-beta.2' && av.label === 'Phone' && bv?.app === '0.9.0'
  })
  const report = await remote(a)
  t.is(report.deviceId, b.account.personal().myWriter)
  t.is(report.label, 'Phone')
  t.is(report.personId, a.personId)
  t.is(report.schema, SCHEMA_VERSION)
  t.is(report.outdated, false)
  t.ok(report.seenAt > 0)
  t.ok(events.length > 0, 'forwards versions.changed through the core event stream')
  const conn = [...a.conns][0]
  const count = a.versions.channels.size
  a.versions.attach(conn)
  t.is(a.versions.channels.size, count, 'only one channel per connection')
  const cached = JSON.parse(fs.readFileSync(path.join(a.storageDir, 'versions.json'), 'utf8'))
  t.alike(cached[b.swarm.keyPair.publicKey.toString('hex')], {
    app: report.app,
    schema: report.schema,
    seenAt: report.seenAt
  })
  await a.close()
  const reopened = await makeCore(t, tn, { storageDir: a.storageDir, bootstrap: [], appVersion: '0.9.0' })
  const restored = await remote(reopened)
  t.alike(restored, report, 'last seen version survives a restart without reconnecting')
})

test('versions: shared-space devices map by net across different accounts', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn, { appVersion: '0.9.0' })
  const b = await makeCore(t, tn, { appVersion: '0.1.0', platform: 'android' })
  const shared = await a.createSharedSpace('Version exchange')
  const invite = await a.createInvite({ spaceId: shared.id, role: 'editor' })
  await b.joinSpace({ invite: invite.invite })
  await waitFor(async () => {
    const devices = await a.devicesVersions()
    return devices.some((device) => device.personId === b.personId && device.app === '0.1.0')
  })
  const report = (await a.devicesVersions()).find((device) => device.personId === b.personId)
  t.is(report.writer, b.spaces.get(shared.id).myWriter)
  t.is(report.schema, SCHEMA_VERSION)
  t.is(report.outdated, false, 'older app alone does not mean outdated schema')
})

test('versions: a disabled channel leaves versions unknown and sync unchanged', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const b = await makeCore(t, tn, { versionChannel: false, platform: 'android' })
  await link(a, b)
  const p = a.account.personal()
  const folder = await a.folderCreate({ spaceId: p.id, name: 'Synced' })
  const note = await a.noteCreateText({
    spaceId: p.id,
    folderId: folder.folderId,
    name: 'Unchanged',
    text: 'old peer still syncs'
  })
  await waitFor(async () => {
    if (!(await b.notesList({ spaceId: p.id })).some((n) => n.noteId === note.noteId)) return false
    return (await b.noteGet({ spaceId: p.id, noteId: note.noteId })).body === 'old peer still syncs'
  })
  t.is((await b.noteGet({ spaceId: p.id, noteId: note.noteId })).body, 'old peer still syncs')
  t.is(b.versions.channels.size, 0)
  const report = await remote(a)
  t.ok(report, 'known device is listed')
  t.is(report.app, null)
  t.is(report.schema, null)
  t.is(report.seenAt, null)
  t.is(report.outdated, false)
})

test('versions: garbage, invalid shapes and oversized frames are ignored on testnet', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const b = await makeCore(t, tn, { versionChannel: false, platform: 'android' })
  // Install a raw sender before connecting. An old peer correctly rejects an
  // unpaired protocol, so adding it after linking would be too late.
  const channels = new Map()
  b.versions.attach = (conn) => {
    const entry = { opened: false, message: null }
    const channel = Protomux.from(conn).createChannel({
      protocol: VERSION_PROTOCOL,
      onopen: () => {
        entry.opened = true
      },
      onclose: () => {
        channels.delete(conn)
      }
    })
    entry.message = channel.addMessage({ encoding: c.buffer, onmessage: () => {} })
    channels.set(conn, entry)
    channel.open()
  }
  await link(a, b)
  let conn = null
  await waitFor(() => {
    conn = [...channels.keys()].find((connection) => b4a.equals(connection.remotePublicKey, a.swarm.keyPair.publicKey))
    return conn && channels.get(conn).opened
  })
  t.ok(conn)
  const message = channels.get(conn).message
  const valid = { v: 1, app: '0.1.0', schema: SCHEMA_VERSION - 1, platform: 'android' }
  const send = (value) => message.send(b4a.from(typeof value === 'string' ? value : JSON.stringify(value)))
  send('garbage')
  send(JSON.stringify(valid).padEnd(257, ' '))
  for (const value of [
    null,
    [],
    {},
    { ...valid, v: 2 },
    { ...valid, app: 'junk' },
    { ...valid, schema: '2' },
    { ...valid, schema: -1 },
    { ...valid, schema: 1.5 },
    { ...valid, platform: null }
  ])
    send(value)
  // A reply on the same ordered stream is a barrier: all preceding bad frames
  // have reached the receiving mux when the marker channel opens on A.
  let barrier = false
  const protocol = 'peernotes/test-version-barrier/1'
  const aConn = [...a.conns].find((connection) => b4a.equals(connection.remotePublicKey, b.swarm.keyPair.publicKey))
  const ack = Protomux.from(aConn).createChannel({
    protocol,
    onopen: () => {
      barrier = true
    }
  })
  ack.open()
  const marker = Protomux.from(conn).createChannel({ protocol })
  marker.open()
  await waitFor(() => barrier)
  t.is((await remote(a)).app, null, 'all malformed frames ignored')
  send(JSON.stringify(valid).padEnd(256, ' '))
  await waitFor(async () => (await remote(a)).app === valid.app)
  t.is((await remote(a)).outdated, true, 'lower reported schema marks device outdated')
  // Reporting an old schema remains informational: the remote can still write.
  const p = b.account.personal()
  const folder = await b.folderCreate({ spaceId: p.id, name: 'Still writable' })
  await waitFor(async () => (await a.foldersList({ spaceId: p.id })).some((f) => f.folderId === folder.folderId))
  t.ok(p.writable, 'version report does not revoke access')
  marker.close()
  ack.close()
})
