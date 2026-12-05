const fs = require('#fs')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const sodium = require('sodium-native')
const { PeerNotesError } = require('./errors')

const PLATFORMS = new Set([
  'win-x64-nsis',
  'linux-x64-appimage',
  'linux-x64-deb',
  'linux-x64-pacman',
  'android-apk',
  'server-tar'
])
const HEX64 = /^[0-9a-f]{64}$/i
const verifiedManifestJson = new WeakMap()

function parseVersion(version) {
  const match =
    typeof version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/.exec(version)
  if (!match) throw new PeerNotesError('INVALID_INPUT', 'Invalid app version')
  const parts = match.slice(1).map((n) => (n === undefined ? null : Number(n)))
  if (parts.some((n) => n !== null && !Number.isSafeInteger(n))) {
    throw new PeerNotesError('INVALID_INPUT', 'Invalid app version')
  }
  return { major: parts[0], minor: parts[1], patch: parts[2], beta: parts[3] }
}

function compareVersions(a, b) {
  const left = parseVersion(a)
  const right = parseVersion(b)
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1
  }
  if (left.beta === right.beta) return 0
  if (left.beta === null) return 1
  if (right.beta === null) return -1
  return left.beta < right.beta ? -1 : 1
}

function isNewer(installed, manifestVersion) {
  return compareVersions(installed, manifestVersion) < 0
}

// A verified feed older than one already seen on the same channel is a replayed
// or rolled-back feed. Nothing remembered (or an invalid value) never blocks.
function isFeedRollback(seen, feedVersion) {
  try {
    return compareVersions(feedVersion, seen) < 0
  } catch {
    return false
  }
}

// Sort recursively, preserving array order. Sign the UTF-8 bytes of this exact
// representation, independent of the feed's whitespace or insertion order.
function canonicalJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key]))
        .join(',') +
      '}'
    )
  }
  throw new PeerNotesError('INVALID_INPUT', 'Manifest must contain JSON values')
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validDigest(artifact) {
  return (
    object(artifact) &&
    Number.isSafeInteger(artifact.size) &&
    artifact.size >= 0 &&
    typeof artifact.sha256 === 'string' &&
    HEX64.test(artifact.sha256)
  )
}

function validArtifact(artifact) {
  return (
    validDigest(artifact) &&
    PLATFORMS.has(artifact.platform) &&
    typeof artifact.file === 'string' &&
    artifact.file.length > 0 &&
    typeof artifact.url === 'string' &&
    /^https:\/\/[^/?#\s]+(?:[/?#][^\s]*)?$/i.test(artifact.url)
  )
}

function unverified() {
  return new PeerNotesError('UPDATE_UNVERIFIED', 'The update could not be verified')
}

function verifyManifest(manifestJsonString, sigHex, publicKeysHex) {
  try {
    if (
      typeof manifestJsonString !== 'string' ||
      typeof sigHex !== 'string' ||
      !/^[0-9a-f]{128}$/i.test(sigHex) ||
      !Array.isArray(publicKeysHex)
    )
      throw unverified()
    const manifest = JSON.parse(manifestJsonString)
    if (
      !object(manifest) ||
      manifest.v !== 1 ||
      !['stable', 'beta'].includes(manifest.channel) ||
      !Array.isArray(manifest.artifacts) ||
      !manifest.artifacts.every(validArtifact)
    )
      throw unverified()
    parseVersion(manifest.version)
    // An ambiguous platform must not select a different file on another host.
    if (new Set(manifest.artifacts.map((a) => a.platform)).size !== manifest.artifacts.length) throw unverified()
    const message = b4a.from(canonicalJson(manifest))
    const signature = b4a.from(sigHex, 'hex')
    const verified = publicKeysHex.some(
      (key) => typeof key === 'string' && HEX64.test(key) && crypto.verify(message, signature, b4a.from(key, 'hex'))
    )
    if (!verified) throw unverified()
    verifiedManifestJson.set(manifest, manifestJsonString)
    return manifest
  } catch {
    throw unverified()
  }
}

function signManifest(manifest, secretKey) {
  let key = secretKey
  if (typeof key === 'string' && /^[0-9a-f]{128}$/i.test(key)) key = b4a.from(key, 'hex')
  if (!b4a.isBuffer(key) || key.byteLength !== 64) throw new PeerNotesError('INVALID_INPUT', 'Invalid signing key')
  return b4a.toString(crypto.sign(b4a.from(canonicalJson(manifest)), key), 'hex')
}

function pickArtifact(manifest, platform) {
  // The mobile RPC verifies the manifest itself as a file before any APK download.
  if (platform === 'manifest-json') {
    const json = verifiedManifestJson.get(manifest)
    if (json === undefined) return null
    const bytes = b4a.from(json)
    const digest = b4a.alloc(sodium.crypto_hash_sha256_BYTES)
    sodium.crypto_hash_sha256(digest, bytes)
    return { size: bytes.byteLength, sha256: b4a.toString(digest, 'hex') }
  }
  if (!PLATFORMS.has(platform)) return null
  return manifest.artifacts.find((artifact) => artifact.platform === platform) || null
}

async function hashFile(file) {
  const state = b4a.alloc(sodium.crypto_hash_sha256_STATEBYTES)
  const digest = b4a.alloc(sodium.crypto_hash_sha256_BYTES)
  sodium.crypto_hash_sha256_init(state)
  let size = 0
  const stream = fs.createReadStream(file)
  try {
    for await (const chunk of stream) {
      size += chunk.byteLength
      sodium.crypto_hash_sha256_update(state, chunk)
    }
    sodium.crypto_hash_sha256_final(state, digest)
    return { size, sha256: b4a.toString(digest, 'hex') }
  } finally {
    stream.destroy()
  }
}

async function sha256File(file) {
  return (await hashFile(file)).sha256
}

async function verifyFile(file, artifact) {
  try {
    if (!validDigest(artifact)) throw unverified()
    const actual = await hashFile(file)
    if (actual.size !== artifact.size || actual.sha256 !== artifact.sha256.toLowerCase()) throw unverified()
    return true
  } catch {
    throw unverified()
  }
}

module.exports = {
  parseVersion,
  compareVersions,
  isNewer,
  isFeedRollback,
  canonicalJson,
  verifyManifest,
  signManifest,
  pickArtifact,
  sha256File,
  verifyFile
}
