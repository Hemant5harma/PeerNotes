const Protomux = require('protomux')
const c = require('compact-encoding')
const sodium = require('sodium-native')
const b4a = require('b4a')
const EventEmitter = require('bare-events')
const { PRESENCE_PROTOCOL } = require('./constants')

// Live-cursor presence: ephemeral, encrypted Yjs awareness updates relayed between
// peers of one space. Nothing is persisted. The channel is keyed by the space
// discoveryKey and every frame is sealed with a key derived from the space
// encryption key, so only space members can read or forge frames.

const KEY_CONTEXT = 'peernotes-presence-v1'
const MAX_UPDATE_BYTES = 4096 // decoded awareness update
const MAX_WIRE_BYTES = 8192 // nonce + MAC + base64 JSON envelope of a max-size update
const NOTE_ID_RE = /^[0-9a-f]{32}$/ // note ids are 16 random bytes in hex (see ids.newId)
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/
const RATE_PER_SEC = 20

function deriveKey(encryptionKey) {
  const key = b4a.alloc(sodium.crypto_generichash_BYTES)
  sodium.crypto_generichash(key, b4a.from(KEY_CONTEXT), encryptionKey)
  return key
}

function seal(key, plain) {
  const nonce = b4a.alloc(sodium.crypto_secretbox_NONCEBYTES)
  sodium.randombytes_buf(nonce)
  const box = b4a.alloc(plain.byteLength + sodium.crypto_secretbox_MACBYTES)
  sodium.crypto_secretbox_easy(box, plain, nonce, key)
  return b4a.concat([nonce, box])
}

function open(key, wire) {
  const n = sodium.crypto_secretbox_NONCEBYTES
  if (wire.byteLength <= n + sodium.crypto_secretbox_MACBYTES) return null
  const nonce = wire.subarray(0, n)
  const box = wire.subarray(n)
  const out = b4a.alloc(box.byteLength - sodium.crypto_secretbox_MACBYTES)
  return sodium.crypto_secretbox_open_easy(out, box, nonce, key) ? out : null
}

class Presence extends EventEmitter {
  constructor({ discoveryKey, encryptionKey, log, now = Date.now }) {
    super()
    if (!encryptionKey || encryptionKey.byteLength === 0) throw new Error('presence needs the space encryption key')
    this.discoveryKey = discoveryKey
    this.key = deriveKey(encryptionKey)
    this.log = log || (() => {})
    this.now = now
    this.channels = new Set()
    this.muxes = new WeakSet()
    this.destroyed = false
  }

  attach(conn) {
    if (this.destroyed) return
    const mux = Protomux.from(conn)
    // Race-safe open (same pattern as SyncStatus): answer a remote open that arrives
    // before our own createChannel instead of letting it be rejected.
    mux.pair({ protocol: PRESENCE_PROTOCOL, id: this.discoveryKey }, () => {
      try {
        this._openChannel(mux)
      } catch (err) {
        this.log('warn', 'presence-pair-error', { message: err.message })
      }
    })
    this._openChannel(mux)
  }

  _openChannel(mux) {
    if (this.destroyed || this.muxes.has(mux)) return
    const entry = { channel: null, send: null, tokens: RATE_PER_SEC, last: this.now() }
    const channel = mux.createChannel({
      protocol: PRESENCE_PROTOCOL,
      id: this.discoveryKey,
      onopen: () => {
        this.channels.add(entry)
      },
      onclose: () => {
        this.channels.delete(entry)
        this.muxes.delete(mux)
      }
    })
    if (channel === null) return
    this.muxes.add(mux)
    entry.channel = channel
    entry.send = channel.addMessage({
      encoding: c.buffer,
      onmessage: (wire) => this._onWire(entry, wire)
    })
    channel.open()
  }

  _allow(entry) {
    const t = this.now()
    entry.tokens = Math.min(RATE_PER_SEC, entry.tokens + ((t - entry.last) / 1000) * RATE_PER_SEC)
    entry.last = t
    if (entry.tokens < 1) return false
    entry.tokens -= 1
    return true
  }

  _onWire(entry, wire) {
    if (this.destroyed || !wire || wire.byteLength > MAX_WIRE_BYTES) return
    if (!this._allow(entry)) return
    let msg
    try {
      const plain = open(this.key, wire)
      if (plain === null) return
      msg = JSON.parse(b4a.toString(plain))
    } catch {
      return
    }
    if (!msg || typeof msg.n !== 'string' || !NOTE_ID_RE.test(msg.n)) return
    if (typeof msg.u !== 'string' || !B64_RE.test(msg.u)) return
    if (b4a.byteLength(msg.u, 'base64') > MAX_UPDATE_BYTES) return
    this.emit('update', { noteId: msg.n, update: msg.u })
  }

  // Broadcast an awareness update (base64) for a note to every connected peer.
  publish(noteId, updateB64) {
    if (this.destroyed || this.channels.size === 0) return 0
    const wire = seal(this.key, b4a.from(JSON.stringify({ n: noteId, u: updateB64 })))
    let sent = 0
    for (const entry of this.channels) {
      if (!entry.channel || entry.channel.closed) continue
      try {
        entry.send.send(wire)
        sent++
      } catch (err) {
        this.log('warn', 'presence-send-error', { message: err.message })
      }
    }
    return sent
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    for (const entry of [...this.channels]) {
      try {
        entry.channel.close()
      } catch {
        // A failed close can leave a presence channel attached.
      }
    }
    this.channels.clear()
    this.removeAllListeners()
  }
}

module.exports = Presence
module.exports.MAX_UPDATE_BYTES = MAX_UPDATE_BYTES
module.exports.MAX_WIRE_BYTES = MAX_WIRE_BYTES
module.exports.deriveKey = deriveKey
module.exports.seal = seal
