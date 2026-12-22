const Autobase = require('autobase')
const Hyperbee = require('hyperbee')
const Hyperblobs = require('hyperblobs')
const EventEmitter = require('bare-events')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const Clock = require('./clock')
const K = require('./keys')
const { validateEvent } = require('./schema')
const { isUnderDeleted } = require('./reader')
const { createApply } = require('./apply')
const { checkMemberOp, MEMBER_TYPES, ERROR_CODES } = require('./member-rules')
const { PeerNotesError } = require('./errors')
const { newId } = require('./ids')

const NOTE_WRITE_ERRORS = {
  'not-allowed': 'NOT_WRITABLE',
  'unknown-folder': 'NOT_FOUND',
  'unknown-parent': 'NOT_FOUND',
  'unknown-note': 'NOT_FOUND'
}

async function getValue(view, key) {
  const node = await view.get(key)
  return node === null ? null : node.value
}

// A space is one Autobase (its own Corestore namespace) with a Hyperbee view.
// Note bodies are Yjs updates in the event log; attachments use an encrypted
// Hyperblobs core.
class Space extends EventEmitter {
  constructor({ store, blobsStore, key, encryptionKey, localId, log, now, writerKey, wakeup }) {
    super()
    this.now = now || Date.now
    this.store = store
    this.blobsStore = blobsStore || null
    this.keyHex = key || null
    this._encryptionKeyHex = encryptionKey || null
    this.localId = localId
    this.writerKey = writerKey || null
    this.wakeup = wakeup || null // shared ProtomuxWakeup; the core attaches it to every connection
    this.log = log
    this.base = null
    this.blobs = null
    this.clock = null
    this.status = null
    this.presence = null
    this.discovery = null
    this.member = null // blind-pairing member (admin invite answering)
    this.interrupted = false
    this.error = null
    this._queue = Promise.resolve()
    this.closing = false
    this._bg = new Set() // tracked background tasks (see track())
    this._remoteBlobs = new Map() // blobsKey hex -> Hyperblobs (or its opening promise)
  }

  // Register a background task; close() waits for it before tearing down.
  track(promise) {
    this._bg.add(promise)
    const done = () => {
      this._bg.delete(promise)
    }
    promise.then(done, done)
    return promise
  }

  async open() {
    try {
      await this._open()
    } catch (err) {
      // Never leave a half-opened Autobase behind: its background tasks would
      // keep opening cores and reject (unhandled) once the store is closed.
      try {
        await this.close()
      } catch {
        // The partial open may leak resources if close also fails.
      }
      throw err
    }
  }

  async _open() {
    const key = this.keyHex ? b4a.from(this.keyHex, 'hex') : null
    const encryptionKey = this._encryptionKeyHex ? b4a.from(this._encryptionKeyHex, 'hex') : undefined

    this.base = new Autobase(this.store, key, {
      encrypt: true,
      encryptionKey,
      valueEncoding: 'json',
      ackInterval: 1000,
      // Build the view from the full log on every device. A fast-forward copies only the
      // last view blocks and fetches the rest on demand, so a device whose peers go away
      // could not read notes it had never opened. Every device must hold a whole copy.
      fastForward: false,
      ...(this.wakeup ? { wakeup: this.wakeup } : {}),
      open: (store) =>
        new Hyperbee(store.get('view'), { keyEncoding: 'utf-8', valueEncoding: 'json', extension: false }),
      apply: createApply({
        onMembershipChange: () => this.emit('membership-change'),
        onRemoteNoteUpdate: (ev, writer) => {
          if (writer === this.myWriter) return
          this.emit('remote-note-update', { noteId: ev.noteId, update: ev.update, z: !!ev.z })
        }
      })
    })

    this.base.on('update', () => this.emit('update'))
    this.base.on('interrupt', (reason) => {
      this.interrupted = true
      this.emit('interrupt', reason)
    })
    this.base.on('error', (err) => {
      this.error = err
      this.emit('fatal', err)
    })

    await this.base.ready()
    // Bootstrap user data is shared across namespaces. A retry must use the writer
    // advertised by this pairing, not the local writer remembered by a failed join.
    if (this.writerKey) await this.base.setLocal(b4a.from(this.writerKey, 'hex'))
    const self = await this._myDevice()
    this.clock = new Clock(self ? self.lastTs || 0 : 0, this.now)

    // Hyperblobs core for attachments. Own namespace, so it never
    // collides with the Autobase's cores.
    if (this.blobsStore) {
      this.blobKey = crypto.hash([b4a.from('peernotes/blob-encryption/v1'), this.base.encryptionKey])
      this.blobs = new Hyperblobs(this.blobsStore.get({ name: 'blobs-e1', encryption: { key: this.blobKey } }))
      await this.blobs.ready()
    }
  }

