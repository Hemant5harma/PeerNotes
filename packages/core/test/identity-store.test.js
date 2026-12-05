const test = require('brittle')
const tmp = require('test-tmp')
const fs = require('fs')
const path = require('path')
const crypto = require('hypercore-crypto')
const SpacesCore = require('../lib/core')
const { loadIdentity, saveIdentity } = require('../lib/identity-store')

// Fake keystore: XOR with a key; `ok` toggles availability.
function fakeCodec(key = 0x5a) {
  const c = {
    ok: true,
    isAvailable: () => c.ok,
    encrypt: (buf) => Buffer.from(buf).map((b) => b ^ key),
    decrypt: (buf) => {
      if (!c.ok) throw new Error('locked')
      return Buffer.from(buf).map((b) => b ^ key)
    }
  }
  return c
}

const hex = (b) => Buffer.from(b).toString('hex')
function plainFile(file, kp) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ publicKey: hex(kp.publicKey), secretKey: hex(kp.secretKey) }))
}

test('identity-store: codec round-trip writes a v2 envelope with no plain secret', async (t) => {
  const dir = await tmp(t)
  const file = path.join(dir, 'secrets', 'identity.json')
  const kp = crypto.keyPair()
  const codec = fakeCodec()
  saveIdentity(file, kp, codec)
  const text = fs.readFileSync(file, 'utf8')
  const env = JSON.parse(text)
  t.is(env.v, 2)
  t.is(env.enc, 'os')
  t.is(env.secretKey, undefined)
  t.absent(text.includes(hex(kp.secretKey)))
  t.absent(text.includes(hex(kp.secretKey.subarray(0, 32))))
  const back = loadIdentity(file, codec)
  t.is(hex(back.publicKey), hex(kp.publicKey))
  t.is(hex(back.secretKey), hex(kp.secretKey))
  t.absent(fs.existsSync(file + '.tmp'))
})

test('identity-store: plain v1 file is migrated to encrypted in place', async (t) => {
  const dir = await tmp(t)
  const file = path.join(dir, 'secrets', 'identity.json')
  const kp = crypto.keyPair()
  plainFile(file, kp)
  const codec = fakeCodec()
  const first = loadIdentity(file, codec)
  t.is(hex(first.secretKey), hex(kp.secretKey))
  const text = fs.readFileSync(file, 'utf8')
  t.is(JSON.parse(text).v, 2)
  t.absent(text.includes(hex(kp.secretKey)))
  t.alike(fs.readdirSync(path.dirname(file)), ['identity.json'])
  const second = loadIdentity(file, codec)
  t.is(hex(second.secretKey), hex(kp.secretKey))
})

test('identity-store: decrypt failure / unavailable codec raises KEYSTORE_UNAVAILABLE and leaves the file untouched', async (t) => {
  const dir = await tmp(t)
  const file = path.join(dir, 'secrets', 'identity.json')
  const kp = crypto.keyPair()
  const codec = fakeCodec()
  saveIdentity(file, kp, codec)
  const before = fs.readFileSync(file)

  codec.ok = false
  t.exception(() => loadIdentity(file, codec), /keystore/i)
  try {
    loadIdentity(file, codec)
  } catch (err) {
    t.is(err.code, 'KEYSTORE_UNAVAILABLE')
    t.absent(err.message.includes(hex(kp.secretKey)))
  }
  try {
    loadIdentity(file, null)
  } catch (err) {
    t.is(err.code, 'KEYSTORE_UNAVAILABLE')
  }

  // wrong key: decrypts to garbage
  try {
    loadIdentity(file, fakeCodec(0x11))
  } catch (err) {
    t.is(err.code, 'KEYSTORE_UNAVAILABLE')
  }

  t.ok(fs.readFileSync(file).equals(before))
})

test('identity-store: no codec behaves as before (plain v1)', async (t) => {
  const dir = await tmp(t)
  const file = path.join(dir, 'secrets', 'identity.json')
  t.is(loadIdentity(file, null), null)
  const kp = crypto.keyPair()
  saveIdentity(file, kp, null)
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  t.is(raw.secretKey, hex(kp.secretKey))
  t.is(raw.v, undefined)
  const back = loadIdentity(file, null)
  t.is(hex(back.secretKey), hex(kp.secretKey))
  // an unavailable codec also uses the plain path and does not migrate
  const off = fakeCodec()
  off.ok = false
  loadIdentity(file, off)
  t.is(JSON.parse(fs.readFileSync(file, 'utf8')).secretKey, hex(kp.secretKey))
})

test('identity-store: an unknown identity format throws and is never replaced (regression)', async (t) => {
  t.timeout(120000)
  const kp = crypto.keyPair()
  const legacyKeys = { publicKey: hex(kp.publicKey), secretKey: hex(kp.secretKey) }
  const fixtures = [
    ['future version', JSON.stringify({ v: 4, data: 'future' })],
    ['future version with legacy keys', JSON.stringify({ v: 4, ...legacyKeys })],
    ['unknown encryption', JSON.stringify({ v: 2, enc: 'tpm', data: 'AAAA' })]
  ]
  const storageDir = await tmp(t)
  const file = path.join(storageDir, 'secrets', 'identity.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  for (const [label, contents] of fixtures) {
    fs.writeFileSync(file, contents)
    const before = fs.readFileSync(file)
    try {
      loadIdentity(file, fakeCodec())
      t.fail(`${label}: loadIdentity accepted an unknown format`)
    } catch (err) {
      t.is(err.code, 'KEYSTORE_UNAVAILABLE', label)
    }
    // The startup loader must throw without generating and saving a new identity.
    const core = new SpacesCore({ storageDir, bootstrap: [], secretsCodec: fakeCodec() })
    t.exception(() => core._loadIdentity(), /keystore/i)
    t.ok(fs.existsSync(file) && fs.readFileSync(file).equals(before), `${label}: identity.json untouched`)
  }
})

test('identity-store: a corrupt identity file is moved aside, not overwritten', async (t) => {
  const dir = await tmp(t)
  const file = path.join(dir, 'identity.json')
  for (const contents of ['{', '[1, 2, 3]', 'null', '']) {
    fs.writeFileSync(file, contents)
    t.is(loadIdentity(file, fakeCodec()), null, JSON.stringify(contents))
    t.absent(fs.existsSync(file), 'identity.json moved away')
    const kept = fs.readdirSync(dir).filter((n) => n.startsWith('identity.json.corrupt-'))
    t.ok(
      kept.some((n) => fs.readFileSync(path.join(dir, n), 'utf8') === contents),
      'bytes kept aside'
    )
    for (const n of kept) fs.rmSync(path.join(dir, n))
  }
})
