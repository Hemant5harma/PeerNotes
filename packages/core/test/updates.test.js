const test = require('brittle')
const tmp = require('test-tmp')
const fs = require('fs')
const path = require('path')
const { createHash } = require('crypto')
const crypto = require('hypercore-crypto')
const { spawnSync } = require('child_process')
const {
  parseVersion,
  compareVersions,
  isNewer,
  isFeedRollback,
  canonicalJson,
  signManifest,
  verifyManifest,
  pickArtifact,
  sha256File,
  verifyFile
} = require('../lib/updates')
const { RELEASE_PUBLIC_KEYS } = require('../lib/release-keys')

function manifest() {
  return {
    v: 1,
    version: '0.9.0-beta.2',
    channel: 'beta',
    date: '2026-11-24',
    notes: 'https://example.com/releases/0.9.0-beta.2',
    minSchema: 3,
    artifacts: [
      {
        platform: 'android-apk',
        file: 'peernotes.apk',
        url: 'https://example.com/peernotes.apk',
        size: 3,
        sha256: createHash('sha256').update('abc').digest('hex')
      }
    ]
  }
}

test('updates: offline key generator prints a usable key pair without files', async function (t) {
  const dir = await tmp(t)
  const generated = spawnSync(process.execPath, [path.resolve(__dirname, '../../../scripts/release-key.mjs')], {
    cwd: dir,
    encoding: 'utf8'
  })
  t.is(generated.status, 0, 'generator succeeds')
  const publicKey = /^PUBLIC \(hex\): ([0-9a-f]{64})$/m.exec(generated.stdout)
  const secretKey = /^RELEASE_SIGNING_KEY \(SECRET\): ([0-9a-f]{128})$/m.exec(generated.stdout)
  t.ok(publicKey !== null, 'public key is printed as hex')
  t.ok(secretKey !== null, 'CI secret is printed as hex')
  const value = manifest()
  const verified = verifyManifest(JSON.stringify(value), signManifest(value, secretKey[1]), [publicKey[1]])
  t.is(verified.version, value.version, 'printed key pair signs and verifies')
  t.alike(fs.readdirSync(dir), [], 'no key files written')
})

test('updates: the shipped trust root holds at least one Ed25519 public key', function (t) {
  // An empty list makes every install reject every update, so a release built from it could never update.
  t.ok(RELEASE_PUBLIC_KEYS.length >= 1, 'at least one release key')
  for (const key of RELEASE_PUBLIC_KEYS) t.ok(/^[0-9a-f]{64}$/.test(key), 'a 32-byte public key in lowercase hex')
  t.is(new Set(RELEASE_PUBLIC_KEYS).size, RELEASE_PUBLIC_KEYS.length, 'no duplicates')
})

test('updates: strict versions and numeric beta ordering', function (t) {
  t.alike(parseVersion('0.9.0'), { major: 0, minor: 9, patch: 0, beta: null })
  t.alike(parseVersion('0.9.0-beta.2'), { major: 0, minor: 9, patch: 0, beta: 2 })
  for (const junk of [
    '',
    null,
    9,
    {},
    'v0.9.0',
    '0.9',
    '0.9.0-alpha.1',
    '0.9.0-beta',
    '0.9.0-beta.01',
    '01.9.0',
    '0.9.0+build',
    '0.9.0\n',
    '9007199254740992.0.0'
  ]) {
    t.exception(() => parseVersion(junk), { code: 'INVALID_INPUT' })
  }
  const ordered = [
    '0.8.1',
    '0.9.0-beta.0',
    '0.9.0-beta.2',
    '0.9.0-beta.9',
    '0.9.0-beta.10',
    '0.9.0',
    '0.9.1',
    '0.10.0',
    '1.0.0'
  ]
  for (let i = 0; i < ordered.length; i++) {
    t.is(compareVersions(ordered[i], ordered[i]), 0)
    if (i === 0) continue
    t.is(compareVersions(ordered[i - 1], ordered[i]), -1)
    t.is(compareVersions(ordered[i], ordered[i - 1]), 1)
  }
  t.absent(isNewer('0.9.0-beta.2', '0.8.1'), 'leaving beta never downgrades')
  t.ok(isNewer('0.9.0-beta.2', '0.9.0'), 'release catches up to beta')
  t.absent(isNewer('0.9.0', '0.9.0'), 'strictly newer')
  t.absent(isNewer('0.9.0', '0.9.0-beta.10'))
})

test('updates: a verified feed older than one already seen is a rollback', function (t) {
  t.ok(isFeedRollback('0.1.1', '0.1.0'), 'replayed older feed')
  t.ok(isFeedRollback('0.9.0', '0.9.0-beta.3'), 'beta of an already seen release')
  t.absent(isFeedRollback('0.1.1', '0.1.1'), 'same feed again')
  t.absent(isFeedRollback('0.1.0', '0.1.1'), 'newer feed')
  t.absent(isFeedRollback(undefined, '0.1.0'), 'first run: nothing remembered')
  t.absent(isFeedRollback('garbage', '0.1.0'), 'invalid remembered value never blocks')
})

test('updates: a signed manifest verifies as a file without an APK', async function (t) {
  const file = path.join(await tmp(t), 'manifest.json')
  const manifest = { v: 1, channel: 'stable', version: '0.9.0', artifacts: [] }
  const json = JSON.stringify(manifest, null, 2) + '\n'
  const key = crypto.keyPair()
  const verified = verifyManifest(json, signManifest(manifest, key.secretKey), [key.publicKey.toString('hex')])
  t.absent(pickArtifact(manifest, 'manifest-json'), 'an unverified object cannot describe the signed file')
  const artifact = pickArtifact(verified, 'manifest-json')
  fs.writeFileSync(file, json)
  t.ok(await verifyFile(file, artifact), 'the verified feed description matches the original manifest bytes')
  fs.writeFileSync(file, json + ' ')
  await t.exception(verifyFile(file, artifact), { code: 'UPDATE_UNVERIFIED' })
})

