import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSecretsCodec, resolveSecretKey, requireSecretKey } from '../src/secrets-codec.ts'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'server-secrets-test-'))

// Round-trip: decrypt(encrypt(buf)) === buf; random nonce per encryption
{
  const key = crypto.randomBytes(32)
  const codec = createSecretsCodec(key)
  assert.equal(codec.isAvailable(), true)

  const msg = crypto.randomBytes(100)
  const enc1 = codec.encrypt(msg)
  const enc2 = codec.encrypt(msg)
  assert.notEqual(enc1.toString('hex'), enc2.toString('hex'), 'random nonce: ciphertexts must differ')
  assert.deepEqual(Buffer.from(codec.decrypt(enc1)), msg)
  assert.deepEqual(Buffer.from(codec.decrypt(enc2)), msg)
  // layout: 24-byte nonce + ciphertext (message + 16-byte MAC)
  assert.equal(enc1.length, 24 + 16 + 100)
}

// Empty message round-trip
{
  const codec = createSecretsCodec(crypto.randomBytes(32))
  const enc = codec.encrypt(Buffer.alloc(0))
  assert.equal(enc.length, 24 + 16)
  assert.equal(Buffer.from(codec.decrypt(enc)).length, 0)
}

// Wrong key: clear error, and the failed attempt does not corrupt the input
{
  const key = crypto.randomBytes(32)
  const codec = createSecretsCodec(key)
  const msg = crypto.randomBytes(50)
  const enc = codec.encrypt(msg)
  const encHex = enc.toString('hex')

  const wrong = createSecretsCodec(crypto.randomBytes(32))
  assert.throws(() => wrong.decrypt(enc), /cannot decrypt secret — wrong secret key/)
  assert.equal(enc.toString('hex'), encHex, 'input buffer not modified by the failed decrypt')

  // the right key still decrypts the same bytes afterwards
  assert.deepEqual(Buffer.from(codec.decrypt(enc)), msg)
}

// Malformed / corrupt input: clear error, no crash
{
  const codec = createSecretsCodec(crypto.randomBytes(32))
  assert.throws(() => codec.decrypt(crypto.randomBytes(10)), /too short/)
  assert.throws(() => codec.decrypt(crypto.randomBytes(64)), /cannot decrypt secret/)
  assert.throws(() => codec.decrypt(Buffer.alloc(40)), /cannot decrypt secret/)
}

// Key length validation
assert.throws(() => createSecretsCodec(crypto.randomBytes(31)), /secret key must be 32 bytes/)
assert.throws(() => createSecretsCodec(crypto.randomBytes(33)), /secret key must be 32 bytes/)

// resolveSecretKey precedence: env hex > key file > <dataDir>/secret.key
{
  const envKey = crypto.randomBytes(32)
  const fileKey = crypto.randomBytes(32)
  const dirKey = crypto.randomBytes(32)
  const rawKey = crypto.randomBytes(32)

  const dataDir = fs.mkdtempSync(path.join(tmpRoot, 'd-'))
  const customFile = path.join(dataDir, 'custom.key')
  const rawFile = path.join(dataDir, 'raw.key')
  fs.writeFileSync(path.join(dataDir, 'secret.key'), dirKey.toString('hex'))
  fs.writeFileSync(customFile, fileKey.toString('hex') + '\n')
  fs.writeFileSync(rawFile, rawKey)

  // 1. env hex wins over file and data dir
  assert.deepEqual(
    resolveSecretKey({ env: { PEERNOTES_SECRET_KEY: envKey.toString('hex') }, secretKeyFile: customFile, dataDir }),
    envKey
  )
  // 2. key file wins over <dataDir>/secret.key (trailing newline tolerated)
  assert.deepEqual(resolveSecretKey({ env: {}, secretKeyFile: customFile, dataDir }), fileKey)
  // 2b. raw 32-byte key file
  assert.deepEqual(resolveSecretKey({ env: {}, secretKeyFile: rawFile, dataDir }), rawKey)
  // 3. <dataDir>/secret.key fallback
  assert.deepEqual(resolveSecretKey({ env: {}, dataDir }), dirKey)
  // empty env value counts as unset → falls through to the file
  assert.deepEqual(resolveSecretKey({ env: { PEERNOTES_SECRET_KEY: '' }, dataDir }), dirKey)

  // 4. nothing resolves → null
  const emptyDir = fs.mkdtempSync(path.join(tmpRoot, 'd-'))
  assert.equal(resolveSecretKey({ env: {}, dataDir: emptyDir }), null)

  // 5. requireSecretKey: clear error when the key is genuinely needed
  assert.throws(() => requireSecretKey({ env: {}, dataDir: emptyDir }), /no secret key found/)

  // 6. invalid values produce clear errors
  assert.throws(
    () => resolveSecretKey({ env: { PEERNOTES_SECRET_KEY: 'not-hex!' }, dataDir: emptyDir }),
    /PEERNOTES_SECRET_KEY must be 64 hex characters/
  )
  assert.throws(
    () => resolveSecretKey({ env: {}, secretKeyFile: path.join(emptyDir, 'missing.key'), dataDir: emptyDir }),
    /cannot read secret key file/
  )
  fs.writeFileSync(path.join(emptyDir, 'bad.key'), 'zz')
  assert.throws(
    () => resolveSecretKey({ env: {}, secretKeyFile: path.join(emptyDir, 'bad.key'), dataDir: emptyDir }),
    /bad.key/
  )
}

fs.rmSync(tmpRoot, { recursive: true, force: true })
console.log('secrets tests passed')
