const b4a = require('b4a')
const crypto = require('hypercore-crypto')

function newId() {
  return b4a.toString(crypto.randomBytes(16), 'hex')
}

function isHex(s, len) {
  return typeof s === 'string' && s.length === len && /^[0-9a-f]+$/.test(s)
}

function hex(buf) {
  return b4a.toString(buf, 'hex')
}

module.exports = { newId, isHex, hex }
