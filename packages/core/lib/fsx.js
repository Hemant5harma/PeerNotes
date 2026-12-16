const b4a = require('b4a')
const fs = require('#fs')
const path = require('#path')

function mkdirp(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function writeJsonAtomic(file, obj, { secret = false } = {}) {
  const dir = path.dirname(file)
  mkdirp(dir)
  const tmp = file + '.tmp'
  const data = b4a.from(JSON.stringify(obj, null, 2))
  // temp file -> fsync -> rename -> fsync dir: a crash leaves the old or the new
  // file, never an empty or partial one.
  const fd = fs.openSync(tmp, 'w', secret ? 0o600 : 0o666)
  try {
    fs.writeSync(fd, data, 0, data.byteLength)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
  fsyncDir(dir)
}

// Best effort: directories cannot be opened/fsynced on every platform (Windows).
function fsyncDir(dir) {
  let fd
  try {
    fd = fs.openSync(dir, 'r')
    fs.fsyncSync(fd)
  } catch {
    // unsupported here
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // A failed close can leak the directory descriptor.
      }
    }
  }
}

function readJson(file, fallback) {
  try {
    const data = b4a.toString(fs.readFileSync(file))
    return JSON.parse(data)
  } catch (err) {
    if (err.code === 'ENOENT') return fallback
    if (err.name === 'SyntaxError') {
      try {
        fs.renameSync(file, file + '.corrupt-' + Date.now())
      } catch {
        // The corrupt file can remain in place if quarantine fails.
      }
      throw new Error('corrupt', { cause: err })
    }
    throw err
  }
}

module.exports = { mkdirp, writeJsonAtomic, readJson }
