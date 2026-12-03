const b4a = require('b4a')

/**
 * How a notebook decides which attachments to fetch from peers.
 *
 * - `everything`: download every attachment, on any network.
 * - `smart`: auto-download small attachments on unmetered networks;
 *   keepOffline attachments always download.
 * - `on-demand`: download nothing automatically except keepOffline
 *   attachments.
 *
 * @typedef {'everything' | 'smart' | 'on-demand'} DownloadPolicy
 */

// Attachments under this size auto-download on unmetered networks under `smart`.
const SMART_MAX_BYTES = 5 * 1024 * 1024
// Thumbnails are <= 32 KiB and always synced, regardless of policy or network.
const THUMBNAIL_MAX_BYTES = 32 * 1024
// Soft-deleted attachments rest in the trash for 30 days before purge.
const TRASH_PURGE_DELAY_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Decide whether an attachment should be downloaded right now.
 *
 * Thumbnails always download (they are <= 32 KiB and always synced), in every
 * policy and on every network. Under `smart`, keepOffline wins over both size
 * and network state. An unknown policy downloads nothing automatically.
 *
 * @param {DownloadPolicy} policy
 * @param {{ size: number, mime?: string, isThumbnail?: boolean, keepOffline?: boolean } | null} [attachment]
 * @param {{ unmetered: boolean } | null} [network]
 * @returns {boolean}
 */
function shouldDownload(policy, attachment, network) {
  if (attachment && attachment.isThumbnail === true) return true
  if (policy === 'everything') return true
  if (!attachment) return false

  if (policy === 'on-demand') {
    return attachment.keepOffline === true
  }

  if (policy === 'smart') {
    if (attachment.keepOffline === true) return true
    const unmetered = !!(network && network.unmetered)
    return unmetered && attachment.size < SMART_MAX_BYTES
  }

  return false
}

/**
 * Blob-size cap for an always-on server (C1). `maxBlobBytes` is a finite
 * positive number, or anything else for "no cap". An attachment whose declared
 * size exceeds the cap is not downloaded; an unknown size is treated as over
 * the cap when a cap is set.
 *
 * @param {number | null | undefined} size
 * @param {number | null | undefined} maxBlobBytes
 * @returns {boolean}
 */
function withinBlobCap(size, maxBlobBytes) {
  if (typeof maxBlobBytes !== 'number' || !Number.isFinite(maxBlobBytes) || maxBlobBytes <= 0) return true
  return typeof size === 'number' && Number.isFinite(size) && size <= maxBlobBytes
}

/**
 * A bounded LRU cache for downloaded attachment blobs.
 *
 * Entries are keyed by blob key and sized by their byte length (b4a buffers
 * and strings count their bytes; anything else counts as 0). The internal map
 * is kept in recency order: least-recently-used entry first.
 *
 * The "have-safety" rule lives here as pinned keys: a blob no other device has
 * confirmed it holds is pinned and never evicted, even when the cache is over
 * its limit. `has()` is a non-mutating membership check and does not refresh
 * recency.
 */
class SmartCache {
  constructor({ limitBytes } = {}) {
    this.limitBytes = normalizeLimit(limitBytes)
    this.entries = new Map() // key -> { value, bytes }, LRU order (oldest first)
    this.pinned = new Set()
  }

  get(key) {
    const entry = this.entries.get(key)
    if (entry === undefined) return undefined
    this.entries.delete(key) // re-insert to bump the key to most-recently-used
    this.entries.set(key, entry)
    return entry.value
  }

  set(key, value) {
    const entry = { value, bytes: sizeOfBytes(value) }
    this.entries.delete(key) // also moves an existing key to most-recently-used
    this.entries.set(key, entry)
    return this
  }

  has(key) {
    return this.entries.has(key)
  }

  delete(key) {
    return this.entries.delete(key)
  }

  pin(key) {
    this.pinned.add(key)
    return this
  }

  unpin(key) {
    this.pinned.delete(key)
    return this
  }

  isPinned(key) {
    return this.pinned.has(key)
  }

  sizeBytes() {
    let total = 0
    for (const entry of this.entries.values()) total += entry.bytes
    return total
  }

  /**
   * Evict least-recently-used entries until the cache fits in `limitBytes`
   * (defaults to the constructor limit; without a finite limit this is a
   * no-op). Pinned keys — the internal pin set plus any key the optional
   * `isPinned` predicate returns true for — are never evicted. Returns the
   * evicted keys in eviction order.
   *
   * @param {number} [limitBytes]
   * @param {{ isPinned?: (key: string) => boolean }} [opts]
   * @returns {{ evicted: string[] }}
   */
  evictTo(limitBytes = this.limitBytes, { isPinned } = {}) {
    const limit = normalizeLimit(limitBytes)
    const evicted = []
    if (limit === Infinity) return { evicted }

    let total = 0
    for (const entry of this.entries.values()) total += entry.bytes

    for (const key of this.entries.keys()) {
      if (total <= limit) break
      if (this.pinned.has(key)) continue
      if (typeof isPinned === 'function' && isPinned(key)) continue
      total -= this.entries.get(key).bytes
      this.entries.delete(key)
      evicted.push(key)
    }

    return { evicted }
  }
}

/**
 * True when an attachment soft-deleted at `deletedAt` has spent the full
 * 30-day trash window and can be purged for good.
 *
 * @param {number} deletedAt
 * @param {number} [now]
 * @returns {boolean}
 */
function purgeDue(deletedAt, now = Date.now()) {
  if (typeof deletedAt !== 'number' || !Number.isFinite(deletedAt)) return false
  if (typeof now !== 'number' || !Number.isFinite(now)) return false
  return now - deletedAt >= TRASH_PURGE_DELAY_MS
}

function sizeOfBytes(value) {
  if (value == null) return 0
  if (typeof value === 'string') return b4a.byteLength(value)
  if (typeof value.byteLength === 'number') return value.byteLength // b4a / Uint8Array / ArrayBuffer
  if (typeof value.length === 'number') return value.length // array-like fallback
  return 0
}

function normalizeLimit(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return Infinity
  return bytes
}

module.exports = {
  shouldDownload,
  withinBlobCap,
  SmartCache,
  purgeDue,
  SMART_MAX_BYTES,
  THUMBNAIL_MAX_BYTES,
  TRASH_PURGE_DELAY_MS
}
