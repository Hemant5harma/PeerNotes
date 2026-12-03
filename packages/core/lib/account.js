const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const sodium = require('sodium-native')
const { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } = require('@scure/bip39')
const { wordlist } = require('@scure/bip39/wordlists/english')
const { PeerNotesError } = require('./errors')

// Accounts: pure helpers, no I/O. Runs on Node and on Bare.
// The account seed is the 32-byte Ed25519 identity seed; the recovery phrase is
// those 32 bytes as 24 BIP39 English words (256 bits + 8 checksum bits).

const SEED_BYTES = 32
const PHRASE_WORDS = 24
const TOPIC_CONTEXT = 'peernotes/account/topic/v1'
const PROOF_CONTEXT = 'peernotes/account/proof/v1'
const PAIR_PROOF_CONTEXT = 'peernotes/account-pair/v1'
const ERASE_CONTEXT = 'peernotes/account/erase/v1'

const WORD_SET = new Set(wordlist)

function invalidPhrase(message, details) {
  const err = new PeerNotesError('INVALID_PHRASE', message)
  err.details = details
  return err
}

function seedOf(identity) {
  if (!hasSeed(identity)) throw new PeerNotesError('NO_ACCOUNT_KEY', "This device doesn't hold your account key")
  return b4a.from(identity.secretKey.subarray(0, SEED_BYTES))
}

function identityFromSeed(seed) {
  if (!seed || seed.byteLength !== SEED_BYTES) throw new PeerNotesError('INVALID_INPUT', 'Invalid account seed')
  return crypto.keyPair(seed)
}

function seedToWords(seed) {
  if (!seed || seed.byteLength !== SEED_BYTES) throw new PeerNotesError('INVALID_INPUT', 'Invalid account seed')
  const entropy = Uint8Array.from(seed)
  try {
    return entropyToMnemonic(entropy, wordlist).split(' ')
  } finally {
    entropy.fill(0)
  }
}

function normalizeWord(w) {
  return typeof w === 'string' ? w.normalize('NFKD').trim().toLowerCase() : ''
}

// true when a and b differ by at most one insertion, deletion, substitution or
// adjacent transposition (a typical typo).
function near(a, b) {
  if (a === b) return false
  const la = a.length
  const lb = b.length
  if (Math.abs(la - lb) > 1) return false
  if (la === lb) {
    let diff = -1
    let diffs = 0
    for (let i = 0; i < la; i++) {
      if (a[i] !== b[i]) {
        if (diffs === 0) diff = i
        diffs++
        if (diffs > 2) return false
      }
    }
    if (diffs === 1) return true
    return diffs === 2 && a[diff] === b[diff + 1] && a[diff + 1] === b[diff]
  }
  const [s, l] = la < lb ? [a, b] : [b, a]
  let i = 0
  while (i < s.length && s[i] === l[i]) i++
  return s.slice(i) === l.slice(i + 1)
}

// Positions where swapping in one typo-distance word makes the checksum pass.
function checksumSuspects(words) {
  const out = []
  for (let i = 0; i < words.length; i++) {
    const copy = words.slice()
    let hit = false
    for (const cand of wordlist) {
      if (!near(words[i], cand)) continue
      copy[i] = cand
      if (validateMnemonic(copy.join(' '), wordlist)) {
        hit = true
        break
      }
    }
    if (hit) out.push(i)
  }
  return out
}

// Throws INVALID_PHRASE with err.details = { reason, wordIndex (0-based|null), suspects? }.
// Messages use 1-based word numbers because they are shown to people.
function wordsToSeed(words) {
  if (!Array.isArray(words) || words.length !== PHRASE_WORDS) {
    throw invalidPhrase('The recovery phrase has ' + PHRASE_WORDS + ' words', { reason: 'length', wordIndex: null })
  }
  const norm = words.map(normalizeWord)
  for (let i = 0; i < norm.length; i++) {
    if (!WORD_SET.has(norm[i])) {
      throw invalidPhrase('Word ' + (i + 1) + ' is not a recovery word', { reason: 'unknown-word', wordIndex: i })
    }
  }
  const phrase = norm.join(' ')
  if (!validateMnemonic(phrase, wordlist)) {
    const suspects = checksumSuspects(norm)
    const wordIndex = suspects.length === 1 ? suspects[0] : null
    const message =
      wordIndex !== null
        ? 'The recovery phrase does not add up. Check word ' + (wordIndex + 1)
        : suspects.length > 1
          ? 'The recovery phrase does not add up. Check words ' + suspects.map((i) => i + 1).join(', ')
          : 'The recovery phrase does not add up. Check every word'
    throw invalidPhrase(message, { reason: 'checksum', wordIndex, suspects })
  }
  const entropy = mnemonicToEntropy(phrase, wordlist)
  try {
    return b4a.from(entropy)
  } finally {
    entropy.fill(0)
  }
}

