const Y = require('yjs')
const b4a = require('b4a')
const decoding = require('lib0/decoding')
const { PeerNotesError } = require('./errors')
const { DOC_CACHE_MAX_ENTRIES, DOC_CACHE_MAX_BYTES } = require('./constants')

class DocCache {
  constructor({ maxEntries = DOC_CACHE_MAX_ENTRIES, maxBytes = DOC_CACHE_MAX_BYTES, load } = {}) {
    if (typeof load !== 'function') throw invalidInput('A document loader is required')
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 0 || !Number.isSafeInteger(maxBytes) || maxBytes < 0) {
      throw invalidInput('Cache limits must be non-negative integers')
    }
    this.maxEntries = maxEntries
    this.maxBytes = maxBytes
    this.load = load
    this._entries = new Map()
    this._pins = new Map()
    this._bytes = 0
  }

  async get(spaceId, noteId) {
    return this._withEntry(spaceId, noteId, (entry) => entry.doc)
  }

  // Encoded state bytes plus bytes applied since load; 0 when not cached.
  size(spaceId, noteId) {
    const entry = this._entries.get(entryKey(spaceId, noteId))
    return entry ? entry.bytes : 0
  }

  has(spaceId, noteId) {
    return this._entries.has(entryKey(spaceId, noteId))
  }

  apply(spaceId, noteId, updateBuffer, origin) {
    return this._apply(spaceId, noteId, updateBuffer, origin, false)
  }

  // Yjs can buffer a dependent insert or deletion without emitting an update.
  // Keep the original editor bytes for the journal in that case. The remote
  // path still returns only an actual integrated delta to the UI.
  applyForSave(spaceId, noteId, updateBuffer) {
    return this._apply(spaceId, noteId, updateBuffer, 'local', true)
  }

  async _apply(spaceId, noteId, updateBuffer, origin, forSave) {
    try {
      requireBytes(updateBuffer)
      Y.decodeUpdate(updateBuffer)
    } catch {
      throw invalidInput('Invalid Yjs update')
    }
    return this._withEntry(spaceId, noteId, (entry) => {
      const updates = []
      function onUpdate(update) {
        updates.push(update)
      }
      entry.doc.on('update', onUpdate)
      try {
        entry.doc.transact(() => Y.applyUpdate(entry.doc, updateBuffer, origin), origin)
      } catch {
        throw invalidInput('Invalid Yjs update')
      } finally {
        entry.doc.off('update', onUpdate)
      }
      // Count received bytes conservatively, including updates awaiting dependencies.
      entry.bytes += updateBuffer.byteLength
      this._bytes += updateBuffer.byteLength
      if (forSave) return updates.length > 0 || !!entry.doc.store.pendingStructs || !!entry.doc.store.pendingDs
      return updates.length ? b4a.from(updates.length === 1 ? updates[0] : Y.mergeUpdates(updates)) : null
    })
  }

  async text(spaceId, noteId) {
    return this._withEntry(spaceId, noteId, (entry) => entry.doc.getText('md').toString())
  }

  async diff(spaceId, noteId, stateVectorBuffer) {
    try {
      requireBytes(stateVectorBuffer)
      const decoder = decoding.createDecoder(stateVectorBuffer)
      const count = decoding.readVarUint(decoder)
      for (let i = 0; i < count; i++) {
        decoding.readVarUint(decoder)
        decoding.readVarUint(decoder)
      }
      if (decoding.hasContent(decoder)) throw invalidInput('Invalid state vector')
    } catch {
      throw invalidInput('Invalid state vector')
    }
    return this._withEntry(spaceId, noteId, (entry) => b4a.from(Y.encodeStateAsUpdate(entry.doc, stateVectorBuffer)))
  }

  async stateVector(spaceId, noteId) {
    return this._withEntry(spaceId, noteId, (entry) => b4a.from(Y.encodeStateVector(entry.doc)))
  }

  pin(spaceId, noteId) {
    const key = entryKey(spaceId, noteId)
    const pin = this._pins.get(key) || { spaceId, count: 0 }
    pin.count++
    this._pins.set(key, pin)
  }

  unpin(spaceId, noteId) {
    const key = entryKey(spaceId, noteId)
    const pin = this._pins.get(key)
    if (pin && --pin.count === 0) this._pins.delete(key)
    this._evict()
  }

  drop(spaceId, noteId) {
    const key = entryKey(spaceId, noteId)
    this._pins.delete(key)
    this._remove(key)
  }

  dropSpace(spaceId) {
    for (const [key, entry] of this._entries) {
      if (entry.spaceId === spaceId) this._remove(key)
    }
    for (const [key, pin] of this._pins) {
      if (pin.spaceId === spaceId) this._pins.delete(key)
    }
  }

  clear() {
    this._pins.clear()
    for (const key of this._entries.keys()) this._remove(key)
  }

  async _withEntry(spaceId, noteId, use) {
    const key = entryKey(spaceId, noteId)
    let entry = this._entries.get(key)
    if (!entry) {
      entry = { spaceId, doc: null, bytes: 0, users: 0, promise: null }
      this._entries.set(key, entry)
      entry.promise = this._load(key, entry, spaceId, noteId)
    }
    this._entries.delete(key)
    this._entries.set(key, entry)
    entry.users++
    try {
      await entry.promise
      if (this._entries.get(key) !== entry)
        throw new PeerNotesError('NOT_READY', 'Document cache entry was invalidated')
      return use(entry)
    } finally {
      entry.users--
      this._evict()
    }
  }

  async _load(key, entry, spaceId, noteId) {
    try {
      const state = await this.load(spaceId, noteId)
      if (this._entries.get(key) !== entry)
        throw new PeerNotesError('NOT_READY', 'Document cache entry was invalidated')
      entry.doc = new Y.Doc({ gc: true })
      entry.doc.getText('md')
      if (state !== null) Y.applyUpdate(entry.doc, state)
      entry.bytes = Y.encodeStateAsUpdate(entry.doc).byteLength
      this._bytes += entry.bytes
    } catch (error) {
      if (this._entries.get(key) === entry) this._remove(key)
      throw error
    }
  }

  _remove(key) {
    const entry = this._entries.get(key)
    if (!entry) return
    this._entries.delete(key)
    this._bytes -= entry.bytes
    if (entry.doc) entry.doc.destroy()
  }

  _evict() {
    for (const [key, entry] of this._entries) {
      if (this._entries.size <= this.maxEntries && this._bytes <= this.maxBytes) break
      // In-flight operations must finish before their document can be destroyed.
      if (entry.users || !entry.doc || this._pins.has(key)) continue
      this._remove(key)
    }
  }
}

function entryKey(spaceId, noteId) {
  if (typeof spaceId !== 'string' || !spaceId || typeof noteId !== 'string' || !noteId) {
    throw invalidInput('Space and note IDs are required')
  }
  return JSON.stringify([spaceId, noteId])
}

function requireBytes(bytes) {
  if (!(bytes instanceof Uint8Array)) throw invalidInput('Expected bytes')
}

function invalidInput(message) {
  return new PeerNotesError('INVALID_INPUT', message)
}

module.exports = DocCache
