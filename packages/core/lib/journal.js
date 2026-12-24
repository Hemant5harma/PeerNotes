// Await open() before writing. It returns { seq, noteId, update } records for
// replay. append() resolves { seq } only after fsync; drop(seqs) atomically
// removes exactly those sequences, flushing earlier appends first. close()
// flushes and permanently closes this instance. Use one instance per file.
// Format: 16-byte file header (magic, sequence watermark, CRC), followed by
// frames (u32 payload length, u64 seq, u32 payload CRC, noteId[16], update).
const fs = require('#fs')
const path = require('#path')
const b4a = require('b4a')
const { mkdirp } = require('./fsx')
const { PeerNotesError } = require('./errors')
const { JOURNAL_GROUP_MS, MAX_NOTE_UPDATE_INFLATED } = require('./constants')

const HEADER_BYTES = 16
const FRAME_BYTES = 16
const MAGIC = b4a.from('PNJ1')
const CRC_TABLE = makeCrcTable()

class Journal {
  constructor({ dir, name, groupMs = JOURNAL_GROUP_MS, log = () => {} } = {}) {
    if (
      typeof dir !== 'string' ||
      !dir ||
      typeof name !== 'string' ||
      !/^[a-zA-Z0-9_-]+$/.test(name) ||
      !Number.isFinite(groupMs) ||
      groupMs < 0 ||
      typeof log !== 'function'
    ) {
      throw invalid('Invalid journal options')
    }
    this.file = path.join(dir, name + '.log')
    this.groupMs = groupMs
    this.stats = { writes: 0, fsyncs: 0 }
    this._dir = dir
    this._log = log
    this._state = 'new'
    this._fd = null
    this._seq = 0
    this._records = []
    this._pending = []
    this._timer = null
    this._serial = Promise.resolve()
    this._error = null
    this._opening = null
    this._closing = null
  }

  open() {
    if (this._state === 'closed' || this._state === 'closing') return Promise.reject(invalid('Journal is closed'))
    if (this._opening) return this._opening
    if (this._state !== 'new') return Promise.reject(invalid('Journal is closed'))
    this._state = 'opening'
    this._opening = this._open()
    return this._opening
  }

  async _open() {
    try {
      mkdirp(this._dir)
      let data = null
      try {
        data = await call(fs.readFile, this.file)
      } catch (err) {
        if (err.code !== 'ENOENT') throw err
      }
      let repair = data === null
      if (data !== null) repair = this._decode(data)
      if (repair) await this._rewrite(this._records)
      this._fd = await call(fs.open, this.file, 'a')
      this._state = 'open'
      return this._records.map(({ seq, noteId, update }) => ({ seq, noteId, update }))
    } catch (err) {
      this._state = 'closed'
      throw err
    }
  }

  _decode(data) {
    let repair = false
    if (data.length < HEADER_BYTES) {
      this._warn('truncated-header')
      return true
    }
    if (
      !b4a.equals(data.subarray(0, 4), MAGIC) ||
      crc32(data.subarray(0, 12)) !== data.readUInt32LE(12) ||
      !Number.isSafeInteger(readSeq(data, 4))
    ) {
      this._warn('invalid-header')
      repair = true
    } else {
      this._seq = readSeq(data, 4)
    }
    let offset = HEADER_BYTES
    let previous = 0
    while (offset < data.length) {
      if (data.length - offset < FRAME_BYTES) {
        this._warn('truncated-frame')
        return true
      }
      const length = data.readUInt32LE(offset)
      if (length < 16 || length > MAX_NOTE_UPDATE_INFLATED + 16) {
        this._warn('invalid-length')
        return true
      }
      const end = offset + FRAME_BYTES + length
      if (end > data.length) {
        this._warn('truncated-payload')
        return true
      }
      const seq = readSeq(data, offset + 4)
      const payload = data.subarray(offset + FRAME_BYTES, end)
      if (crc32(payload) !== data.readUInt32LE(offset + 12)) {
        this._warn('checksum-mismatch')
        repair = true
      } else if (!Number.isSafeInteger(seq) || seq <= previous) {
        this._warn('invalid-sequence')
        repair = true
      } else {
        previous = seq
        this._seq = Math.max(this._seq, seq)
        this._records.push({
          seq,
          noteId: b4a.toString(payload.subarray(0, 16), 'hex'),
          update: b4a.toString(payload.subarray(16), 'base64')
        })
      }
      offset = end
    }
    return repair
  }

  async append(noteId, update) {
    this._assertOpen()
    const payload = encodePayload(noteId, update)
    if (!Number.isSafeInteger(this._seq + 1)) throw invalid('Journal sequence exhausted')
    const seq = ++this._seq
    return new Promise((resolve, reject) => {
      this._pending.push({
        seq,
        noteId: noteId.toLowerCase(),
        update: b4a.toString(payload.subarray(16), 'base64'),
        payload,
        resolve,
        reject
      })
      if (this._timer === null) {
        this._timer = setTimeout(() => {
          this._flush().catch(ignore)
        }, this.groupMs)
      }
    })
  }

  // Start the current group once. Each append promise remains the authority
  // for success or failure, including a group that is already being written.
  flushPending() {
    if (this._pending.length) this._flush().catch(ignore)
  }