// Keyed hash of the seed with a fixed context: devices of one account meet on
// this topic; the raw seed is never used as a topic.
function accountTopic(seed) {
  const out = b4a.alloc(32)
  sodium.crypto_generichash(out, b4a.from(TOPIC_CONTEXT), seed)
  return out
}

// Proof of seed possession bound to one encrypted connection (handshakeHash),
// to the verifier's fresh nonce and to the signer's role.
function proofMessage(handshakeHash, verifierNonce, signerIsInitiator) {
  return b4a.concat([
    b4a.from(PROOF_CONTEXT),
    handshakeHash && handshakeHash.byteLength ? b4a.from(handshakeHash) : b4a.alloc(0),
    verifierNonce,
    b4a.from([signerIsInitiator ? 1 : 0])
  ])
}

function signProof(identity, handshakeHash, verifierNonce, signerIsInitiator) {
  return crypto.sign(proofMessage(handshakeHash, verifierNonce, signerIsInitiator), identity.secretKey)
}

function verifyProof(publicKey, sig, handshakeHash, verifierNonce, signerIsInitiator) {
  try {
    return crypto.verify(proofMessage(handshakeHash, verifierNonce, signerIsInitiator), sig, publicKey)
  } catch {
    return false
  }
}

function pairProofMessage(inviteId, writerKey) {
  if (!inviteId || inviteId.byteLength !== 32 || !writerKey || writerKey.byteLength !== 32) {
    throw new PeerNotesError('INVALID_INPUT', 'Invalid account pairing proof binding')
  }
  return b4a.concat([b4a.from(PAIR_PROOF_CONTEXT), inviteId, writerKey])
}

function signPairProof(identity, inviteId, writerKey) {
  return crypto.sign(pairProofMessage(inviteId, writerKey), identity.secretKey)
}

function verifyPairProof(publicKey, sig, inviteId, writerKey) {
  try {
    return crypto.verify(pairProofMessage(inviteId, writerKey), sig, publicKey)
  } catch {
    return false
  }
}

// Erase notice: an account device asks a removed device (target = its Personal
// writer) to erase itself. Bound to the connection's handshake hash so it cannot be
// replayed on another connection; signed with the account identity, which only the
// account's own devices hold.
function eraseNoticeMessage(handshakeHash, targetWriter) {
  if (!handshakeHash || handshakeHash.byteLength < 32 || !targetWriter || targetWriter.byteLength !== 32) {
    throw new PeerNotesError('INVALID_INPUT', 'Invalid erase notice binding')
  }
  return b4a.concat([b4a.from(ERASE_CONTEXT), handshakeHash, targetWriter])
}

function signEraseNotice(identity, handshakeHash, targetWriter) {
  return crypto.sign(eraseNoticeMessage(handshakeHash, targetWriter), identity.secretKey)
}

function verifyEraseNotice(publicKey, sig, handshakeHash, targetWriter) {
  try {
    return crypto.verify(eraseNoticeMessage(handshakeHash, targetWriter), sig, publicKey)
  } catch {
    return false
  }
}

// ---- device keys ----
// A device without the account seed proves membership with its own Ed25519 key
// and a chain of certificates from the person identity. Each certificate binds a
// device key AND that device's Personal writer, so removing the writer cancels it.

const CERT_CONTEXT = 'peernotes/device-cert/v1'
const PAIR_PROOF_V2_CONTEXT = 'peernotes/account-pair/v2'
const MAX_CHAIN = 4
const HEX64 = /^[0-9a-f]{64}$/
const HEX128 = /^[0-9a-f]{128}$/

function u64(n) {
  const b = b4a.alloc(8)
  b.writeUInt32BE(Math.floor(n / 0x100000000), 0)
  b.writeUInt32BE(n >>> 0, 4)
  return b
}

function certMessage(person, device, writer, at) {
  return b4a.concat([
    b4a.from(CERT_CONTEXT),
    b4a.from(person, 'hex'),
    b4a.from(device, 'hex'),
    b4a.from(writer, 'hex'),
    u64(at)
  ])
}

