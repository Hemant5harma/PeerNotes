// CPace-style password-authenticated key exchange on ed25519 (sodium-native only).
//
// Authenticates a short code between two peers of one encrypted connection:
//   G   = from_uniform(BLAKE2b(domain || len(code) || code || len(sid) || sid))
//   Y   = y * G                       (y random scalar, sent as the share)
//   K   = y * Y_peer
//   ISK = BLAKE2b(domain || len(sid) || sid || K || Y_initiator || Y_responder)
//   tag = BLAKE2b(key = ISK, "confirm" || role)
// A peer that does not know the code can test one code per connection and
// learns nothing offline. Pure module: no I/O, no logging.
//
// Error contract:
//   - start() throws TypeError on bad inputs (programmer error).
//   - finish() throws Error('PAKE_BAD_SHARE') on a peer share that is not a
//     valid prime-order-subgroup point or that yields the identity, and
//     Error('PAKE_ALREADY_FINISHED') when called twice.
//   - verify() never throws: it returns false for any bad or mismatching tag.
const b4a = require('b4a')
const sodium = require('sodium-native')

const DOMAIN_GENERATOR = 'peernotes/cpace/v1'
const DOMAIN_ISK = 'peernotes/cpace/isk'
const DOMAIN_CONFIRM = 'confirm'
const POINT_BYTES = sodium.crypto_core_ed25519_BYTES // 32
const TAG_BYTES = 32

function lenPrefix(buf) {
  const len = b4a.alloc(4)
  len.writeUInt32LE(buf.byteLength, 0)
  return b4a.concat([len, buf])
}

function hash(parts, key) {
  const out = b4a.alloc(32)
  sodium.crypto_generichash(out, b4a.concat(parts), key)
  return out
}

// Strict decode of a wire share: exactly 64 lowercase hex chars -> 32 bytes, else null.
function decodeShare(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/.test(hex)) return null
  return b4a.from(hex, 'hex')
}

function encodeShare(share) {
  return b4a.toString(share, 'hex')
}

function start(code, sid, isInitiator) {
  if (typeof code !== 'string' || code.length === 0) throw new TypeError('code must be a non-empty string')
  if (!sid || !sid.byteLength) throw new TypeError('sid is required')
  const sidBuf = b4a.from(sid)
  const initiator = !!isInitiator

  const seed = hash([b4a.from(DOMAIN_GENERATOR), lenPrefix(b4a.from(code)), lenPrefix(sidBuf)])
  const G = b4a.alloc(POINT_BYTES)
  sodium.crypto_core_ed25519_from_uniform(G, seed)

  let y = b4a.alloc(sodium.crypto_core_ed25519_SCALARBYTES)
  sodium.crypto_core_ed25519_scalar_random(y)
  const share = b4a.alloc(POINT_BYTES)
  sodium.crypto_scalarmult_ed25519_noclamp(share, y, G)

  let finished = false

  function finish(peerShare) {
    if (finished) throw new Error('PAKE_ALREADY_FINISHED')
    finished = true
    const K = b4a.alloc(POINT_BYTES)
    try {
      if (
        !b4a.isBuffer(peerShare) ||
        peerShare.byteLength !== POINT_BYTES ||
        !sodium.crypto_core_ed25519_is_valid_point(peerShare)
      ) {
        throw new Error('PAKE_BAD_SHARE')
      }
      try {
        sodium.crypto_scalarmult_ed25519_noclamp(K, y, peerShare) // throws on identity
      } catch {
        throw new Error('PAKE_BAD_SHARE')
      }
    } finally {
      sodium.sodium_memzero(y)
      y = null
    }

    const yInit = initiator ? share : peerShare
    const yResp = initiator ? peerShare : share
    const isk = hash([b4a.from(DOMAIN_ISK), lenPrefix(sidBuf), K, yInit, yResp])
    sodium.sodium_memzero(K)

    const roleTag = (roleIsInitiator) =>
      hash([b4a.from(DOMAIN_CONFIRM), b4a.from(roleIsInitiator ? 'initiator' : 'responder')], isk)

    const tag = roleTag(initiator)
    const expected = roleTag(!initiator)
    sodium.sodium_memzero(isk)

    function verify(peerTag) {
      if (!b4a.isBuffer(peerTag) || peerTag.byteLength !== TAG_BYTES) return false
      return sodium.sodium_memcmp(peerTag, expected)
    }

    return { tag, verify }
  }

  return { share, finish }
}

module.exports = { start, decodeShare, encodeShare, POINT_BYTES, TAG_BYTES }
