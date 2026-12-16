import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import updates from '../../packages/core/lib/updates.js'
import constants from '../../packages/core/lib/constants.js'

const require = createRequire(new URL('../../packages/core/package.json', import.meta.url))
const crypto = require('hypercore-crypto')
const script = fileURLToPath(new URL('../release-manifest.mjs', import.meta.url))
const names = (v) => ({
  'win-x64-nsis': `PeerNotes-${v}-x64.exe`,
  'linux-x64-appimage': `PeerNotes-${v}-x86_64.AppImage`,
  'linux-x64-deb': `peernotes_${v}_amd64.deb`,
  'linux-x64-pacman': `peernotes-${v}-x86_64.pacman`,
  'android-apk': `PeerNotes-${v}.apk`,
  'server-tar': `peernotes-server-${v}.tar.gz`
})

function fixture(t, version = '1.2.3') {
  const root = mkdtempSync(path.join(os.tmpdir(), 'peernotes-manifest-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = path.join(root, 'artifacts')
  const out = path.join(root, 'out')
  mkdirSync(dir)
  mkdirSync(out)
  for (const file of Object.values(names(version))) writeFileSync(path.join(dir, file), `bytes for ${file}\n`)
  writeFileSync(path.join(dir, 'latest.yml'), 'ignored metadata')
  const key = crypto.keyPair()
  t.after(() => key.secretKey.fill(0))
  const read = (file) => readFileSync(path.join(out, file), 'utf8')
  const feed = (channel, v, minSchema = constants.SCHEMA_VERSION) => {
    const file = path.join(root, `${channel}.json`)
    writeFileSync(file, JSON.stringify({ version: v, minSchema }))
    return ['--feeds', root]
  }
  const trust = ['--trusted-key', key.publicKey.toString('hex')]
  const run = (extra = [], signingKey = key.secretKey.toString('hex'), trusted = trust, tag = `v${version}`) => {
    const env = { ...process.env }
    delete env.RELEASE_SIGNING_KEY
    if (signingKey !== null) env.RELEASE_SIGNING_KEY = signingKey
    return spawnSync(
      process.execPath,
      [
        script,
        '--dir',
        dir,
        '--version',
        version,
        '--base-url',
        `https://github.com/Hemant5harma/PeerNotes/releases/download/${tag}`,
        '--out',
        out,
        ...trusted,
        ...extra
      ],
      { env, encoding: 'utf8' }
    )
  }
  return { dir, out, read, feed, run, key }
}

test('maps all platforms, hashes exact bytes and signs manifest and identical feeds', (t) => {
  const f = fixture(t)
  const result = f.run()
  assert.equal(result.status, 0, result.stderr)
  const json = f.read('manifest.json')
  const sig = f.read('manifest.json.sig')
  const manifest = updates.verifyManifest(json, sig, [f.key.publicKey.toString('hex')])
  assert.equal(manifest.v, 1)
  assert.equal(manifest.version, '1.2.3')
  assert.equal(manifest.channel, 'stable')
  assert.equal(manifest.minSchema, constants.SCHEMA_VERSION)
  assert.equal(new Date(manifest.date).toISOString(), manifest.date)
  assert.equal(manifest.notes, 'https://github.com/Hemant5harma/PeerNotes/releases/tag/v1.2.3')
  assert.equal(manifest.artifacts.length, 6)
  for (const [platform, file] of Object.entries(names('1.2.3'))) {
    const artifact = updates.pickArtifact(manifest, platform)
    const bytes = readFileSync(path.join(f.dir, file))
    assert.deepEqual(artifact, {
      platform,
      file,
      url: `https://github.com/Hemant5harma/PeerNotes/releases/download/v1.2.3/${file}`,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex')
    })
  }
  for (const channel of ['stable', 'beta']) {
    assert.equal(f.read(`${channel}.json`), json)
    assert.equal(f.read(`${channel}.json.sig`), sig)
  }
})

test('missing or invalid signing key fails without writing files or disclosing it', (t) => {
  const f = fixture(t)
  for (const key of [null, 'secret-that-must-not-be-printed']) {
    const result = f.run([], key)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /RELEASE_SIGNING_KEY/)
    if (key) assert.ok(!(result.stdout + result.stderr).includes(key))
    assert.deepEqual(readdirSync(f.out), [])
  }
})

test('a signing key that the apps do not trust fails without writing files', (t) => {
  const f = fixture(t)
  const other = crypto.keyPair()
  t.after(() => other.secretKey.fill(0))
  const secret = other.secretKey.toString('hex')
  // Neither the test's own key nor the shipped release keys match this secret.
  for (const trusted of [['--trusted-key', f.key.publicKey.toString('hex')], []]) {
    const result = f.run([], secret, trusted)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /does not match any public key in packages\/core\/lib\/release-keys\.js/)
    assert.ok(!(result.stdout + result.stderr).includes(secret))
    assert.deepEqual(readdirSync(f.out), [])
  }
})