// issuerKeyPair: the identity (seed holder) or a certified device key pair.
function issueCert(issuerKeyPair, person, device, writer, at = Date.now()) {
  if (!HEX64.test(person) || !HEX64.test(device) || !HEX64.test(writer) || !Number.isSafeInteger(at) || at < 0) {
    throw new PeerNotesError('INVALID_INPUT', 'Invalid device certificate')
  }
  const sig = crypto.sign(certMessage(person, device, writer, at), issuerKeyPair.secretKey)
  return {
    v: 1,
    issuer: b4a.toString(issuerKeyPair.publicKey, 'hex'),
    device,
    writer,
    at,
    sig: b4a.toString(sig, 'hex')
  }
}

function validCertShape(c) {
  return (
    c &&
    typeof c === 'object' &&
    c.v === 1 &&
    HEX64.test(c.issuer) &&
    HEX64.test(c.device) &&
    HEX64.test(c.writer) &&
    Number.isSafeInteger(c.at) &&
    c.at >= 0 &&
    typeof c.sig === 'string' &&
    HEX128.test(c.sig)
  )
}

// Checks signatures and links from the person to the leaf. Returns the leaf
// certificate, or null. isActive(writer) -> true | false | null (unknown); any
// false rejects the chain.
function verifyChain(chain, person, isActive) {
  if (!Array.isArray(chain) || chain.length === 0 || chain.length > MAX_CHAIN || !HEX64.test(person)) return null
  let issuer = person
  for (const c of chain) {
    if (!validCertShape(c) || c.issuer !== issuer) return null
    let ok = false
    try {
      ok = crypto.verify(
        certMessage(person, c.device, c.writer, c.at),
        b4a.from(c.sig, 'hex'),
        b4a.from(c.issuer, 'hex')
      )
    } catch {
      ok = false
    }
    if (!ok) return null
    if (isActive && isActive(c.writer) === false) return null
    issuer = c.device
  }
  return chain[chain.length - 1]
}

function pairProofV2Message(inviteId, writerKey) {
  if (!inviteId || inviteId.byteLength !== 32 || !writerKey || writerKey.byteLength !== 32) {
    throw new PeerNotesError('INVALID_INPUT', 'Invalid account pairing proof binding')
  }
  return b4a.concat([b4a.from(PAIR_PROOF_V2_CONTEXT), inviteId, writerKey])
}

function signPairProofV2(deviceKeyPair, inviteId, writerKey) {
  return crypto.sign(pairProofV2Message(inviteId, writerKey), deviceKeyPair.secretKey)
}

function verifyPairProofV2(devicePublicKey, sig, inviteId, writerKey) {
  try {
    return crypto.verify(pairProofV2Message(inviteId, writerKey), sig, devicePublicKey)
  } catch {
    return false
  }
}

function hasSeed(identity) {
  return !!(identity && identity.secretKey && identity.secretKey.byteLength === 64)
}

// ---- recovery file: the seed encrypted under a password ----
// Argon2id (ops 3, mem 64 MiB) -> XChaCha20-Poly1305. The clear header (person id
// and KDF parameters) is bound as additional data, so editing it breaks decryption.

const RECOVERY_KIND = 'peernotes-recovery'
const RECOVERY_VERSION = 1
const RECOVERY_AD = 'peernotes/recovery/v1'
const RECOVERY_OPS = 3
const RECOVERY_MEM = 64 * 1024 * 1024
const RECOVERY_MIN_PASSWORD = 10
const RECOVERY_MAX_MEM = 1024 * 1024 * 1024
const NONCE_BYTES = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES
const TAG_BYTES = sodium.crypto_aead_xchacha20poly1305_ietf_ABYTES

function badRecoveryFile() {
  return new PeerNotesError('BAD_RECOVERY_FILE', 'The password is wrong or the file is damaged')
}

function passwordBytes(password) {
  return b4a.from(String(password).normalize('NFKC'), 'utf8')
}

function checkRecoveryPassword(password) {
  if (typeof password !== 'string' || [...password.normalize('NFKC')].length < RECOVERY_MIN_PASSWORD) {
    throw new PeerNotesError('WEAK_PASSWORD', 'Use a password of at least ' + RECOVERY_MIN_PASSWORD + ' characters')
  }
}

function recoveryAd(personId, ops, mem, salt) {
  const nums = b4a.alloc(8)
  nums.writeUInt32LE(ops, 0)
  nums.writeUInt32LE(mem, 4)
  return b4a.concat([b4a.from(RECOVERY_AD), personId, nums, salt])
}

async function recoveryKey(password, salt, ops, mem) {
  const key = b4a.alloc(32)
  const pw = passwordBytes(password)
  try {
    await sodium.crypto_pwhash_async(key, pw, salt, ops, mem, sodium.crypto_pwhash_ALG_ARGON2ID13)
  } finally {
    pw.fill(0)
  }
  return key
}

