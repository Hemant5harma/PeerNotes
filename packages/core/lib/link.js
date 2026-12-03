const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const { CODE_TOPIC_PREFIX, CODE_BUCKET_DIGITS, MAX_LABEL } = require('./constants')
const { cleanLabel } = require('./schema')

function newCode() {
  while (true) {
    const buf = crypto.randomBytes(4)
    const n = ((buf[0] << 24) >>> 0) + (buf[1] << 16) + (buf[2] << 8) + buf[3]
    if (n < 4000000000) return String(n % 100000000).padStart(8, '0')
  }
}

function normalizeCode(s) {
  const d = String(s || '').replace(/[\s-]/g, '')
  return /^\d{8}$/.test(d) ? d : null
}

// The topic reveals only the first digits of the code (the "bucket"); the rest of
// the code authenticates the peers through the key exchange in pake.js.
function codeBucket(code) {
  return String(code).slice(0, CODE_BUCKET_DIGITS)
}

function codeTopic(code) {
  return crypto.hash(b4a.from(CODE_TOPIC_PREFIX + codeBucket(code)))
}

function formatCode(code) {
  return code.slice(0, 4) + ' ' + code.slice(4)
}

function cleanHelloLabels({ displayName, deviceLabel }) {
  return {
    displayName: cleanLabel(displayName || '').slice(0, MAX_LABEL),
    deviceLabel: cleanLabel(deviceLabel || '').slice(0, MAX_LABEL)
  }
}

module.exports = {
  newCode,
  normalizeCode,
  codeBucket,
  codeTopic,
  formatCode,
  cleanHelloLabels
}
