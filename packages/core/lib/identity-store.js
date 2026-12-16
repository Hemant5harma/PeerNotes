const b4a = require('b4a')
const fs = require('#fs')
const path = require('#path')
const fsx = require('./fsx')
const { PeerNotesError } = require('./errors')

// Persistence of secrets/identity.json (the account seed IS the recovery phrase).
//   v1 (plain):     { publicKey: hex, secretKey: hex }          (no codec; file permissions only)
//   v2 (OS keystore): { v: 2, enc: 'os', publicKey: hex, data: base64(codec.encrypt(secretKey 64 bytes)) }
//   v3 (no secret):   { v: 3, publicKey: hex, noSecret: true }  a device that does not hold the account
//                     seed (a linked device with its own key); loads as { publicKey, secretKey: null }
// Never logs or puts key material in an error message.

const KEY_BYTES = 64

function keystoreError(why) {
  return new PeerNotesError(
    'KEYSTORE_UNAVAILABLE',
    'Your identity is protected by the operating system keystore, which is not available (' +
      why +
      '). Nothing was changed'
  )
}

function codecReady(codec) {
  if (!codec) return false
  try {
    return !!codec.isAvailable()
  } catch {
    return false
  }
}

function wipe(buf) {
  try {
    if (buf && buf.fill) buf.fill(0)
  } catch {
    // A failed fill may leave secret bytes in memory.
  }
}

function writeSecretFileAtomic(file, text) {
  fsx.mkdirp(path.dirname(file))
  const tmp = file + '.tmp'
  const fd = fs.openSync(tmp, 'w', 0o600)
  try {
    fs.writeSync(fd, text)
    try {
      fs.fsyncSync(fd)
    } catch {
      // The write can proceed without fsync, but crash durability is reduced.
    }
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
}

function encode(kp, codec) {
  const secret = b4a.from(kp.secretKey)
  let enc
  try {
    enc = b4a.from(codec.encrypt(secret))
    return JSON.stringify(
      { v: 2, enc: 'os', publicKey: b4a.toString(b4a.from(kp.publicKey), 'hex'), data: b4a.toString(enc, 'base64') },
      null,
      2
    )
  } finally {
    wipe(secret)
  }
}

// Persist an identity key pair ({ publicKey, secretKey } Buffers).
function saveIdentity(file, kp, codec) {
  if (!kp.secretKey) {
    fsx.writeJsonAtomic(
      file,
      { v: 3, publicKey: b4a.toString(b4a.from(kp.publicKey), 'hex'), noSecret: true },
      { secret: true }
    )
    return
  }
  if (codecReady(codec)) {
    let text
    try {
      text = encode(kp, codec)
    } catch {
      throw keystoreError('encryption failed')
    }
    writeSecretFileAtomic(file, text)
    return
  }
  fsx.writeJsonAtomic(
    file,
    { publicKey: b4a.toString(b4a.from(kp.publicKey), 'hex'), secretKey: b4a.toString(b4a.from(kp.secretKey), 'hex') },
    { secret: true }
  )
}

// Returns { publicKey, secretKey } Buffers, or null if there is no usable file
// (the caller then creates a new identity; a corrupt file is first moved aside
// to identity.json.corrupt-<time>). Throws KEYSTORE_UNAVAILABLE when the identity
// cannot be decrypted or is an unknown (e.g. newer) format; the file is never
// modified in those cases.
function loadIdentity(file, codec, log) {
  let raw
  try {
    raw = JSON.parse(b4a.toString(fs.readFileSync(file)))
  } catch (err) {
    if (err.code === 'ENOENT') return null
    if (!(err instanceof SyntaxError)) throw err
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    // not an identity at all: keep the bytes for recovery, then start fresh
    if (log) log('warn', 'identity-corrupt')
    fs.renameSync(file, file + '.corrupt-' + Date.now())
    return null
  }

  if (raw.v === 3 && raw.noSecret === true) {
    if (typeof raw.publicKey !== 'string' || !/^[0-9a-f]{64}$/.test(raw.publicKey)) throw keystoreError('unreadable')
    return { publicKey: b4a.from(raw.publicKey, 'hex'), secretKey: null }
  }

  if (raw.v === 2 && raw.enc === 'os') {
    if (!codecReady(codec)) throw keystoreError('unavailable')
    if (typeof raw.data !== 'string') throw keystoreError('unreadable')
    let secret = null
    try {
      secret = b4a.from(codec.decrypt(b4a.from(raw.data, 'base64')))
      if (secret.length !== KEY_BYTES) throw new Error('size')
      const pub = b4a.from(secret.subarray(32))
      if (typeof raw.publicKey === 'string' && b4a.toString(pub, 'hex') !== raw.publicKey) throw new Error('mismatch')
      return { publicKey: pub, secretKey: secret }
    } catch {
      wipe(secret)
      throw keystoreError('decryption failed')
    }
  }

  if ((raw.v === undefined || raw.v === 1) && typeof raw.publicKey === 'string' && typeof raw.secretKey === 'string') {
    const kp = { publicKey: b4a.from(raw.publicKey, 'hex'), secretKey: b4a.from(raw.secretKey, 'hex') }
    if (codecReady(codec)) {
      // v1 -> v2 migration: rewrite encrypted in place (temp + fsync + rename), no plain copy kept.
      try {
        saveIdentity(file, kp, codec)
      } catch (err) {
        try {
          fs.unlinkSync(file + '.tmp')
        } catch {
          // A failed unlink can leave the temporary identity file on disk.
        }
        if (log) log('warn', 'identity-migrate-failed', { code: err.code })
      }
    }
    return kp
  }
  // A newer or unknown format: never let the caller replace the account seed.
  throw keystoreError('unreadable')
}

module.exports = { loadIdentity, saveIdentity }
