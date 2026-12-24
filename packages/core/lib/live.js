const Protomux = require('protomux')
const c = require('compact-encoding')
const sodium = require('sodium-native')
const crypto = require('hypercore-crypto')
const b4a = require('b4a')
const EventEmitter = require('bare-events')
const Y = require('yjs')
const { PeerNotesError } = require('./errors')
const {
  LIVE_PROTOCOL,
  LIVE_MAX_FRAMES_PER_SEC,
  LIVE_MAX_CHANNEL_FRAMES_PER_SEC,
  LIVE_MAX_FRAME_BYTES,
  LIVE_SEEN_MAX
} = require('./constants')

const NOTE_ID_RE = /^[0-9a-f]{32}$/
const MAX_OPEN_NOTES = 64
const BOX_OVERHEAD = sodium.crypto_secretbox_NONCEBYTES + sodium.crypto_secretbox_MACBYTES
const DOMAIN = b4a.from(LIVE_PROTOCOL)
const PREVIEW_DOMAIN = b4a.from('peernotes/ink-preview/1')
const PREVIEW_RATE = 32
const PREVIEW_BYTES = 1024

function deriveKey(encryptionKey) {
  const key = b4a.alloc(32)
  sodium.crypto_generichash(key, b4a.from('peernotes-live-v1'), encryptionKey)
  return key
}

function seal(key, plain) {
  const nonce = crypto.randomBytes(sodium.crypto_secretbox_NONCEBYTES)
  const box = b4a.alloc(plain.byteLength + sodium.crypto_secretbox_MACBYTES)
  sodium.crypto_secretbox_easy(box, plain, nonce, key)
  return b4a.concat([nonce, box])
}

function open(key, wire) {
  if (wire.byteLength <= BOX_OVERHEAD) return null
  const nonce = wire.subarray(0, sodium.crypto_secretbox_NONCEBYTES)
  const box = wire.subarray(sodium.crypto_secretbox_NONCEBYTES)
  const plain = b4a.alloc(box.byteLength - sodium.crypto_secretbox_MACBYTES)
  return sodium.crypto_secretbox_open_easy(plain, box, nonce, key) ? plain : null
}

function signatureInput(discoveryKey, msg, preview = false) {
  return b4a.concat([
    preview ? PREVIEW_DOMAIN : DOMAIN,
    discoveryKey,
    b4a.from(msg.note, 'hex'),
    msg.writer,
    c.encode(c.uint64, msg.seq),
    crypto.hash(msg.update)
  ])
}

const frame = {
  preencode(state, msg) {
    c.uint.preencode(state, msg.type)
    if (msg.type === 0) {
      c.uint.preencode(state, msg.notes.length)
      for (const note of msg.notes) c.string.preencode(state, note)
      return
    }
    c.string.preencode(state, msg.note)
    c.fixed32.preencode(state, msg.writer)
    c.fixed32.preencode(state, msg.publicKey)
    c.uint.preencode(state, msg.seq)
    c.buffer.preencode(state, msg.update)
    c.fixed64.preencode(state, msg.sig)
  },
  encode(state, msg) {
    c.uint.encode(state, msg.type)
    if (msg.type === 0) {
      c.uint.encode(state, msg.notes.length)
      for (const note of msg.notes) c.string.encode(state, note)
      return
    }
    c.string.encode(state, msg.note)
    c.fixed32.encode(state, msg.writer)
    c.fixed32.encode(state, msg.publicKey)
    c.uint.encode(state, msg.seq)
    c.buffer.encode(state, msg.update)
    c.fixed64.encode(state, msg.sig)
  },
  decode(state) {
    const type = c.uint.decode(state)
    if (type === 0) {
      const count = c.uint.decode(state)
      if (count > MAX_OPEN_NOTES) throw new Error('Invalid subscription count')
      const notes = []
      for (let i = 0; i < count; i++) notes.push(c.string.decode(state))
      return { type, notes }
    }
    if (type !== 1) throw new Error('Unknown live frame')
    return {
      type,
      note: c.string.decode(state),
      writer: c.fixed32.decode(state),
      publicKey: c.fixed32.decode(state),
      seq: c.uint.decode(state),
      update: c.buffer.decode(state),
      sig: c.fixed64.decode(state)
    }
  }
}

// A broken buffer envelope must not let Protomux's decoder destroy the stream.
const wireEncoding = {
  preencode: c.buffer.preencode,
  encode: c.buffer.encode,
  decode(state) {
    try {
      return c.buffer.decode(state)
    } catch {
      state.start = state.end
      return null
    }
  }
}