  get id() {
    if (!this.base) return ''
    return b4a.toString(this.base.key, 'hex')
  }

  get discoveryKey() {
    if (!this.base) return null
    return this.base.discoveryKey
  }

  get encryptionKeyHex() {
    if (!this.base) return ''
    const ek = this.base.encryptionKey
    if (!ek) return ''
    return b4a.toString(ek, 'hex')
  }

  get myWriter() {
    if (!this.base) return ''
    return b4a.toString(this.base.local.key, 'hex')
  }

  get writable() {
    return this.base ? this.base.writable : false
  }

  get view() {
    return this.base ? this.base.view : null
  }

  get blobsKey() {
    if (!this.blobs) return ''
    return b4a.toString(this.blobs.key, 'hex')
  }

  // The Hyperblobs core that holds the bytes for a given writer's attachment
  // records, opened with this space's blob encryption key.
  async blobsFor(keyHex) {
    if (!keyHex || keyHex === this.blobsKey) return this.blobs
    if (!this.blobsStore) return null
    const cacheKey = keyHex
    const existing = this._remoteBlobs.get(cacheKey)
    if (existing) return existing
    // Cache the promise so concurrent opens share one Hyperblobs instance.
    const opening = (async () => {
      const blobs = new Hyperblobs(
        this.blobsStore.get({
          key: b4a.from(keyHex, 'hex'),
          encryption: { key: this.blobKey }
        })
      )
      await blobs.ready()
      this._remoteBlobs.set(cacheKey, blobs)
      return blobs
    })()
    this._remoteBlobs.set(cacheKey, opening)
    try {
      return await opening
    } catch (err) {
      this._remoteBlobs.delete(cacheKey)
      throw err
    }
  }

  // Download the bytes for a single attachment record from the blob core it
  // names (this device's or another's), waiting up to `timeout` ms for blocks
  // to arrive over replication. Returns the bytes, or null when unavailable or
  // when they do not hash to the record's content hash.
  async attachmentBytes(att, { timeout } = {}) {
    try {
      const { e, ...loc } = JSON.parse(b4a.toString(b4a.from(att.blob, 'base64')))
      if (e !== 1) return null
      const blobs = await this.blobsFor(att.blobsKey)
      if (!blobs) return null
      const bytes = await blobs.get(loc, timeout !== undefined ? { timeout } : undefined)
      if (!bytes) return null
      // The record's hash is the content address: bytes that do not match are treated as missing.
      if (b4a.toString(crypto.hash(bytes), 'hex') !== att.hash) {
        this.log('warn', 'attachment-hash-mismatch', { hash: String(att.hash).slice(0, 8) })
        return null
      }
      return bytes
    } catch {
      return null
    }
  }

  async _myDevice() {
    if (!this.base || !this.base.view) return null
    return getValue(this.view, K.device(this.myWriter))
  }

  async myPerson() {
    const device = await this._myDevice()
    return device ? device.person : null
  }

  async myRole() {
    const device = await this._myDevice()
    if (!device) return null
    const person = await getValue(this.view, K.person(device.person))
    return person ? person.role : null
  }

