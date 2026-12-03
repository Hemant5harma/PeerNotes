const test = require('brittle')
const tmp = require('test-tmp')
const fs = require('fs')
const path = require('path')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')
const A = require('../lib/account')
const { testnet, waitFor } = require('./helpers')

// The account seed can be saved as a password-protected recovery file.

const PASSWORD = 'correct horse battery'

function guard(promise) {
  promise.catch(() => {})
  return promise
}

async function makeCore(t, tn, opts = {}) {
  const storageDir = opts.storageDir || (await tmp(t))
  const core = new SpacesCore({ storageDir, bootstrap: tn ? tn.bootstrap : [], platform: 'windows', ...opts })
  await core.open()
  t.teardown(() => core.close())
  return core
}

function personalOf(core) {
  for (const s of core.spaces.values()) if (s._isPersonal) return s
  return null
}

function newSeed() {
  const id = crypto.keyPair()
  return { seed: b4a.from(id.secretKey.subarray(0, 32)), personId: b4a.toString(id.publicKey, 'hex') }
}

async function rejects(t, promise, code, message) {
  let err = null
  try {
    await promise
  } catch (e) {
    err = e
  }
  t.is(err && err.code, code, message)
}

test('recovery file: round trip, format and header', async function (t) {
  const { seed, personId } = newSeed()
  const file = await A.encryptRecoveryFile(seed, PASSWORD)
  t.is(file.kind, 'peernotes-recovery')
  t.is(file.version, 1)
  t.is(file.personId, personId, 'person id in clear')
  t.alike(file.kdf, { alg: 'argon2id13', ops: 3, mem: 64 * 1024 * 1024, salt: file.kdf.salt })
  const text = JSON.stringify(file)
  t.absent(text.includes(b4a.toString(seed, 'hex')), 'seed not in clear (hex)')
  t.absent(text.includes(b4a.toString(seed, 'base64')), 'seed not in clear (base64)')
  t.absent(text.includes(PASSWORD), 'password not in file')
  for (const w of A.seedToWords(seed).slice(0, 3))
    t.absent(new RegExp('\\b' + w + '\\b').test(text), 'no phrase word ' + w)

  t.ok(b4a.equals(await A.decryptRecoveryFile(file, PASSWORD), seed), 'decrypts from object')
  t.ok(b4a.equals(await A.decryptRecoveryFile(text, PASSWORD), seed), 'decrypts from JSON text')
  const again = await A.encryptRecoveryFile(seed, PASSWORD)
  t.not(again.kdf.salt, file.kdf.salt, 'fresh salt each time')
  t.not(again.nonce, file.nonce, 'fresh nonce each time')
})

test('recovery file: wrong password, damage and versions are refused', async function (t) {
  const { seed } = newSeed()
  const file = await A.encryptRecoveryFile(seed, PASSWORD)
  await rejects(t, A.decryptRecoveryFile(file, 'correct horse batterY'), 'BAD_RECOVERY_FILE', 'wrong password')
  await rejects(t, A.decryptRecoveryFile(file, ''), 'BAD_RECOVERY_FILE', 'empty password')

  const flip = (b64) => {
    const b = b4a.from(b64, 'base64')
    b[0] ^= 1
    return b4a.toString(b, 'base64')
  }
  await rejects(
    t,
    A.decryptRecoveryFile({ ...file, ciphertext: flip(file.ciphertext) }, PASSWORD),
    'BAD_RECOVERY_FILE',
    'tampered ciphertext'
  )
  await rejects(
    t,
    A.decryptRecoveryFile({ ...file, nonce: flip(file.nonce) }, PASSWORD),
    'BAD_RECOVERY_FILE',
    'tampered nonce'
  )
  await rejects(
    t,
    A.decryptRecoveryFile({ ...file, kdf: { ...file.kdf, salt: flip(file.kdf.salt) } }, PASSWORD),
    'BAD_RECOVERY_FILE',
    'tampered salt'
  )
  await rejects(
    t,
    A.decryptRecoveryFile({ ...file, personId: newSeed().personId }, PASSWORD),
    'BAD_RECOVERY_FILE',
    'edited person id'
  )
  await rejects(
    t,
    A.decryptRecoveryFile({ ...file, kdf: { ...file.kdf, ops: 4 } }, PASSWORD),
    'BAD_RECOVERY_FILE',
    'edited KDF cost'
  )
  await rejects(
    t,
    A.decryptRecoveryFile({ ...file, kdf: { ...file.kdf, mem: 4 * 1024 * 1024 * 1024 } }, PASSWORD),
    'BAD_RECOVERY_FILE',
    'absurd memory cost refused before hashing'
  )
  await rejects(
    t,
    A.decryptRecoveryFile({ ...file, kind: 'peernotes-backup-key' }, PASSWORD),
    'BAD_RECOVERY_FILE',
    'other file kind'
  )
  await rejects(t, A.decryptRecoveryFile('{not json', PASSWORD), 'BAD_RECOVERY_FILE', 'not JSON')
  await rejects(t, A.decryptRecoveryFile({ ...file, version: 2 }, PASSWORD), 'RECOVERY_FILE_TOO_NEW', 'newer format')
})