  async drop(seqs) {
    this._assertOpen()
    if (
      !(Array.isArray(seqs) || seqs instanceof Set) ||
      Array.from(seqs).some((seq) => !Number.isSafeInteger(seq) || seq < 1)
    ) {
      throw invalid('Expected journal sequences')
    }
    const removed = new Set(seqs)
    this._flush().catch(ignore)
    return this._enqueue(async () => {
      const kept = this._records.filter((record) => !removed.has(record.seq))
      if (kept.length === this._records.length) return
      await this._rewrite(kept)
      this._records = kept
    })
  }

  close() {
    if (this._closing) return this._closing
    this._closing = this._close()
    return this._closing
  }

  async _close() {
    if (this._state === 'opening') {
      await this._opening.catch(ignore)
    }
    this._state = 'closing'
    this._flush().catch(ignore)
    await this._serial
    try {
      if (this._fd !== null) await call(fs.close, this._fd)
    } finally {
      this._fd = null
      this._state = 'closed'
    }
    if (this._error) throw this._error
  }

  _assertOpen() {
    if (this._state !== 'open') throw invalid('Journal is not open')
    if (this._error) throw this._error
  }

  _enqueue(operation) {
    const result = this._serial.then(() => {
      if (this._error) throw this._error
      return operation()
    })
    this._serial = result.catch((err) => {
      this._error = err
    })
    return result
  }

  _flush() {
    if (this._timer !== null) clearTimeout(this._timer)
    this._timer = null
    const pending = this._pending.splice(0)
    if (!pending.length) return this._serial
    const result = this._enqueue(async () => {
      await writeAll(this._fd, b4a.concat(pending.map(encodeFrame)))
      this.stats.writes++
      await call(fs.fsync, this._fd)
      this.stats.fsyncs++
      for (const record of pending) {
        const { seq, noteId, update } = record
        this._records.push({ seq, noteId, update })
        record.resolve({ seq })
      }
    })
    result.catch((err) => {
      for (const record of pending) record.reject(err)
    })
    return result
  }

  async _rewrite(records) {
    // fsx's atomic helper is JSON-only; retain its fsync/rename/dir-sync order.
    const header = b4a.alloc(HEADER_BYTES)
    b4a.copy(MAGIC, header)
    writeSeq(header, this._seq, 4)
    header.writeUInt32LE(crc32(header.subarray(0, 12)), 12)
    const data = b4a.concat([header, ...records.map(encodeFrame)])
    const temp = this.file + '.tmp'
    const fd = await call(fs.open, temp, 'w', 0o600)
    try {
      await writeAll(fd, data)
      await call(fs.fsync, fd)
    } finally {
      await call(fs.close, fd)
    }
    // Windows requires closing the append handle before replacing the file.
    const reopen = this._fd !== null
    if (reopen) {
      const old = this._fd
      this._fd = null
      await call(fs.close, old)
    }
    await call(fs.rename, temp, this.file)
    await syncDir(this._dir)
    if (reopen) this._fd = await call(fs.open, this.file, 'a')
  }

  _warn(reason) {
    this._log('warn', 'journal-record-skipped', { reason })
  }
}

function encodePayload(noteId, update) {
  if (
    typeof noteId !== 'string' ||
    !/^[a-fA-F0-9]{32}$/.test(noteId) ||
    typeof update !== 'string' ||
    update.length > Math.ceil(MAX_NOTE_UPDATE_INFLATED / 3) * 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(update) ||
    update.length % 4 === 1
  ) {
    throw invalid('Invalid journal record')
  }
  const bytes = b4a.from(update, 'base64')
  if (
    bytes.length > MAX_NOTE_UPDATE_INFLATED ||
    b4a.toString(bytes, 'base64').replace(/=+$/, '') !== update.replace(/=+$/, '')
  ) {
    throw invalid('Invalid journal update')
  }
  return b4a.concat([b4a.from(noteId, 'hex'), bytes])
}

function encodeFrame(record) {
  const payload = record.payload || encodePayload(record.noteId, record.update)
  const frame = b4a.alloc(FRAME_BYTES + payload.length)
  frame.writeUInt32LE(payload.length, 0)
  writeSeq(frame, record.seq, 4)
  frame.writeUInt32LE(crc32(payload), 12)
  b4a.copy(payload, frame, FRAME_BYTES)
  return frame
}

function readSeq(data, offset) {
  return data.readUInt32LE(offset) + data.readUInt32LE(offset + 4) * 0x100000000
}

function writeSeq(data, seq, offset) {
  data.writeUInt32LE(seq % 0x100000000, offset)
  data.writeUInt32LE(Math.floor(seq / 0x100000000), offset + 4)
}

function makeCrcTable() {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let crc = i
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    table[i] = crc >>> 0
  }
  return table
}

function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function call(fn, ...args) {
  return new Promise((resolve, reject) => {
    fn(...args, (err, value) => (err ? reject(err) : resolve(value)))
  })
}

async function writeAll(fd, data) {
  let offset = 0
  while (offset < data.length) {
    const written = await call(fs.write, fd, data, offset, data.length - offset, null)
    if (!written) throw new PeerNotesError('INTERNAL', 'Journal write made no progress')
    offset += written
  }
}

async function syncDir(dir) {
  let fd = null
  try {
    fd = await call(fs.open, dir, 'r')
    await call(fs.fsync, fd)
  } catch {
    // Directory fsync is unavailable on Windows and some Bare hosts.
  } finally {
    if (fd !== null) await call(fs.close, fd).catch(ignore)
  }
}

function invalid(message) {
  return new PeerNotesError('INVALID_INPUT', message)
}

function ignore() {}

module.exports = Journal
