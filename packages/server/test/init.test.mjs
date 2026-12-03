import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { run } from '../src/commands/init.ts'
import { paths } from '../src/paths.ts'
import { createSecretsCodec } from '../src/secrets-codec.ts'

const IS_WINDOWS = process.platform === 'win32'
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'server-init-test-'))

// A path that does not exist yet, so init's own mkdir (mode 0700) creates it.
function fresh() {
  return path.join(fs.mkdtempSync(path.join(tmpRoot, 'd-')), 'data')
}

const quiet = { log() {} }
function captureLogger() {
  const lines = []
  return {
    logger: {
      log(level, event, fields) {
        lines.push(JSON.stringify({ level, event, fields }))
      }
    },
    lines
  }
}

function mode(p) {
  return fs.statSync(p).mode & 0o777
}

function snapshot(dir) {
  const out = new Map()
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name)
      if (e.isDirectory()) walk(full)
      else out.set(path.relative(dir, full), { mtimeMs: fs.statSync(full).mtimeMs, content: fs.readFileSync(full) })
    }
  }
  walk(dir)
  return out
}

function assertUnchanged(before, after, label) {
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), `${label}: same file set`)
  for (const [rel, s] of before) {
    assert.equal(after.get(rel).mtimeMs, s.mtimeMs, `${label}: ${rel} mtime unchanged`)
    assert.deepEqual(after.get(rel).content, s.content, `${label}: ${rel} content unchanged`)
  }
}

async function expectReject(fn, re) {
  try {
    await fn()
  } catch (err) {
    assert.match(err.message, re)
    return err
  }
  throw new Error(`expected rejection matching ${re}`)
}

// First init: creates server.json, secret.key, mcp-token and core/ with an
// encrypted identity (spec scenario "First init")
{
  const dir = fresh()
  const cap = captureLogger()
  const res = await run({ name: 'Home server', data: dir }, { env: {}, logger: cap.logger })
  assert.equal(res.code, 0)
  assert.equal(res.created, true)
  assert.equal(res.dataDir, dir)

  const p = paths(dir)
  assert.ok(fs.existsSync(p.config), 'server.json exists')
  assert.ok(fs.existsSync(p.secretKey), 'secret.key exists')
  assert.ok(fs.existsSync(p.mcpToken), 'mcp-token exists')
  assert.ok(fs.statSync(p.core).isDirectory(), 'core/ exists')

  const cfg = JSON.parse(fs.readFileSync(p.config, 'utf8'))
  assert.equal(cfg.version, 1)
  assert.equal(cfg.deviceName, 'Home server')

  const keyHex = fs.readFileSync(p.secretKey, 'utf8').trim()
  const tokenHex = fs.readFileSync(p.mcpToken, 'utf8').trim()
  assert.match(keyHex, /^[0-9a-f]{64}$/, 'secret.key is 32 bytes hex')
  assert.match(tokenHex, /^[0-9a-f]{64}$/, 'mcp-token is 32 bytes hex')
  assert.notEqual(keyHex, tokenHex)

  // The identity file is encrypted with the secret key: v2 'os' envelope,
  // no plaintext secretKey, and the payload decrypts with secret.key.
  const idFile = path.join(p.core, 'secrets', 'identity.json')
  assert.ok(fs.existsSync(idFile), 'identity.json exists')
  const rawId = fs.readFileSync(idFile, 'utf8')
  assert.ok(!rawId.includes('"secretKey"'), 'identity.json must not contain a plaintext secretKey')
  const id = JSON.parse(rawId)
  assert.equal(id.v, 2)
  assert.equal(id.enc, 'os')
  const codec = createSecretsCodec(Buffer.from(keyHex, 'hex'))
  const secret = Buffer.from(codec.decrypt(Buffer.from(id.data, 'base64')))
  assert.equal(secret.length, 64)
  assert.equal(secret.subarray(32).toString('hex'), id.publicKey, 'identity decrypts with secret.key')

  // No log line contains the secret key or the MCP token
  for (const line of cap.lines) {
    assert.ok(!line.includes(keyHex), `log leaks secret key: ${line}`)
    assert.ok(!line.includes(tokenHex), `log leaks MCP token: ${line}`)
  }

  if (!IS_WINDOWS) {
    assert.equal(mode(p.secretKey), 0o600, 'secret.key mode 0600')
    assert.equal(mode(p.mcpToken), 0o600, 'mcp-token mode 0600')
    assert.equal(mode(p.config), 0o600, 'server.json mode 0600')
    assert.equal(mode(dir), 0o700, 'data dir mode 0700')
    assert.equal(mode(p.core), 0o700, 'core/ mode 0700')
    assert.equal(mode(path.join(p.core, 'secrets')), 0o700, 'core/secrets/ mode 0700')
  }
}