function isKey(key, size) {
  return b4a.isBuffer(key) && key.byteLength === size
}

function isNoteId(note) {
  return typeof note === 'string' && NOTE_ID_RE.test(note)
}

class Live extends EventEmitter {
  constructor(options = {}) {
    super()
    if (!options || typeof options !== 'object')
      throw new PeerNotesError('INVALID_INPUT', 'Live needs an options object')
    const { discoveryKey, encryptionKey, signer, authorize, log } = options
    if (!isKey(discoveryKey, 32) || !isKey(encryptionKey, 32)) {
      throw new PeerNotesError('INVALID_INPUT', 'Live needs 32-byte discovery and encryption keys')
    }
    if (!signer || !isKey(signer.writerKey, 32) || !isKey(signer.publicKey, 32) || !isKey(signer.secretKey, 64)) {
      throw new PeerNotesError('INVALID_INPUT', 'Live needs a writer key and signing key pair')
    }
    if (typeof authorize !== 'function' || (log !== undefined && typeof log !== 'function')) {
      throw new PeerNotesError('INVALID_INPUT', 'Live needs an authorization callback and optional logger')
    }
    this.discoveryKey = b4a.from(discoveryKey)
    this.key = deriveKey(encryptionKey)
    this.signer = {
      writerKey: b4a.from(signer.writerKey),
      publicKey: b4a.from(signer.publicKey),
      secretKey: b4a.from(signer.secretKey)
    }
    this.authorize = authorize
    this.log = log || (() => {})
    this.now = Date.now
    this.channels = new Set()
    this.entries = new Set()
    this.muxes = new Map()
    this.seen = new Map()
    this.openNotes = []
    this.previewNotes = []
    this.seq = 0
    this.destroyed = false
  }

  attach(conn) {
    if (this.destroyed) return
    if (
      !conn ||
      typeof conn.once !== 'function' ||
      typeof conn.removeListener !== 'function' ||
      typeof conn.write !== 'function'
    ) {
      throw new PeerNotesError('INVALID_INPUT', 'Live needs a duplex connection')
    }
    // Generic duplexes need not expose the userData slot Protomux.from reuses.
    for (const mux of this.muxes.keys()) {
      if (mux.stream === conn) return
    }
    const mux = Protomux.from(conn)
    if (this.muxes.has(mux)) return
    const onclose = () => {
      mux.unpair({ protocol: LIVE_PROTOCOL, id: this.discoveryKey })
      this.muxes.delete(mux)
    }
    this.muxes.set(mux, onclose)
    conn.once('close', onclose)
    mux.pair({ protocol: LIVE_PROTOCOL, id: this.discoveryKey }, () => {
      try {
        this._openChannel(mux)
      } catch {
        this._drop('channel-open')
      }
    })
    this._openChannel(mux)
  }

  _openChannel(mux) {
    if (this.destroyed) return
    for (const entry of this.entries) {
      if (entry.mux === mux) return
    }
    const entry = {
      mux,
      channel: null,
      send: null,
      notes: new Set(),
      previews: new Set(),
      previewRate: { tokens: PREVIEW_RATE, last: this.now() },
      previewSeq: -1,
      tokens: LIVE_MAX_CHANNEL_FRAMES_PER_SEC,
      last: this.now(),
      writers: new Map(),
      lastRateWarn: -Infinity
    }
    const channel = mux.createChannel({
      protocol: LIVE_PROTOCOL,
      id: this.discoveryKey,
      onopen: () => {
        if (this.destroyed) return channel.close()
        this.channels.add(entry)
        this._send(entry, seal(this.key, c.encode(frame, { type: 0, notes: this.openNotes })))
        if (this.previewNotes.length) this._sendPreviewNotes(entry)
      },
      onclose: () => {
        this.channels.delete(entry)
        this.entries.delete(entry)
        entry.notes.clear()
        entry.writers.clear()
      }
    })
    if (channel === null) return
    entry.channel = channel
    entry.send = channel.addMessage({
      encoding: wireEncoding,
      onmessage: (wire) => this._onWire(entry, wire)
    })
    // Older Protomux peers ignore this additional message slot. Only an
    // explicit subscription on this slot enables transient pen traffic.
    entry.preview = channel.addMessage({
      encoding: wireEncoding,
      onmessage: (wire) => this._onWire(entry, wire, true)
    })
    this.entries.add(entry)
    channel.open()
  }