test('recovery file: create via RPC needs 10+ characters and marks the backup saved', async function (t) {
  const core = await makeCore(t, null)
  const d = createDispatcher(() => core)
  t.is((await d.handle('account.status', {})).result.phraseSaved, false)

  const weak = await d.handle('account.recoveryFile.create', { password: 'short1234' })
  t.is(weak.ok, false)
  t.is(weak.error.code, 'WEAK_PASSWORD', '9 characters refused')
  t.is((await d.handle('account.recoveryFile.create', {})).error.code, 'INVALID_INPUT', 'password required')
  t.is((await d.handle('account.status', {})).result.phraseSaved, false, 'a refused file does not count')

  const logged = []
  const origLog = console.log
  console.log = (...args) => {
    logged.push(args.join(' '))
    origLog(...args)
  }
  let res
  try {
    res = await d.handle('account.recoveryFile.create', { password: PASSWORD })
  } finally {
    console.log = origLog
  }
  t.is(res.ok, true)
  t.is(res.result.file.personId, core.personId)
  t.ok(
    b4a.equals(await A.decryptRecoveryFile(res.result.file, PASSWORD), A.seedOf(core.identity)),
    'file holds this account seed'
  )
  t.is((await d.handle('account.status', {})).result.phraseSaved, true, 'reminder stops')
  t.absent(logged.join('\n').includes(PASSWORD), 'password never logged')
  t.absent(
    fs.readFileSync(path.join(core.storageDir, 'account.json'), 'utf8').includes(PASSWORD),
    'password not stored'
  )
})

test('recovery file: restore RPC refuses bad input and leaves the device fresh', async function (t) {
  const core = await makeCore(t, null)
  await core.ensurePersonalSpace()
  const d = createDispatcher(() => core)
  const before = core.personId
  const { seed } = newSeed()
  const file = await A.encryptRecoveryFile(seed, PASSWORD)

  const wrong = await d.handle('account.restore', { file, password: 'not the password' })
  t.is(wrong.error.code, 'BAD_RECOVERY_FILE')
  const newer = await d.handle('account.restore', { file: { ...file, version: 9 }, password: PASSWORD })
  t.is(newer.error.code, 'RECOVERY_FILE_TOO_NEW')
  t.is((await d.handle('account.restore', {})).error.code, 'INVALID_INPUT', 'needs words or a file')
  t.is(
    (await d.handle('account.restore', { words: A.seedToWords(seed), file, password: PASSWORD })).error.code,
    'INVALID_INPUT',
    'not both'
  )
  t.is(
    (await d.handle('account.restore', { file: 'x'.repeat(20000), password: PASSWORD })).error.code,
    'INVALID_INPUT',
    'oversized file text'
  )

  t.is(core.personId, before, 'identity unchanged')
  t.is(core.account.data.restore, null, 'no restore state saved')
  t.is((await d.handle('account.status', {})).result.phraseSaved, false)
})

test('recovery file: restore joins the same account while another device is online', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const pa = await a.ensurePersonalSpace()
  const folders = await a.foldersList({ spaceId: pa.id })
  const n = await a.noteCreateText({
    spaceId: pa.id,
    folderId: folders[0].folderId,
    name: 'Kept note',
    text: 'from the file'
  })
  const { file } = await a.account.recoveryFileCreate({ password: PASSWORD })

  const c = await makeCore(t, tn)
  await c.ensurePersonalSpace()
  const d = createDispatcher(() => c)
  const res = await d.handle('account.restore', {
    file: JSON.stringify(file),
    password: PASSWORD,
    deviceName: 'File PC'
  })
  t.is(res.ok, true)
  t.is(res.result.state, 'waiting-for-devices')
  t.is(c.personId, a.personId, 'same person id as a phrase restore')

  await waitFor(async () => {
    const p = personalOf(c)
    if (!p || !p.writable) return false
    const notes = await c.notesList({ spaceId: p.id })
    if (!notes.some((x) => x.noteId === n.noteId)) return false
    return (await c.noteGet({ spaceId: p.id, noteId: n.noteId })).body === 'from the file'
  }, 120000)
  t.pass('restored device got the Personal space notes')
  await waitFor(async () => (await c.account.status()).account.state === 'ready', 60000)
  t.is((await c.account.status()).phraseSaved, true)
})

test('recovery file: creating one on a device marks the backup saved on linked devices', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const b = await makeCore(t, tn)
  await a.ensurePersonalSpace()
  await b.ensurePersonalSpace()
  const requests = []
  a.on('event', (name, data) => {
    if (name === 'link.request') requests.push(data)
  })
  const lnk = await a.accountLinkCreate()
  const joining = guard(b.accountLinkJoin({ code: lnk.code, deviceName: 'Second device' }))
  await waitFor(() => requests.length > 0, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  await joining
  t.is((await b.account.status()).phraseSaved, false)

  await a.account.recoveryFileCreate({ password: PASSWORD })
  await waitFor(async () => (await b.account.status()).phraseSaved === true, 60000)
  t.pass('linked device sees the backup as saved')
})