test('updates: canonical JSON and generated Ed25519 key round trip', function (t) {
  t.is(canonicalJson({ z: [{ b: 2, a: 1 }], a: null }), '{"a":null,"z":[{"a":1,"b":2}]}')
  const key = crypto.keyPair()
  const other = crypto.keyPair()
  const original = manifest()
  const sig = signManifest(original, key.secretKey)
  t.is(sig.length, 128)
  const reordered = Object.fromEntries(Object.entries(original).reverse())
  t.is(signManifest(reordered, key.secretKey.toString('hex')), sig, 'same canonical bytes')
  const json = JSON.stringify(reordered, null, 2)
  t.alike(
    verifyManifest(json, sig, [key.publicKey.toString('hex')]),
    original,
    'whitespace and key order do not affect signature'
  )
  t.alike(
    verifyManifest(json, sig, [other.publicKey.toString('hex'), key.publicKey.toString('hex')]),
    original,
    'key rotation'
  )
  t.exception(
    () => verifyManifest(json, sig, [other.publicKey.toString('hex')]),
    { code: 'UPDATE_UNVERIFIED' },
    'wrong key'
  )
  t.exception(
    () => verifyManifest(json, '00'.repeat(64), [key.publicKey.toString('hex')]),
    { code: 'UPDATE_UNVERIFIED' },
    'bad signature'
  )
  t.exception(
    () => verifyManifest(JSON.stringify({ ...original, version: '1.0.0' }), sig, [key.publicKey.toString('hex')]),
    { code: 'UPDATE_UNVERIFIED' },
    'tampered manifest'
  )
  t.exception(() => verifyManifest(json, sig, []), { code: 'UPDATE_UNVERIFIED' }, 'empty trust root fails closed')
  t.exception(
    () => verifyManifest(json, sig, RELEASE_PUBLIC_KEYS),
    { code: 'UPDATE_UNVERIFIED' },
    'a key outside the shipped list is not trusted'
  )
  for (const badSig of ['', 'x'.repeat(128), sig.slice(2), null]) {
    t.exception(() => verifyManifest(json, badSig, [key.publicKey.toString('hex')]), { code: 'UPDATE_UNVERIFIED' })
  }
  t.exception(() => verifyManifest('{', sig, []), { code: 'UPDATE_UNVERIFIED' })
  t.exception(() => signManifest(original, 'not a secret'), { code: 'INVALID_INPUT' })
})

test('updates: signed manifests must have the required shape', function (t) {
  const key = crypto.keyPair()
  const keys = [key.publicKey.toString('hex')]
  const original = manifest()
  const bad = [
    null,
    [],
    { ...original, v: 2 },
    { ...original, version: 'junk' },
    { ...original, channel: 'nightly' },
    { ...original, artifacts: {} }
  ]
  for (const patch of [
    { platform: 'ios' },
    { file: null },
    { file: '' },
    { url: 'http://example.com/app' },
    { url: 'https://' },
    { url: 'https://example.com/ app' },
    { size: -1 },
    { size: '3' },
    { size: 1.5 },
    { sha256: 'g'.repeat(64) },
    { sha256: 'ab' }
  ])
    bad.push({ ...original, artifacts: [{ ...original.artifacts[0], ...patch }] })
  bad.push({ ...original, artifacts: [null] })
  bad.push({ ...original, artifacts: [original.artifacts[0], original.artifacts[0]] })
  for (const value of bad) {
    const sig = signManifest(value, key.secretKey)
    t.exception(() => verifyManifest(JSON.stringify(value), sig, keys), { code: 'UPDATE_UNVERIFIED' })
  }
  for (const platform of [
    'win-x64-nsis',
    'linux-x64-appimage',
    'linux-x64-deb',
    'linux-x64-pacman',
    'android-apk',
    'server-tar'
  ]) {
    const value = { ...original, artifacts: [{ ...original.artifacts[0], platform }] }
    const verified = verifyManifest(JSON.stringify(value), signManifest(value, key.secretKey), keys)
    t.alike(pickArtifact(verified, platform), value.artifacts[0])
  }
  t.is(pickArtifact(original, 'server-tar'), null, 'missing platform')
  t.is(pickArtifact(original, 'ios'), null, 'unsupported platform')
})

test('updates: streaming SHA-256, size and hash verification', async function (t) {
  const dir = await tmp(t)
  const file = path.join(dir, 'artifact')
  const data = Buffer.alloc(2 * 1024 * 1024 + 13, 37)
  fs.writeFileSync(file, data)
  const artifact = { size: data.byteLength, sha256: createHash('sha256').update(data).digest('hex') }
  t.is(await sha256File(file), artifact.sha256, 'multiple stream chunks match SHA-256')
  t.is(await verifyFile(file, artifact), true)
  await t.exception(
    verifyFile(file, { ...artifact, size: artifact.size + 1 }),
    { code: 'UPDATE_UNVERIFIED' },
    'size mismatch'
  )
  await t.exception(
    verifyFile(file, { ...artifact, sha256: '00'.repeat(32) }),
    { code: 'UPDATE_UNVERIFIED' },
    'hash mismatch'
  )
  data[0] ^= 1
  fs.writeFileSync(file, data)
  await t.exception(verifyFile(file, artifact), { code: 'UPDATE_UNVERIFIED' }, 'same-size corruption')
  await t.exception(verifyFile(path.join(dir, 'missing'), artifact), { code: 'UPDATE_UNVERIFIED' }, 'missing file')
  fs.writeFileSync(file, '')
  t.is(await sha256File(file), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
})