  _drop(reason) {
    try {
      this.log('warn', 'live-frame-dropped', { reason })
    } catch {
      // A host logger must not turn a dropped frame into a stream failure.
    }
  }

  _allow(entry, bucket = entry, limit = LIVE_MAX_CHANNEL_FRAMES_PER_SEC) {
    const now = this.now()
    bucket.tokens = Math.min(limit, bucket.tokens + (Math.max(0, now - bucket.last) * limit) / 1000)
    bucket.last = now
    if (bucket.tokens >= 1) {
      bucket.tokens--
      return true
    }
    if (now - entry.lastRateWarn >= 1000) {
      entry.lastRateWarn = now
      this._drop('rate-limit')
    }
    return false
  }

  _hasSeen(id) {
    if (!this.seen.has(id)) return false
    // Refresh insertion order so frequently repeated frames stay in the LRU.
    this.seen.delete(id)
    this.seen.set(id, true)
    return true
  }

  _remember(id) {
    this.seen.set(id, true)
    if (this.seen.size > LIVE_SEEN_MAX) this.seen.delete(this.seen.keys().next().value)
  }

  async _onWire(entry, wire, preview = false) {
    if (this.destroyed || entry.channel.closed) return
    try {
      if (preview ? !this._allow(entry, entry.previewRate, PREVIEW_RATE) : !this._allow(entry)) return
      if (!b4a.isBuffer(wire)) return this._drop('malformed-frame')
      if (wire.byteLength > (preview ? 3072 : LIVE_MAX_FRAME_BYTES)) return this._drop('frame-size')
      const plain = open(this.key, wire)
      if (plain === null) return this._drop('unseal')
      let msg
      try {
        const state = c.state(0, plain.byteLength, plain)
        msg = frame.decode(state)
        if (state.start !== state.end) return this._drop('trailing-data')
      } catch {
        return this._drop('decode')
      }
      if (msg.type === 0) {
        if (!msg.notes.every(isNoteId)) return this._drop('note-id')
        if (preview) entry.previews = new Set(msg.notes)
        else entry.notes = new Set(msg.notes)
        return
      }
      if (preview && (msg.update.length > PREVIEW_BYTES || !this.previewNotes.includes(msg.note))) return
      const id = b4a.toString(crypto.hash(msg.sig), 'hex')
      if (this._hasSeen(id) || b4a.equals(msg.writer, this.signer.writerKey)) return
      const writer = b4a.toString(msg.writer, 'hex')
      if (!preview) {
        let bucket = entry.writers.get(writer)
        if (!bucket) {
          bucket = { tokens: LIVE_MAX_FRAMES_PER_SEC, last: this.now() }
          entry.writers.set(writer, bucket)
        }
        if (!this._allow(entry, bucket, LIVE_MAX_FRAMES_PER_SEC)) return
      }
      if (!isNoteId(msg.note)) return this._drop('note-id')
      if (!crypto.verify(signatureInput(this.discoveryKey, msg, preview), msg.sig, msg.publicKey))
        return this._drop('signature')
      let authorized
      try {
        authorized = await this.authorize(writer, msg.publicKey)
      } catch {
        return this._drop('authorization-error')
      }
      if (authorized !== true) return this._drop('unauthorized')
      if (this.destroyed || entry.channel.closed) return
      if (preview) {
        // Direct only. Drop late frames after asynchronous authorization.
        // Previews never enter the edit cache, Yjs decoder or relay path.
        if (msg.seq <= entry.previewSeq || !this.previewNotes.includes(msg.note)) return
        entry.previewSeq = msg.seq
        this.emit('preview', { noteId: msg.note, writer, line: b4a.toString(msg.update) })
        return
      }
      // Other channels may have accepted this frame while authorization awaited.
      if (this._hasSeen(id)) return
      try {
        Y.decodeUpdate(msg.update)
      } catch {
        return this._drop('invalid-update')
      }
      this._remember(id)
      this.emit('edit', { noteId: msg.note, update: msg.update, writer })
      for (const target of this.channels) {
        if (target !== entry && target.notes.has(msg.note)) this._send(target, wire)
      }
    } catch {
      this._drop('malformed-frame')
    }
  }

  _send(entry, wire, slot = entry.send) {
    if (entry.channel.closed) return false
    try {
      // Protomux returns the stream's backpressure flag, not a delivery count.
      slot.send(wire)
      return true
    } catch {
      this._drop('send')
      return false
    }
  }

