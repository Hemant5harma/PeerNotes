// Core constants: event format, limits, timings and protocol names.

module.exports = {
  APP_VERSION: '0.1.0',

  // ---- events and data model ----------------------------------------------
  SCHEMA_VERSION: 4, // highest event version this build reads; events are written as v2
  FUTURE_SKEW_MS: 5 * 60 * 1000,
  MAX_NAME: 200, // folder / note / space / member names
  MAX_LABEL: 40,
  MAX_SETTINGS_VALUE: 16384, // settings.put value (JSON, 16 KiB)
  MAX_SNIPPET_CSS: 65536, // snippet.put css (64 KiB)
  MAX_NOTE_UPDATE: 262144, // note.update compressed (256 KiB)
  MAX_VERSION_TEXT: 2097152, // note.version text compressed (2 MiB)
  MAX_NOTE_UPDATE_INFLATED: 8388608, // one note.update after inflate (8 MiB)
  MAX_VERSION_INFLATED: 33554432, // one note.version text after inflate (32 MiB)
  MAX_NOTE_TOTAL_INFLATED: 134217728, // all updates of one note, inflated (128 MiB)
  MAX_AUTO_VERSIONS: 200, // auto snapshots kept per note (named / restore / ai are never dropped)
  MAX_EXCERPT: 400, // note.excerpt hard cap (core writes ~140)
  MAX_THUMB: 32768, // attachment thumb (32 KiB base64 WebP)
  MAX_SPACE_NAME: 200,
  MAX_INDEXERS: 5, // writers that also index a space
  MAX_DEVICES_PER_PERSON: 10,
  ROLES: ['admin', 'editor', 'viewer'],
  AUTHORS: ['user', 'ai', 'import', 'restore'],
  STORED: ['raw', 'deflate', 'optimized'],
  // Reserved filename characters rejected in names (also: no control chars).
  NAME_FORBIDDEN: /[/\\:*?"<>|]/,

  // ---- editing and live sync ----------------------------------------------
  LIVE_FLUSH_MS: 50, // maximum delay before sending live edits
  COMMIT_IDLE_MS: 1000, // commit after typing pauses for 1 s
  COMMIT_MAX_PENDING_MS: 3000, // commit continuous typing at least every 3 s
  COMMIT_MAX_PENDING_BYTES: 65536, // commit when pending updates reach 64 KiB
  // Each commit rewrites the whole note snapshot (ADR 0004), so deadlines grow
  // by note size / COMMIT_SCALE_BYTES, at most COMMIT_MAX_SCALE times.
  COMMIT_SCALE_BYTES: 16384,
  COMMIT_MAX_SCALE: 10,
  JOURNAL_GROUP_MS: 250, // group journal syncs over 250 ms
  DOC_CACHE_MAX_ENTRIES: 32, // note document cache entry budget
  DOC_CACHE_MAX_BYTES: 33554432, // cached encoded note state budget (32 MiB)
  LIVE_PROTOCOL: 'peernotes/live/1', // Protomux protocol for live note edits
  LIVE_MAX_FRAMES_PER_SEC: 60, // live frame limit per connection and origin writer per second
  LIVE_MAX_CHANNEL_FRAMES_PER_SEC: 1000, // aggregate ingress limit per connection per second
  LIVE_SEEN_MAX: 8192, // accepted and published frame ids retained for loop suppression
  LIVE_MAX_FRAME_BYTES: 262144, // equals MAX_NOTE_UPDATE; below MAX_NOTE_UPDATE_INFLATED

  // ---- joining and linking ------------------------------------------------
  INVITE_PREFIX: 'peernotes1:',
  INVITE_TTL_MS: 24 * 60 * 60 * 1000,
  JOIN_PAIR_TIMEOUT_MS: 120000,
  JOIN_WRITABLE_TIMEOUT_MS: 120000,
  LINK_TTL_MS: 10 * 60 * 1000,
  CODE_LINK_MAX_HELLOS: 30, // failed exchanges per link
  CODE_LINK_MAX_PEER_FAILURES: 3,
  CODE_FIND_TIMEOUT_MS: 60000,
  CODE_FIND_REFRESH_MS: 3000,
  CODE_APPROVAL_TIMEOUT_MS: 120000,
  CODE_PROTOCOL: 'peernotes/code/2',
  CODE_TOPIC_PREFIX: 'peernotes/code/v2:',
  CODE_BUCKET_DIGITS: 3,

  // ---- peers --------------------------------------------------------------
  PRESENCE_PROTOCOL: 'peernotes/presence/1',
  VERSION_PROTOCOL: 'peernotes/version/1',
  REDISCOVER_COALESCE_MS: 3000, // sync scheduler: merge rediscovery requests
  BACKOFF_STEPS_MS: [10000, 20000, 40000, 80000, 120000], // sync scheduler retry delays
  LOG_RING_SIZE: 500
}