  // `followUps` ([{ type, payload, optional }]) are saved in the same append, after the event.
  // An invalid follow-up fails the write, or is left out when it is optional.
  async write(type, payload, minTs = 0, { requireApplied = false, beforeAppend, followUps = [] } = {}) {
    const self = this
    const prev = this._queue
    let outerResolve
    let outerReject
    const caller = new Promise((resolve, reject) => {
      outerResolve = resolve
      outerReject = reject
    })

    const next = prev
      .catch(() => {})
      .then(async () => {
        try {
          if (self.interrupted) throw new PeerNotesError('UPDATE_REQUIRED', 'Update required')
          if (!self.base.writable) throw new PeerNotesError('NOT_WRITABLE', 'Not writable')
          const me = await self._myDevice()
          if (me && me.status === 'removed') throw new PeerNotesError('REMOVED', 'Removed from space')

          if (type === 'member.update' && payload.role !== undefined && payload.displayName === undefined) {
            const person = await getValue(self.view, K.person(payload.person))
            payload = { ...payload, displayName: person?.displayName || '' }
          }
          const events = []
          for (const event of [{ type, payload }, ...followUps]) {
            const next = {
              v: 2,
              type: event.type,
              id: newId(),
              sp: self.id,
              ts: self.clock.next(minTs),
              writer: self.myWriter,
              ...event.payload
            }
            const check = validateEvent(next, self.myWriter)
            if (check.ok) events.push(next)
            else if (event.optional) self.log('warn', 'follow-up-skipped', { type: event.type, reason: check.reason })
            else throw new PeerNotesError('INVALID_INPUT', check.reason || 'invalid event')
          }
          const [ev] = events
          const memberOp = MEMBER_TYPES.has(type)
          if (memberOp) {
            const reason = me && me.status === 'active' ? await checkMemberOp(self.view, me.person, ev) : 'not-a-member'
            if (reason) throw new PeerNotesError(ERROR_CODES[reason] || 'INVALID_INPUT', reason)
          }
          const checkFolder = requireApplied && type === 'note.create'
          if (checkFolder && (await isUnderDeleted(self.view, ev.folderId))) {
            throw new PeerNotesError('NOT_FOUND', 'Folder not found')
          }
          if (beforeAppend && !(await beforeAppend())) return outerResolve(null)
          await self.base.append(events)
          const errorCodes = memberOp ? ERROR_CODES : requireApplied ? NOTE_WRITE_ERRORS : null
          if (errorCodes) {
            const invalid = await getValue(self.view, K.invalid(ev.id))
            if (invalid) throw new PeerNotesError(errorCodes[invalid.reason] || 'INVALID_INPUT', invalid.reason)
          }
          // A remote deletion can become visible during append.
          if (checkFolder && (await isUnderDeleted(self.view, ev.folderId))) {
            throw new PeerNotesError('NOT_FOUND', 'Folder not found')
          }
          outerResolve(ev)
        } catch (err) {
          outerReject(err)
        }
        return caller
      })

    this._queue = next.catch(() => {})
    return caller
  }

  // Discovery keys of this space's open cores. Corestore has no per-namespace
  // delete, so removing the space's data means purging exactly these cores;
  // call while the space is open.
  coreDiscoveryKeys() {
    const keys = new Map()
    for (const store of [this.store, this.blobsStore]) {
      if (!store) continue
      for (const session of store.sessions) {
        if (session.discoveryKey) keys.set(b4a.toString(session.discoveryKey, 'hex'), session.discoveryKey)
      }
    }
    return [...keys.values()]
  }

  close() {
    if (!this._closePromise) {
      this._closePromise = this._close().catch((err) => {
        this._closePromise = null
        throw err
      })
    }
    return this._closePromise
  }

  async _close() {
    if (this._beforeClose) await this._beforeClose()
    this.closing = true
    if (this._bg.size > 0) await Promise.allSettled([...this._bg])
    if (this._updateTimer) {
      clearTimeout(this._updateTimer)
      this._updateTimer = null
    }
    if (this.blobs) {
      try {
        await this.blobs.close()
      } catch (err) {
        this.log('warn', 'blobs-close-error', { message: err.message })
      }
      this.blobs = null
    }
    // Close every other writer's blob core opened through blobsFor().
    const remote = [...this._remoteBlobs.values()]
    this._remoteBlobs.clear()
    for (const entry of remote) {
      try {
        const blobs = entry instanceof Promise ? await entry : entry
        await blobs.close()
      } catch (err) {
        this.log('warn', 'remote-blobs-close-error', { message: err.message })
      }
    }
    if (this.base) {
      await this.base.close()
      this.base = null
    }
  }
}

module.exports = Space