for (const [current, updateBeta] of [
  ['1.2.3-beta.9', true],
  ['1.2.2', true],
  ['1.2.3', false],
  ['1.3.0-beta.1', false]
]) {
  test(`stable release with beta feed ${current}: update beta = ${updateBeta}`, (t) => {
    const f = fixture(t)
    writeFileSync(path.join(f.out, 'beta.json'), 'existing beta')
    writeFileSync(path.join(f.out, 'beta.json.sig'), 'existing signature')
    const result = f.run(f.feed('beta', current))
    assert.equal(result.status, 0, result.stderr)
    assert.equal(f.read('stable.json'), f.read('manifest.json'))
    assert.equal(f.read('beta.json'), updateBeta ? f.read('manifest.json') : 'existing beta')
    assert.equal(f.read('beta.json.sig'), updateBeta ? f.read('manifest.json.sig') : 'existing signature')
  })
}

test('beta release writes only beta and leaves stable files untouched', (t) => {
  const f = fixture(t, '1.3.0-beta.2')
  writeFileSync(path.join(f.out, 'stable.json'), 'existing stable')
  writeFileSync(path.join(f.out, 'stable.json.sig'), 'existing signature')
  const result = f.run([...f.feed('stable', '1.2.3'), ...f.feed('beta', '1.3.0-beta.1')])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(f.read('stable.json'), 'existing stable')
  assert.equal(f.read('stable.json.sig'), 'existing signature')
  assert.equal(f.read('beta.json'), f.read('manifest.json'))
  assert.equal(f.read('beta.json.sig'), f.read('manifest.json.sig'))
  assert.equal(
    updates.verifyManifest(f.read('beta.json'), f.read('beta.json.sig'), [f.key.publicKey.toString('hex')]).channel,
    'beta'
  )
})

test('incomplete artifacts fail before writing feeds', (t) => {
  const f = fixture(t)
  rmSync(path.join(f.dir, names('1.2.3')['android-apk']))
  const result = f.run()
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Missing release artifact: PeerNotes-1.2.3.apk/)
  assert.deepEqual(readdirSync(f.out), [])
})

test('an older release cannot regress its channel feed', (t) => {
  const f = fixture(t)
  const result = f.run(f.feed('stable', '1.3.0'))
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Refusing to move the stable feed backwards/)
  assert.deepEqual(readdirSync(f.out), [])
})

const onlyApp = { desktop: 4, mobile: 1, server: 1 }
for (const [app, count] of Object.entries(onlyApp)) {
  test(`a ${app} release needs only its own files and moves only its own feeds`, (t) => {
    const f = fixture(t)
    for (const [platform, file] of Object.entries(names('1.2.3'))) {
      const owner = { 'android-apk': 'mobile', 'server-tar': 'server' }[platform] ?? 'desktop'
      if (owner !== app) rmSync(path.join(f.dir, file))
    }
    const feeds = [...f.feed('stable', '1.2.0'), ...f.feed(`${app}-stable`, '1.2.2')]
    const result = f.run(['--app', app, ...feeds], undefined, undefined, `${app}-v1.2.3`)
    assert.equal(result.status, 0, result.stderr)
    const written = ['manifest.json', `${app}-stable.json`, `${app}-beta.json`]
    assert.deepEqual(readdirSync(f.out).sort(), written.flatMap((name) => [name, `${name}.sig`]).sort())
    const manifest = JSON.parse(f.read(`${app}-stable.json`))
    assert.equal(manifest.app, app)
    assert.equal(manifest.artifacts.length, count)
    assert.equal(manifest.notes, `https://github.com/Hemant5harma/PeerNotes/releases/tag/${app}-v1.2.3`)
    for (const { url } of manifest.artifacts) assert.ok(url.includes(`/download/${app}-v1.2.3/`))
  })
}

test('a release of every app also starts the per-app feeds', (t) => {
  const f = fixture(t)
  const result = f.run(['--app', 'mobile'])
  assert.equal(result.status, 0, result.stderr)
  const manifest = JSON.parse(f.read('mobile-stable.json'))
  assert.ok(manifest.artifacts[0].url.includes('/download/v1.2.3/'))
})

test('an app release is refused before the first joint release, after a schema change, or backwards', (t) => {
  const f = fixture(t)
  const run = (...feeds) => f.run(['--app', 'desktop', ...feeds.flat()], undefined, undefined, 'desktop-v1.2.3')
  const refused = (result, message) => {
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, message)
    assert.deepEqual(readdirSync(f.out), [])
  }
  refused(run(f.feed('stable', '1.2.0')), /No desktop stable feed yet/)
  refused(run(f.feed('desktop-stable', '1.2.2'), f.feed('stable', '1.2.0', 1)), /data schema changed/)
  refused(
    run(f.feed('desktop-stable', '1.3.0'), f.feed('stable', '1.2.0')),
    /Refusing to move the stable feed backwards/
  )
})