async function encryptRecoveryFile(seed, password) {
  if (!seed || seed.byteLength !== SEED_BYTES) throw new PeerNotesError('INVALID_INPUT', 'Invalid account seed')
  checkRecoveryPassword(password)
  const identity = identityFromSeed(seed)
  const personId = b4a.from(identity.publicKey)
  identity.secretKey.fill(0)
  const salt = b4a.alloc(sodium.crypto_pwhash_SALTBYTES)
  const nonce = b4a.alloc(NONCE_BYTES)
  sodium.randombytes_buf(salt)
  sodium.randombytes_buf(nonce)
  const key = await recoveryKey(password, salt, RECOVERY_OPS, RECOVERY_MEM)
  const ciphertext = b4a.alloc(SEED_BYTES + TAG_BYTES)
  try {
    sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
      ciphertext,
      seed,
      recoveryAd(personId, RECOVERY_OPS, RECOVERY_MEM, salt),
      null,
      nonce,
      key
    )
  } finally {
    key.fill(0)
  }
  return {
    kind: RECOVERY_KIND,
    version: RECOVERY_VERSION,
    personId: b4a.toString(personId, 'hex'),
    kdf: { alg: 'argon2id13', ops: RECOVERY_OPS, mem: RECOVERY_MEM, salt: b4a.toString(salt, 'base64') },
    nonce: b4a.toString(nonce, 'base64'),
    ciphertext: b4a.toString(ciphertext, 'base64')
  }
}

function b64(value, bytes) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null
  const buf = b4a.from(value, 'base64')
  return buf.byteLength === bytes ? buf : null
}

// Accepts the parsed object or its JSON text. Returns the 32-byte seed (caller zeroes it).
async function decryptRecoveryFile(file, password) {
  if (typeof file === 'string') {
    try {
      file = JSON.parse(file)
    } catch {
      throw badRecoveryFile()
    }
  }
  if (!file || typeof file !== 'object' || file.kind !== RECOVERY_KIND) throw badRecoveryFile()
  if (Number.isInteger(file.version) && file.version > RECOVERY_VERSION) {
    throw new PeerNotesError(
      'RECOVERY_FILE_TOO_NEW',
      'This recovery file is from a newer PeerNotes. Update PeerNotes to open it'
    )
  }
  if (file.version !== RECOVERY_VERSION) throw badRecoveryFile()
  const kdf = file.kdf
  if (!kdf || kdf.alg !== 'argon2id13') throw badRecoveryFile()
  const { ops, mem } = kdf
  if (!Number.isInteger(ops) || ops < 1 || ops > 10) throw badRecoveryFile()
  if (!Number.isInteger(mem) || mem < 8 * 1024 * 1024 || mem > RECOVERY_MAX_MEM) throw badRecoveryFile()
  if (typeof file.personId !== 'string' || !/^[0-9a-f]{64}$/.test(file.personId)) throw badRecoveryFile()
  const personId = b4a.from(file.personId, 'hex')
  const salt = b64(kdf.salt, sodium.crypto_pwhash_SALTBYTES)
  const nonce = b64(file.nonce, NONCE_BYTES)
  const ciphertext = b64(file.ciphertext, SEED_BYTES + TAG_BYTES)
  if (!salt || !nonce || !ciphertext) throw badRecoveryFile()
  if (typeof password !== 'string' || password.length === 0) throw badRecoveryFile()
  const key = await recoveryKey(password, salt, ops, mem)
  const seed = b4a.alloc(SEED_BYTES)
  try {
    sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      seed,
      null,
      ciphertext,
      recoveryAd(personId, ops, mem, salt),
      nonce,
      key
    )
  } catch {
    seed.fill(0)
    throw badRecoveryFile()
  } finally {
    key.fill(0)
  }
  const identity = identityFromSeed(seed)
  const matches = b4a.equals(identity.publicKey, personId)
  identity.secretKey.fill(0)
  if (!matches) {
    seed.fill(0)
    throw badRecoveryFile()
  }
  return seed
}

module.exports = {
  issueCert,
  verifyChain,
  signPairProofV2,
  verifyPairProofV2,
  hasSeed,
  MAX_CHAIN,
  encryptRecoveryFile,
  decryptRecoveryFile,
  checkRecoveryPassword,
  RECOVERY_MIN_PASSWORD,
  signEraseNotice,
  verifyEraseNotice,
  SEED_BYTES,
  PHRASE_WORDS,
  seedOf,
  identityFromSeed,
  seedToWords,
  wordsToSeed,
  accountTopic,
  signProof,
  verifyProof,
  signPairProof,
  verifyPairProof
}
