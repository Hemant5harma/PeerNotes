'use strict'

// Backup encryption helpers. Node/Electron only.
// Per-file format: MAGIC(4) | secretstream header(24) | chunks. Plaintext is
// split into CHUNK-sized messages; the last one carries TAG_FINAL, so truncation
// and reordering are detected. Only libsodium primitives (sodium-native) are used.

const sodium = require('sodium-native')
const b4a = require('b4a')

const MAGIC = b4a.from('PNB1')
const KEYBYTES = sodium.crypto_secretstream_xchacha20poly1305_KEYBYTES
const HEADERBYTES = sodium.crypto_secretstream_xchacha20poly1305_HEADERBYTES
const ABYTES = sodium.crypto_secretstream_xchacha20poly1305_ABYTES
const STATEBYTES = sodium.crypto_secretstream_xchacha20poly1305_STATEBYTES
const TAG_MESSAGE = sodium.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE
const TAG_FINAL = sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL
const CHUNK = 1024 * 1024
const KEY_CHECK_PLAINTEXT = 'peernotes-backup-keycheck-v1'

function generateKey() {
  const key = b4a.alloc(KEYBYTES)
  sodium.randombytes_buf(key)
  return key
}

function assertKey(key) {
  if (!b4a.isBuffer(key) || key.byteLength !== KEYBYTES) throw new Error('Invalid backup key')
}

function encrypt(key, plaintext) {
  assertKey(key)
  const data = b4a.isBuffer(plaintext) ? plaintext : b4a.from(plaintext)
  const state = b4a.alloc(STATEBYTES)
  const header = b4a.alloc(HEADERBYTES)
  sodium.crypto_secretstream_xchacha20poly1305_init_push(state, header, key)
  const parts = [MAGIC, header]
  let off = 0
  for (;;) {
    const end = Math.min(off + CHUNK, data.byteLength)
    const final = end >= data.byteLength
    const msg = data.subarray(off, end)
    const cipher = b4a.allocUnsafe(msg.byteLength + ABYTES)
    sodium.crypto_secretstream_xchacha20poly1305_push(state, cipher, msg, null, final ? TAG_FINAL : TAG_MESSAGE)
    parts.push(cipher)
    off = end
    if (final) break
  }
  return b4a.concat(parts)
}

// Returns the plaintext Buffer; throws Error('Decryption failed') on a wrong key or tampering.
function decrypt(key, blob) {
  assertKey(key)
  const fail = () => new Error('Decryption failed')
  if (!b4a.isBuffer(blob) || blob.byteLength < MAGIC.byteLength + HEADERBYTES + ABYTES) throw fail()
  if (!b4a.equals(blob.subarray(0, MAGIC.byteLength), MAGIC)) throw fail()
  const header = blob.subarray(MAGIC.byteLength, MAGIC.byteLength + HEADERBYTES)
  const state = b4a.alloc(STATEBYTES)
  try {
    sodium.crypto_secretstream_xchacha20poly1305_init_pull(state, header, key)
  } catch {
    throw fail()
  }
  const out = []
  const tag = b4a.alloc(1)
  let off = MAGIC.byteLength + HEADERBYTES
  let sawFinal = false
  while (off < blob.byteLength) {
    const remaining = blob.byteLength - off
    const len = remaining > CHUNK + ABYTES ? CHUNK + ABYTES : remaining
    if (len < ABYTES) throw fail()
    const cipher = blob.subarray(off, off + len)
    const msg = b4a.allocUnsafe(len - ABYTES)
    try {
      sodium.crypto_secretstream_xchacha20poly1305_pull(state, msg, tag, cipher, null)
    } catch {
      throw fail()
    }
    out.push(msg)
    off += len
    if (tag[0] === TAG_FINAL) {
      sawFinal = true
      break
    }
  }
  if (!sawFinal || off !== blob.byteLength) throw fail()
  return b4a.concat(out)
}

function makeKeyCheck(key) {
  return b4a.toString(encrypt(key, KEY_CHECK_PLAINTEXT), 'base64')
}

function verifyKeyCheck(key, keyCheck) {
  try {
    const plain = decrypt(key, b4a.from(keyCheck, 'base64'))
    return b4a.toString(plain) === KEY_CHECK_PLAINTEXT
  } catch {
    return false
  }
}

module.exports = { generateKey, encrypt, decrypt, makeKeyCheck, verifyKeyCheck, KEYBYTES, CHUNK }
