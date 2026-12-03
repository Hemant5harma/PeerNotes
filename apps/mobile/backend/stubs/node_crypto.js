// Stub for Node's `node:crypto` builtin, used by lib0's Web Crypto shim
// (lib0/dist/webcrypto.node.cjs reads `webcrypto.subtle` and
// `webcrypto.getRandomValues` at load time, so `webcrypto` must always be an
// object). Bare on Android has no global `crypto`, so random bytes come from
// libsodium, which the worklet already links for Hypercore.

const sodium = require('sodium-native')

const gc = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined

function getRandomValues(arr) {
  if (gc && typeof gc.getRandomValues === 'function') {
    return gc.getRandomValues(arr)
  }
  sodium.randombytes_buf(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength))
  return arr
}

const webcrypto = {
  getRandomValues,
  subtle: gc && typeof gc.subtle === 'object' ? gc.subtle : undefined
}

module.exports = {
  getRandomValues,
  randomBytes(n) {
    return getRandomValues(new Uint8Array(n))
  },
  webcrypto
}