// Init again is idempotent: nothing changes, exit 0 (spec scenario "Init again")
{
  const dir = fresh()
  await run({ data: dir }, { env: {}, logger: quiet })
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, 'server.json'), 'utf8')).deviceName,
    'Home server',
    'default device name'
  )
  const before = snapshot(dir)

  const res = await run({ data: dir, name: 'Ignored rename' }, { env: {}, logger: quiet })
  assert.equal(res.code, 0)
  assert.equal(res.created, false)
  assertUnchanged(before, snapshot(dir), 're-init')
  // --name is ignored on an initialised directory
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'server.json'), 'utf8')).deviceName, 'Home server')
}

// A world-writable data dir is refused (skipped on Windows)
if (!IS_WINDOWS) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'd-'))
  fs.chmodSync(dir, 0o777)
  await expectReject(() => run({ data: dir }, { env: {}, logger: quiet }), /world-writable/)
  assert.ok(!fs.existsSync(path.join(dir, 'server.json')), 'nothing written')
  assert.ok(!fs.existsSync(path.join(dir, 'secret.key')), 'nothing written')
  assert.ok(!fs.existsSync(path.join(dir, 'core')), 'no core directory created')
}

// --force is refused when the core already holds an identity
{
  const dir = fresh()
  await run({ data: dir }, { env: {}, logger: quiet })
  const before = snapshot(dir)
  await expectReject(() => run({ data: dir, force: true }, { env: {}, logger: quiet }), /--force refused/)
  assertUnchanged(before, snapshot(dir), 'force refused')
}

// --force recovers a partially initialised directory (server.json but no
// identity), preserving existing config
{
  const dir = fresh()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'server.json'),
    JSON.stringify({ version: 1, deviceName: 'Keep me', mcp: { port: 1234 } })
  )
  const res = await run({ data: dir, force: true }, { env: {}, logger: quiet })
  assert.equal(res.created, true)
  assert.ok(fs.existsSync(path.join(dir, 'core', 'secrets', 'identity.json')), 'identity created')
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'server.json'), 'utf8'))
  assert.equal(cfg.deviceName, 'Keep me', 'existing device name preserved')
  assert.equal(cfg.mcp.port, 1234, 'existing mcp config preserved')
}

// PEERNOTES_SECRET_KEY: no secret.key file is written; the identity is
// encrypted with the env key
{
  const dir = fresh()
  const envKey = crypto.randomBytes(32)
  const res = await run({ data: dir }, { env: { PEERNOTES_SECRET_KEY: envKey.toString('hex') }, logger: quiet })
  assert.equal(res.created, true)
  assert.ok(!fs.existsSync(path.join(dir, 'secret.key')), 'secret.key not written when the key comes from env')
  assert.ok(fs.existsSync(path.join(dir, 'mcp-token')), 'mcp-token still written')
  const id = JSON.parse(fs.readFileSync(path.join(dir, 'core', 'secrets', 'identity.json'), 'utf8'))
  const secret = Buffer.from(createSecretsCodec(envKey).decrypt(Buffer.from(id.data, 'base64')))
  assert.equal(secret.length, 64, 'identity decrypts with the env key')
}

// Wrong secret key on an existing identity: clear error, identity untouched
// (spec scenario "Wrong key")
{
  const dir = fresh()
  await run({ data: dir }, { env: {}, logger: quiet })
  const idFile = path.join(dir, 'core', 'secrets', 'identity.json')
  const before = fs.readFileSync(idFile)

  // simulate key loss: a different key file, no server.json marker → init
  // re-opens the core and must refuse to touch the identity
  fs.writeFileSync(path.join(dir, 'secret.key'), crypto.randomBytes(32).toString('hex'))
  fs.unlinkSync(path.join(dir, 'server.json'))
  await expectReject(() => run({ data: dir }, { env: {}, logger: quiet }), /cannot decrypt identity — wrong secret key/)
  assert.deepEqual(fs.readFileSync(idFile), before, 'identity not overwritten')
}

// --data defaults to PEERNOTES_DATA from the context environment
{
  const base = fs.mkdtempSync(path.join(tmpRoot, 'd-'))
  const res = await run({}, { env: { PEERNOTES_DATA: path.join(base, 'envdata') }, logger: quiet })
  assert.equal(res.dataDir, path.join(base, 'envdata'))
  assert.ok(fs.existsSync(path.join(base, 'envdata', 'server.json')))
}

fs.rmSync(tmpRoot, { recursive: true, force: true })
console.log('init tests passed')