  setOpenNotes(noteIds) {
    if (this.destroyed) return
    if (!Array.isArray(noteIds) || noteIds.length > MAX_OPEN_NOTES || !Array.from(noteIds).every(isNoteId)) {
      throw new PeerNotesError('INVALID_INPUT', 'Live subscriptions need at most 64 valid note ids')
    }
    this.openNotes = [...new Set(noteIds)]
    const wire = seal(this.key, c.encode(frame, { type: 0, notes: this.openNotes }))
    for (const entry of this.channels) this._send(entry, wire)
    if (this.previewNotes.some((id) => !this.openNotes.includes(id))) this.setPreviewNotes(this.previewNotes)
  }

  _sendPreviewNotes(entry) {
    this._send(entry, seal(this.key, c.encode(frame, { type: 0, notes: this.previewNotes })), entry.preview)
  }

  setPreviewNotes(ids) {
    this.previewNotes = this.openNotes.filter((id) => ids.includes(id))
    for (const entry of this.channels) this._sendPreviewNotes(entry)
  }

  canPreview(noteId) {
    for (const e of this.channels) {
      if (e.notes.has(noteId) && e.previews.has(noteId) && e.channel.drained) return true
    }
    return false
  }

  publish(noteId, updateBuffer) {
    return this._publish(noteId, updateBuffer, false)
  }

  publishPreview(noteId, line) {
    if (typeof line !== 'string' || b4a.byteLength(line) > PREVIEW_BYTES) return 0
    return this._publish(noteId, b4a.from(line), true)
  }

  _publish(noteId, updateBuffer, preview) {
    if (this.destroyed) return 0
    if (!isNoteId(noteId) || !b4a.isBuffer(updateBuffer)) {
      throw new PeerNotesError('INVALID_INPUT', 'Live edits need a valid note id and update buffer')
    }
    if (updateBuffer.byteLength > LIVE_MAX_FRAME_BYTES) {
      throw new PeerNotesError('INVALID_INPUT', 'Live edit exceeds the frame size limit')
    }
    const msg = {
      type: 1,
      note: noteId,
      writer: this.signer.writerKey,
      publicKey: this.signer.publicKey,
      seq: this.seq,
      update: updateBuffer,
      sig: b4a.alloc(64)
    }
    const state = c.state()
    frame.preencode(state, msg)
    if (state.end + BOX_OVERHEAD > LIVE_MAX_FRAME_BYTES) {
      throw new PeerNotesError('INVALID_INPUT', 'Live edit exceeds the frame size limit')
    }
    // The durable path still runs when nobody has this note open. Avoid signing,
    // sealing and remembering a live frame that would have no recipients.
    if (preview ? !this.canPreview(noteId) : !this._hasSubscriber(noteId)) return 0
    if (!Number.isSafeInteger(this.seq + 1)) throw new PeerNotesError('INVALID_INPUT', 'Live edit sequence exhausted')
    msg.sig = crypto.sign(signatureInput(this.discoveryKey, msg, preview), this.signer.secretKey)
    this.seq++
    const wire = seal(this.key, c.encode(frame, msg))
    if (!preview) this._remember(b4a.toString(crypto.hash(msg.sig), 'hex'))
    let sent = 0
    for (const entry of this.channels) {
      if (!entry.notes.has(noteId)) continue
      if (preview && (!entry.previews.has(noteId) || !entry.channel.drained)) continue
      if (this._send(entry, wire, preview ? entry.preview : entry.send)) sent++
    }
    return sent
  }

  _hasSubscriber(noteId) {
    for (const entry of this.channels) {
      if (entry.notes.has(noteId)) return true
    }
    return false
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    for (const [mux, onclose] of this.muxes) {
      mux.unpair({ protocol: LIVE_PROTOCOL, id: this.discoveryKey })
      mux.stream.removeListener('close', onclose)
    }
    this.muxes.clear()
    for (const entry of [...this.entries]) {
      try {
        entry.channel.close()
      } catch {
        // Finish local cleanup even if the underlying stream already failed.
      }
    }
    this.entries.clear()
    this.channels.clear()
    this.seen.clear()
    this.openNotes = []
    b4a.fill(this.key, 0)
    b4a.fill(this.signer.secretKey, 0)
    this.removeAllListeners()
  }
}

module.exports = Live
