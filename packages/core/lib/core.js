const K = require('./keys')
const { orderBetween } = require('./order')
const EventEmitter = require('bare-events')
const b4a = require('b4a')
const path = require('#path')
const Corestore = require('corestore')
const Hypercore = require('hypercore')
const Hyperswarm = require('hyperswarm')
const BlindPairing = require('blind-pairing')
const Protomux = require('protomux')
const ProtomuxWakeup = require('protomux-wakeup')
const c = require('compact-encoding')
const z32 = require('z32')
const crypto = require('hypercore-crypto')
const Y = require('yjs')
const { inflateCapped } = require('./inflate')
const C = require('./constants')
const { validateEvent } = require('./schema')
const { validateParams } = require('./params')
const DocCache = require('./doc-cache')
const Journal = require('./journal')
const Live = require('./live')
const Space = require('./space')
const SyncScheduler = require('./scheduler')
const Presence = require('./presence')
const Versions = require('./versions')
const { RELEASE_PUBLIC_KEYS } = require('./release-keys')
const { verifyManifest, pickArtifact, verifyFile } = require('./updates')
const { Registry } = require('./registry')
const { createLogger } = require('./log')
const reader = require('./reader')
const { preserveOnMove } = require('./ai-access')
const { storageStats } = require('./storage')
const { exportSpace, exportNote, importMarkdownFolder, buildRecoveryKit } = require('./import-export')
const { newId, hex } = require('./ids')
const { cleanLabel } = require('./schema')
const { excerptOf } = require('./excerpt')
const { isInk, inkDelta, readInk, HEADER: INK_HEADER } = require('./ink')
const { PeerNotesError } = require('./errors')
const { LEVELS: MCP_LEVELS, deviceMcpKey, normalizeDeviceMcp, isPlainObject } = require('./device-mcp')
const link = require('./link')
const pake = require('./pake')
const { withinBlobCap } = require('./download-policy')
const AccountManager = require('./account-manager')
const A = require('./account')
const { loadIdentity, saveIdentity } = require('./identity-store')
const {
  INVITE_PREFIX,
  INVITE_TTL_MS,
  JOIN_PAIR_TIMEOUT_MS,
  JOIN_WRITABLE_TIMEOUT_MS,
  LINK_TTL_MS,
  CODE_LINK_MAX_HELLOS,
  CODE_LINK_MAX_PEER_FAILURES,
  CODE_FIND_TIMEOUT_MS,
  CODE_FIND_REFRESH_MS,
  CODE_APPROVAL_TIMEOUT_MS,
  CODE_PROTOCOL,
  MAX_NOTE_UPDATE,
  MAX_NOTE_UPDATE_INFLATED
} = require('./constants')

// Valid edits can exceed the event limit when merged, especially on replay.
// Split only between edits, keeping the same order and one Autobase append.
function mergeEditorUpdates(buffers) {
  if (buffers.length === 1) return buffers
  const merged = Y.mergeUpdates(buffers)
  if (merged.byteLength <= MAX_NOTE_UPDATE) return [merged]
  const middle = Math.floor(buffers.length / 2)
  return [...mergeEditorUpdates(buffers.slice(0, middle)), ...mergeEditorUpdates(buffers.slice(middle))]
}

// Auto snapshot: first text change once the newest snapshot of a note is this old.
const SNAPSHOT_GAP_MS = 10 * 60 * 1000
const DAILY_FOLDER_NAME = 'Daily'

const LINK_FLUSH_TIMEOUT_MS = 10000
const SPACE_CHANGED_DEBOUNCE_MS = 150
const SYNC_CHANGED_INTERVAL_MS = 1000
const SYNC_SEARCH_MS = 15000
const REMOVAL_POLL_MS = 3000

// Attachment seeding: an always-on server downloads every
// non-deleted attachment from every device so other devices can fetch it while
// the author is offline.
const SEED_CONCURRENCY = 2 // downloads per space at a time
const SEED_DEBOUNCE_MS = 300 // coalesce bursts of space updates
const SEED_TIMEOUT_MS = 15000 // per-blob download wait (matches attachmentGet)
const SEED_BACKOFF_BASE = 1000
const SEED_BACKOFF_MAX = 30000

const WELCOME_NOTE_NAME = 'Welcome to PeerNotes'
const WELCOME_NOTE_TEXT = [
  '# Welcome to PeerNotes',
  '',
  'Your notes live in folders. This note is in the **Notes** folder.',
  '',
  '- **New note:** press Ctrl+N (or use the + button).',
  '- **New folder:** use the folder button in the sidebar.',
  '- **Command palette:** press Ctrl+K to search and run any command.',
  '- **Link another device:** open Devices and follow the steps to pair your phone or another PC.',
  '',
  'Everything is stored on this device and syncs directly between your devices, peer to peer. There is no account and no cloud server.',
  ''
].join('\n')

// The spaces manager: one person identity, a Personal space, and any number of
// shared spaces. Each space = Space (Autobase + Hyperbee view). The Registry
// file lists the spaces on this device; the secrets folder holds the identity.

class SpacesCore extends EventEmitter {
  constructor({
    storageDir,
    bootstrap = undefined,
    platform = 'unknown',
    codeFindTimeoutMs,
    codeFindRefreshMs,
    codeApprovalTimeoutMs,
    joinWritableTimeoutMs,
    joinPairTimeoutMs,
    linkTtlMs,
    linkMaxHellos,
    backupOptions = {},
    secretsCodec = null,
    now = null,
    removalPollMs = REMOVAL_POLL_MS,
    seedAttachments = 'none',
    maxBlobBytes = null,
    appVersion = require('../package.json').version,
    versionChannel = true,
    releaseKeys = RELEASE_PUBLIC_KEYS,
    liveSync = true,
    commitTiming = {},
    logoutDeliveryMs = 30000
  }) {
    super()
    this.liveSync = liveSync
    // account.logout waits this long for another device of the account to receive the removal.
    this.logoutDeliveryMs = logoutDeliveryMs
    // Internal timing override for fast batching tests; production uses constants.js.
    this.commitTiming = {
      idleMs: C.COMMIT_IDLE_MS,
      maxPendingMs: C.COMMIT_MAX_PENDING_MS,
      maxPendingBytes: C.COMMIT_MAX_PENDING_BYTES,
      scaleBytes: C.COMMIT_SCALE_BYTES,
      maxScale: C.COMMIT_MAX_SCALE,
      ...commitTiming
    }
    this.cache = new DocCache({
      load: async (spaceId, noteId) => {
        const doc = await reader.loadNoteDoc(this._getSpace(spaceId).view, noteId)
        if (!doc) return null
        try {
          return b4a.from(Y.encodeStateAsUpdate(doc))
        } finally {
          doc.destroy()
        }
      }
    })
    this.now = typeof now === 'function' ? now : Date.now // injectable clock (tests)
    this._lastSnap = new Map() // spaceId+noteId -> ts of the newest snapshot this device knows of
    this._excerptJobs = new Map() // spaceId+noteId -> background excerpt refresh state
    this._textQueues = new Map() // spaceId+noteId -> tail of the serialized updateText chain
    this._dailyQueue = Promise.resolve()
    this.secretsCodec = secretsCodec // optional OS-keystore codec for secrets/identity.json (desktop)
    this.backupOptions = backupOptions
    this._backup = null
    this.storageDir = storageDir
    this.bootstrap = bootstrap
    this.platform = platform || 'unknown'
    this.seedAttachments = seedAttachments === 'all' ? 'all' : 'none'
    this.maxBlobBytes = typeof maxBlobBytes === 'number' && maxBlobBytes > 0 ? maxBlobBytes : null // server: do not download blobs above this size
    this.codeFindTimeoutMs = codeFindTimeoutMs || CODE_FIND_TIMEOUT_MS
    this.codeFindRefreshMs = codeFindRefreshMs || CODE_FIND_REFRESH_MS
    this.codeApprovalTimeoutMs = codeApprovalTimeoutMs || CODE_APPROVAL_TIMEOUT_MS
    this.joinPairTimeoutMs = joinPairTimeoutMs || JOIN_PAIR_TIMEOUT_MS
    this.joinWritableTimeoutMs = joinWritableTimeoutMs || JOIN_WRITABLE_TIMEOUT_MS
    this.linkTtlMs = linkTtlMs || LINK_TTL_MS
    this.linkMaxHellos = linkMaxHellos || CODE_LINK_MAX_HELLOS
    this.logger = createLogger()
    this.log = this.logger.log
    this.registry = new Registry(storageDir, this.log)
    this.spaces = new Map() // spaceId -> Space
    this._seeders = new Map() // spaceId -> seeding state (only when seedAttachments === 'all')
    this.removalPollMs = removalPollMs
    this._removing = new Map() // spaceId -> Space left or deleted but not purged yet (hidden from the UI)
    this._removalTimer = null
    this._removalBusy = false
    this.conns = new Set()
    this.wakeup = null // shared Autobase wakeup protocol, one per open (see _onConnection)
    this.links = new Map() // linkId -> link
    this.store = null
    this.swarm = null
    this.pairing = null
    this.scheduler = null
    this._join = null
    this.identity = null // { publicKey, secretKey } ed25519
    this.account = new AccountManager(this)
    this.versions = new Versions(this, { appVersion, enabled: versionChannel })
    this.releaseKeys = releaseKeys.slice()
    this.opened = false
    this.opening = false
    this.suspended = false
    this._pendingSuspend = false
    this._closed = false
  }

  async open() {
    if (this.opened || this.opening) return
    this.opening = true
    this._closed = false
    try {
      this.registry.ensureDirs()
      this.registry.loadRegistry()
      this._loadIdentity()
      this.account.load()
      this.versions.load()

      this.store = new Corestore(path.join(this.storageDir, 'corestore'))
      this.wakeup = new ProtomuxWakeup()
      await this.store.ready()

      const swarmOpts = { keyPair: await this.store.createKeyPair('hyperswarm') }
      if (this.bootstrap !== undefined) swarmOpts.bootstrap = this.bootstrap
      this.swarm = new Hyperswarm(swarmOpts)
      this.swarm.on('connection', (conn) => this._onConnection(conn))
      this._startSyncSearch()
      const dht = this.swarm.dht
      let online = dht.online
      dht.on('network-update', () => {
        if (this._closed || online === dht.online) return
        online = dht.online
        if (online) this._startSyncSearch()
        else for (const space of this.spaces.values()) this._scheduleSyncChanged(space)
      })
      this.pairing = new BlindPairing(this.swarm, { poll: 5000 })
      this.scheduler = new SyncScheduler({ core: this, log: this.log })

      for (const entry of this.registry.entries()) {
        try {
          const space = await this._openSpace(entry)
          if (entry.pendingRemoval) await this._hold(space, entry.pendingRemoval)
        } catch (err) {
          this.log('warn', 'open-space-failed', { localId: entry.localId.slice(0, 8), message: err.message })
        }
      }

      this.opened = true
      await this.account.start()
      for (const space of this.spaces.values()) this._checkRemovedSpace(space)
      if (this._pendingSuspend) this.suspend().catch(() => {})
      // Git backup: resume scheduling on desktop when this device is the backup device
      if (this.platform === 'windows' || this.platform === 'linux') {
        try {
          this.backup.autostart().catch(() => {})
        } catch {
          // Core startup continues if optional backup scheduling fails.
        }
      }
    } catch (err) {
      this.log('error', 'spaces-open-failed', { message: err.message })
      try {
        await this._teardown()
      } catch {
        // Preserve the open failure even if teardown also fails.
      }
      throw err
    } finally {
      this.opening = false
    }
  }

  async close() {
    await this._teardown()
  }

  async _teardown() {
    await this._flushPending(true)
    this.opened = false
    this._closed = true
    this._pendingSuspend = false
    this.suspended = false
    if (this._changeTimers) {
      for (const timer of this._changeTimers.values()) clearTimeout(timer)
      this._changeTimers.clear()
    }
    if (this._seeders) {
      for (const st of this._seeders.values()) this._stopSeeder(st)
      this._seeders.clear()
    }
    await this._cancelJoin('close')
    if (this._removalTimer) {
      clearInterval(this._removalTimer)
      this._removalTimer = null
    }
    await Promise.allSettled([...this._removing.values()].map((space) => space._finishingRemoval))
    this.account.stop()
    await this.versions.stop()
    if (this._backup) {
      const backup = this._backup
      this._backup = null
      try {
        await backup.stop()
      } catch {
        // Backup shutdown may be incomplete while core teardown continues.
      }
    }
    if (this.scheduler) {
      this.scheduler.destroy()
      this.scheduler = null
    }
    for (const link of this.links.values()) {
      if (!link.done) {
        try {
          this._endLink(link.linkId, 'cancelled')
        } catch (err) {
          this.log('warn', 'link-end-error', { message: err.message })
        }
      }
    }
    // Close spaces before pairing/swarm: Space.close() waits for tracked
    // background tasks (e.g. a pending _maybeAddPairingMemberInner) which may
    // still call pairing.addMember. Destroying the swarm first would make that
    // throw "Swarm destroyed" and crash the process.
    const spaces = [...this.spaces.values(), ...this._removing.values()]
    clearTimeout(this._syncSearchTimer)
    this.spaces.clear()
    this._removing.clear()
    for (const space of spaces) {
      this._stopPresence(space)
      await this._stopLive(space)
      try {
        await space.close()
      } catch {
        // Space resources can remain open after teardown moves on.
      }
    }
    if (this.pairing) {
      for (const space of spaces) {
        if (space.member) {
          try {
            await space.member.close()
          } catch {
            // Pairing shutdown below still attempts to close active members.
          }
        }
      }
      try {
        await this.pairing.close()
      } catch {
        // A failed close may leave pairing resources open.
      }
    }
    if (this.swarm) {
      try {
        await this.swarm.destroy()
      } catch {
        // A failed destroy may leave swarm connections open.
      }
    }
    if (this.wakeup) {
      try {
        this.wakeup.destroy()
      } catch (err) {
        this.log('warn', 'wakeup-destroy-error', { message: err.message })
      }
      this.wakeup = null
    }
    if (this.store) {
      try {
        await this.store.close()
      } catch {
        // A failed close may leave storage resources open.
      }
    }
    this.store = null
    this.swarm = null
    this.pairing = null
    this.cache.clear()
  }

  // Suspend / resume (app backgrounded, desktop 'Pause sync', power events).
  // Idempotent; safe before open() finishes (applied once open completes) and
  // after close() (no-op). Order mirrors the v1 engine.
  async suspend() {
    if (this._closed) return
    if (!this.opened) {
      if (this.opening) this._pendingSuspend = true
      return
    }
    this._pendingSuspend = false
    if (this.suspended) return
    await this._flushPending(true)
    this.suspended = true
    for (const space of this.spaces.values()) this._scheduleSyncChanged(space)
    for (const link of this.links.values()) {
      if (!link.done) {
        try {
          this._endLink(link.linkId, 'cancelled')
        } catch (err) {
          this.log('warn', 'link-end-error', { message: err.message })
        }
      }
    }
    if (this.pairing)
      await this.pairing.suspend().catch((err) => this.log('warn', 'pairing-suspend-error', { message: err.message }))
    if (this.swarm)
      await this.swarm.suspend().catch((err) => this.log('warn', 'swarm-suspend-error', { message: err.message }))
    if (this.store)
      await this.store.suspend().catch((err) => this.log('warn', 'store-suspend-error', { message: err.message }))
  }

  async resume() {
    this._pendingSuspend = false
    if (this._closed || !this.suspended) return
    try {
      if (this.store) await this.store.resume()
    } catch (err) {
      this.log('warn', 'store-resume-error', { message: err.message })
    }
    try {
      if (this.swarm) await this.swarm.resume()
    } catch (err) {
      this.log('warn', 'swarm-resume-error', { message: err.message })
    }
    try {
      if (this.pairing) await this.pairing.resume()
    } catch (err) {
      this.log('warn', 'pairing-resume-error', { message: err.message })
    }
    this.suspended = false
    this._startSyncSearch()
    if (this.scheduler) this.scheduler.trigger('resume')
    this.account.refresh()
    for (const space of this.spaces.values()) {
      if (space.base)
        space.base.update().catch((err) => this.log('warn', 'base-update-error', { message: err.message }))
    }

    await new Promise((resolve) => setTimeout(resolve, 500))
    if (this._closed || this.suspended) return
    for (const space of this.spaces.values()) {
      if (space.discovery) {
        space.discovery
          .refresh({ client: true, server: true })
          .catch((err) => this.log('warn', 'resume-refresh-error', { message: err.message }))
      }
    }
  }

  _onConnection(conn) {
    conn.on('error', () => {})
    if (this.account.isBlocked(conn)) {
      // A removed device asked to erase itself gets one signed notice and nothing else.
      const target = this.account.eraseTargetFor(conn)
      if (target) this.account.sendEraseNotice(conn, target)
      else {
        try {
          conn.destroy()
        } catch {
          // The blocked connection receives no replication even if destroy fails.
        }
      }
      return
    }
    try {
      this.store.replicate(conn)
    } catch {
      // A failed attachment can leave the peer connected without replication.
    }
    // Autobase's wakeup protocol tells peers which writers have new blocks. Without it a
    // device only finds writers named in the indexed state, so it misses writes that are
    // not indexed yet (for example while the other indexers are offline).
    try {
      if (this.wakeup) this.wakeup.addStream(conn)
    } catch (err) {
      this.log('warn', 'attach-wakeup-error', { message: err.message })
    }
    this.conns.add(conn)
    conn.once('close', () => {
      this.conns.delete(conn)
    })
    try {
      this.account.attach(conn)
    } catch (err) {
      this.log('warn', 'attach-account-channel-error', { message: err.message })
    }
    try {
      this.account.attachErase(conn)
    } catch (err) {
      this.log('warn', 'attach-erase-channel-error', { message: err.message })
    }
    try {
      this.versions.attach(conn)
    } catch (err) {
      this.log('warn', 'attach-version-channel-error', { message: err.message })
    }
    for (const space of this.spaces.values()) {
      this._attachPresence(space, conn)
      if (space.live) space.live.attach(conn)
    }
    try {
      this._attachCodeChannels(conn)
    } catch (err) {
      this.log('warn', 'attach-code-channels-error', { message: err.message })
    }
  }

  // Person identity: Ed25519 key pair, generated on first run and persisted in
  // a secret file (mode 0600).
  _loadIdentity() {
    const file = path.join(this.storageDir, 'secrets', 'identity.json')
    // Throws KEYSTORE_UNAVAILABLE rather than ever replacing an identity we cannot read.
    const kp = loadIdentity(file, this.secretsCodec, this.log)
    if (kp) {
      this.identity = kp
    } else {
      this.identity = crypto.keyPair()
      saveIdentity(file, this.identity, this.secretsCodec)
    }
  }

  _deviceMeta() {
    const meta = {}
    if (/^[a-z0-9-]{1,20}$/.test(this.platform)) meta.platform = this.platform
    if (this.swarm) meta.net = hex(this.swarm.keyPair.publicKey)
    return meta
  }

  get personId() {
    return this.identity ? hex(this.identity.publicKey) : ''
  }

  _defaultDeviceLabel() {
    if (this.account && this.account.deviceLabel) return this.account.deviceLabel
    if (this.platform === 'server') return 'Always-on server'
    if (this.platform === 'windows') return 'Windows PC'
    if (this.platform === 'android') return 'Android phone'
    return 'Unknown device'
  }

  async _openSpace(entry) {
    const ns = this.store.namespace('sp-' + entry.localId)
    const blobsNs = this.store.namespace('sp-' + entry.localId + '-blobs')
    const secret = this.registry.loadSecret(entry.localId)
    const space = new Space({
      store: ns,
      blobsStore: blobsNs,
      key: entry.key,
      encryptionKey: secret && secret.encryptionKey ? secret.encryptionKey : null,
      localId: entry.localId,
      log: this.log,
      now: this.now,
      wakeup: this.wakeup
    })
    await space.open()
    space._registryEntry = entry
    // A pending leave must retain its delivery requirement across restart.
    // Journal startup yields after registration; automatic membership cleanup
    // must not replace that marker with an immediate local-only purge.
    if (entry.pendingRemoval) space._retiring = true
    space.on('update', () => {
      this._maybeAddPairingMember(space)
    })
    this._joinDiscovery(space)
    this._registerSpace(space)
    await space.syncReady
    this._maybeAddPairingMember(space)
    return space
  }

  _registerSpace(space) {
    if (this._closed) {
      // A late open (e.g. a join finishing while close() runs) must not outlive the store.
      space.close().catch(() => {})
      return
    }
    this.spaces.set(space.id, space)
    this.versions.refresh()
    // Keep delivery evidence after a removed peer closes and purges its copy.
    space._deliveredLengths = new Map()
    space.base.local.on('peer-remove', (peer) => {
      const net = hex(peer.stream.remotePublicKey)
      space._deliveredLengths.set(net, Math.max(space._deliveredLengths.get(net) || 0, peer.remoteLength))
    })
    this._watchSync(space)
    this._startPresence(space)
    if (this.liveSync) this._startLive(space)
    if (this.opened) this.emit('event', 'spaces.changed', {})
    // space.changed: the view changed (local or remote write); debounced per space.
    space.on('update', () => {
      this._invalidateBacklinks(space)
      this._scheduleSpaceChanged(space)
      this._scheduleSyncChanged(space)
      this.account.scheduleReconcile()
      this.versions.refresh()
      this._checkRemovedSpace(space)
    })
    this._checkRemovedSpace(space)
    this.account.scheduleReconcile()
    // note.remoteUpdate: a Yjs delta for a note written by another device.
    space.on('remote-note-update', ({ noteId, update, z }) => {
      if (!this.opened) return
      let b64 = update
      if (z) {
        try {
          b64 = b4a.toString(inflateCapped(b4a.from(update, 'base64'), MAX_NOTE_UPDATE_INFLATED), 'base64')
        } catch (err) {
          // corrupt or over-cap: drop the event; never log note content
          this.log('warn', 'remote-note-update-dropped', { code: err && err.code ? err.code : 'CORRUPT' })
          return
        }
      }
      if (this.liveSync && this.cache.has(space.id, noteId)) {
        space.track(this._receiveEdit(space, noteId, b4a.from(b64, 'base64'))).catch(() => {})
      } else this.emit('event', 'note.remoteUpdate', { spaceId: space.id, noteId, update: b64 })
    })
    if (this.seedAttachments === 'all') this._startSeeder(space)
  }

  devicesVersions() {
    return this.versions.list()
  }

  async updatesVerifyFile({ path: file, manifest, sig, platform }) {
    const verified = verifyManifest(manifest, sig, this.releaseKeys)
    const artifact = pickArtifact(verified, platform)
    if (artifact === null) throw new PeerNotesError('UPDATE_UNVERIFIED', 'The update could not be verified')
    await verifyFile(file, artifact)
    return { ok: true, version: verified.version }
  }

  // Live-cursor presence: an ephemeral encrypted channel per space, forwarded to
  // clients as the 'presence.update' event. Never persisted.
  _startPresence(space) {
    if (space.presence || !space.encryptionKeyHex) return
    try {
      space.presence = new Presence({
        discoveryKey: space.discoveryKey,
        encryptionKey: b4a.from(space.encryptionKeyHex, 'hex'),
        log: this.log
      })
    } catch (err) {
      this.log('warn', 'presence-start-error', { message: err.message })
      return
    }
    space.presence.on('update', ({ noteId, update }) => {
      if (!this.opened || this.spaces.get(space.id) !== space) return
      this.emit('event', 'presence.update', { spaceId: space.id, noteId, update })
    })
    for (const conn of this.conns) this._attachPresence(space, conn)
  }

  _attachPresence(space, conn) {
    if (!space.presence) return
    try {
      space.presence.attach(conn)
    } catch (err) {
      this.log('warn', 'attach-presence-error', { message: err.message })
    }
  }

  _stopPresence(space) {
    if (!space.presence) return
    try {
      space.presence.destroy()
    } catch {
      // A failed destroy can leave presence channels open.
    }
    space.presence = null
  }

  _startLive(space) {
    space.openNotes = new Map()
    space.inkViewers = new Map()
    space.pendingNotes = new Map()
    space._beforeClose = async () => {
      if (!space.live) return
      await this._flushSpacePending(space, true)
      await this._stopLive(space)
    }
    const manifests = new Map()
    space.live = new Live({
      discoveryKey: space.discoveryKey,
      encryptionKey: b4a.from(space.encryptionKeyHex, 'hex'),
      signer: { writerKey: space.base.local.key, ...space.base.local.keyPair },
      authorize: async (writer, publicKey) => {
        const signerHex = hex(publicKey)
        if (!manifests.has(writer)) {
          const template = space.base.local.manifest
          const manifest = { ...template, signers: [{ ...template.signers[0], publicKey }] }
          if (hex(Hypercore.key(manifest)) !== writer) return false
          manifests.set(writer, signerHex)
        }
        if (manifests.get(writer) !== signerHex) return false
        // Membership is deliberately never cached: demotions apply immediately.
        const device = await reader.getDevice(space.view, writer)
        if (!device || device.status !== 'active') return false
        const person = await reader.getPerson(space.view, device.person)
        return !!person && person.status === 'active' && (person.role === 'admin' || person.role === 'editor')
      },
      log: this.log
    })
    space.live.on('edit', ({ noteId, update }) => {
      if (!space.openNotes.has(noteId) || space.closing || this._closed) return
      space.track(this._receiveEdit(space, noteId, update)).catch(() => {})
    })
    space.live.on('preview', ({ noteId, writer, line }) => {
      if (!space.inkViewers.has(noteId) || space.closing || this._closed) return
      this.emit('event', 'ink.preview', { spaceId: space.id, noteId, writer, line })
    })
    for (const conn of this.conns) space.live.attach(conn)
    space.on('membership-change', () => {
      if (space._membershipTimer || space.closing || this._closed) return
      space._membershipTimer = setTimeout(() => {
        space._membershipTimer = null
        this.cache.dropSpace(space.id)
        for (const [noteId, count] of space.openNotes) {
          for (let i = 0; i < count; i++) this.cache.pin(space.id, noteId)
        }
        const reapplies = []
        for (const noteId of space.pendingNotes.keys()) {
          this.cache.pin(space.id, noteId)
          reapplies.push(
            this._queueNote(space.id, noteId, async () => {
              const pending = space.pendingNotes.get(noteId)
              if (!pending) return
              for (const edit of pending.edits) await this.cache.apply(space.id, noteId, edit.buf, 'replay')
            })
          )
        }
        space
          .track(
            Promise.all(reapplies).then(() => {
              if (space.closing || this._closed || !space.live) return
              reader.dropBacklinksCache(space.id)
              this.emit('event', 'note.reload', { spaceId: space.id })
            })
          )
          .catch((err) => this.log('warn', 'note-cache-replay-failed', { code: err.code || 'INTERNAL' }))
      }, 50)
    })
    space.journal = new Journal({ dir: path.join(this.storageDir, 'journal'), name: space.localId, log: this.log })
    space._journalOpening = true
    space.syncReady = (async () => {
      let records
      try {
        records = await space.journal.open()
      } catch {
        space.journalFailed = true
        this.log('warn', 'journal-unavailable', {})
        return
      }
      for (const record of records) {
        const buf = b4a.from(record.update, 'base64')
        try {
          Y.decodeUpdate(buf)
        } catch {
          this.log('warn', 'journal-record-skipped', { reason: 'invalid-update' })
          continue
        }
        const pending = this._pendingNote(space, record.noteId)
        pending.edits.push({ seq: record.seq, buf, bytes: buf.length, ready: Promise.resolve() })
        pending.bytes += buf.length
      }
      try {
        await this._replayPending(space)
      } catch {
        // Keep the ready gate usable after a transient durable-write failure.
        // The commit retry timer retains the records; new writes retry replay
        // first rather than overtaking those records.
        space._replayBlocked = true
      }
    })().finally(() => {
      space._journalOpening = false
      this._scheduleSyncChanged(space)
    })
    space.on('update', () => {
      if (space._replayBlocked && !space.closing && !this._closed) {
        space.track(space.syncReady.then(() => this._replayPending(space))).catch(() => {})
      }
    })
  }

  async _receiveEdit(space, noteId, buf) {
    try {
      const update = await this.cache.apply(space.id, noteId, buf, 'remote')
      this._invalidateBacklinks(space)
      if (update && !space.closing && !this._closed)
        this.emit('event', 'note.remoteUpdate', { spaceId: space.id, noteId, update: b4a.toString(update, 'base64') })
    } catch {
      this.log('warn', 'remote-note-update-dropped', {})
    }
  }

  async _replayPending(space) {
    if (space._replaying) return space._replaying
    const run = (async () => {
      if (!space.pendingNotes.size) {
        space._replayBlocked = false
        return
      }
      try {
        await this._requireLiveEditor(space)
      } catch {
        space._replayBlocked = true
        this.log('warn', 'journal-replay-read-only', {})
        return
      }
      space._replayBlocked = false
      for (const noteId of space.pendingNotes.keys()) {
        await this._queueNote(space.id, noteId, async () => {
          for (const edit of space.pendingNotes.get(noteId).edits)
            await this.cache.apply(space.id, noteId, edit.buf, 'replay')
          await this._commitNote(space, noteId)
        })
      }
    })()
    space._replaying = run
    try {
      await run
    } catch (err) {
      space._replayBlocked = true
      throw err
    } finally {
      space._replaying = null
    }
  }

  _queueNote(spaceId, noteId, operation) {
    const key = spaceId + noteId
    const run = (this._textQueues.get(key) || Promise.resolve()).then(operation)
    const tail = run.catch(() => {})
    this._textQueues.set(key, tail)
    tail.then(() => {
      if (this._textQueues.get(key) === tail) this._textQueues.delete(key)
    })
    return run
  }

  async _readyForWrites(space) {
    await space.syncReady
    if (space._replayBlocked) {
      await this._requireLiveEditor(space)
      await this._replayPending(space)
    }
  }

  _pendingNote(space, noteId) {
    let pending = space.pendingNotes.get(noteId)
    if (!pending) {
      pending = { edits: [], bytes: 0, first: Date.now(), last: Date.now(), timer: null, backoff: 0 }
      space.pendingNotes.set(noteId, pending)
      this.cache.pin(space.id, noteId)
    }
    return pending
  }

  _scheduleCommit(space, noteId, pending) {
    clearTimeout(pending.timer)
    if (space.closing || this._closed) return
    const now = Date.now()
    const { idleMs, maxPendingMs, maxPendingBytes, scaleBytes, maxScale } = this.commitTiming
    // Live peers already have the keystrokes; fewer commits of a big note write fewer snapshots.
    const scale = Math.min(maxScale, Math.max(1, this.cache.size(space.id, noteId) / scaleBytes))
    const delay =
      pending.backoff ||
      (pending.bytes >= maxPendingBytes
        ? 0
        : Math.max(0, Math.min(pending.last + idleMs * scale, pending.first + maxPendingMs * scale) - now))
    pending.timer = setTimeout(() => {
      pending.timer = null
      this.commitNote(space, noteId).catch(() => {})
    }, delay)
  }

  async commitNote(space, noteId) {
    if (!space.pendingNotes) return
    await space.syncReady
    return this._queueNote(space.id, noteId, () => this._commitNote(space, noteId))
  }

  async _commitNote(space, noteId) {
    const pending = space.pendingNotes && space.pendingNotes.get(noteId)
    if (!pending || !pending.edits.length) return
    clearTimeout(pending.timer)
    pending.timer = null
    const edits = pending.edits.splice(0)
    pending.bytes = 0
    try {
      // A commit holds the note queue. Start an outstanding group now so the
      // next live edit doesn't have to wait for the journal timer as well.
      if (edits.some((edit) => edit.seq === null)) space.journal.flushPending()
      await Promise.all(edits.map((edit) => edit.ready))
      await this._requireLiveEditor(space)
      const [first, ...rest] = mergeEditorUpdates(edits.map((edit) => edit.buf))
      const preText = await reader.getNoteText(space.view, noteId)
      await this._snapshotBefore(space, noteId, { text: preText })
      const payload = (buf) => ({ noteId, update: b4a.toString(buf, 'base64') })
      const followUps = rest.map((buf) => ({ type: 'note.update', payload: payload(buf) }))
      await space.write('note.update', payload(first), 0, { followUps })
    } catch (err) {
      pending.edits.unshift(...edits)
      pending.bytes += edits.reduce((n, edit) => n + edit.bytes, 0)
      pending.backoff = Math.min(30000, pending.backoff ? pending.backoff * 2 : 1000)
      this.log('warn', 'note-commit-failed', { code: err.code || 'INTERNAL' })
      this._scheduleCommit(space, noteId, pending)
      throw err
    }
    // A journal failure is permanent. The durable append already succeeded, so
    // do not requeue it if cleanup fails; all later edits bypass the journal.
    if (!space.journalFailed) {
      try {
        await space.journal.drop(edits.map((edit) => edit.seq).filter(Boolean))
      } catch {
        space.journalFailed = true
        this.log('warn', 'journal-unavailable', {})
      }
    }
    try {
      for (const edit of edits) await this.cache.apply(space.id, noteId, edit.buf, 'local')
      await this._setExcerpt(space, noteId, await this.cache.text(space.id, noteId))
    } catch {
      this.log('warn', 'excerpt-failed', {})
    }
    space.pendingNotes.delete(noteId)
    if (!space.pendingNotes.size) space._replayBlocked = false
    this.cache.unpin(space.id, noteId)
    this._invalidateBacklinks(space)
  }

  async _flushPending(bestEffort = false) {
    if (!this.liveSync) return
    await Promise.all([...this._textQueues.values()])
    for (const space of this.spaces.values()) await this._flushSpacePending(space, bestEffort)
  }

  async _flushSpacePending(space, bestEffort = false) {
    if (!space.pendingNotes) return
    await space.syncReady
    const prefix = space.id
    await Promise.all([...this._textQueues].filter(([key]) => key.startsWith(prefix)).map(([, tail]) => tail))
    for (const noteId of space.pendingNotes.keys()) {
      try {
        await this.commitNote(space, noteId)
      } catch (err) {
        if (!bestEffort) throw err
        this.log('warn', 'note-commit-deferred', { code: err.code || 'INTERNAL' })
      }
    }
  }

  async _stopLive(space) {
    if (!space.live) return
    clearTimeout(space._membershipTimer)
    for (const pending of space.pendingNotes.values()) clearTimeout(pending.timer)
    space.live.destroy()
    await space.syncReady
    try {
      await space.journal.close()
    } catch {
      this.log('warn', 'journal-close-failed', {})
    }
    this.cache.dropSpace(space.id)
    space.live = null
  }

  async _requireLiveEditor(space) {
    if (space.interrupted) throw new PeerNotesError('UPDATE_REQUIRED', 'Update required')
    const device = await space._myDevice()
    if (device && device.status === 'removed') throw new PeerNotesError('REMOVED', 'Removed from space')
    const person = device && (await reader.getPerson(space.view, device.person))
    if (person && person.status === 'removed') throw new PeerNotesError('REMOVED', 'Removed from space')
    if (!space.writable || !device || !person || !['admin', 'editor'].includes(person.role))
      throw new PeerNotesError('NOT_WRITABLE', 'This space is read-only for you')
  }

  _validateNoteParams(params) {
    validateParams('notes.get', params)
  }

  async notesOpen(params) {
    this._validateNoteParams(params)
    const { spaceId, noteId } = params
    const space = this._getSpace(spaceId)
    if (!this.liveSync || !space.live) return {}
    await space.syncReady
    if (!space.live) return {}
    const count = space.openNotes.get(noteId) || 0
    if (!count && space.openNotes.size >= 64) throw new PeerNotesError('INVALID_INPUT', 'Too many open notes')
    this.cache.pin(spaceId, noteId)
    space.openNotes.set(noteId, count + 1)
    space.live.setOpenNotes([...space.openNotes.keys()])
    if (params.inkPreview === true) {
      space.inkViewers.set(noteId, (space.inkViewers.get(noteId) || 0) + 1)
      space.live.setPreviewNotes([...space.inkViewers.keys()])
    }
    return {}
  }

  async notesClose(params) {
    this._validateNoteParams(params)
    const { spaceId, noteId } = params
    const space = this._getSpace(spaceId)
    if (!this.liveSync || !space.live) return {}
    try {
      await this.commitNote(space, noteId)
    } catch (err) {
      this.log('warn', 'note-commit-deferred', { code: err.code || 'INTERNAL' })
    }
    if (!space.live) return {}
    const count = space.openNotes.get(noteId) || 0
    if (count > 1) space.openNotes.set(noteId, count - 1)
    else space.openNotes.delete(noteId)
    if ((params.inkPreview === true || count <= 1) && space.inkViewers.has(noteId)) {
      const viewers = space.inkViewers.get(noteId)
      if (viewers > 1 && count > 1) space.inkViewers.set(noteId, viewers - 1)
      else space.inkViewers.delete(noteId)
      space.live.setPreviewNotes([...space.inkViewers.keys()])
    }
    this.cache.unpin(spaceId, noteId)
    space.live.setOpenNotes([...space.openNotes.keys()])
    return {}
  }

  async notesDiff(params) {
    this._validateNoteParams(params)
    const { spaceId, noteId, stateVector } = params
    const space = this._getSpace(spaceId)
    if (typeof stateVector !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(stateVector) || stateVector.length > 200000)
      throw new PeerNotesError('INVALID_INPUT', 'stateVector is invalid')
    await space.syncReady
    if (!this.liveSync) this.cache.drop(spaceId, noteId)
    return { update: b4a.toString(await this.cache.diff(spaceId, noteId, b4a.from(stateVector, 'base64')), 'base64') }
  }

  async presencePublish({ spaceId, noteId, update }) {
    if (typeof update !== 'string' || b4a.byteLength(update, 'base64') > Presence.MAX_UPDATE_BYTES) {
      throw new PeerNotesError('INVALID_INPUT', 'update is invalid')
    }
    const space = this._getSpace(spaceId)
    if (space.presence) space.presence.publish(noteId, update)
    return {}
  }

  _scheduleSpaceChanged(space) {
    if (this._closed || !this.opened || this.spaces.get(space.id) !== space) return
    if (!this._changeTimers) this._changeTimers = new Map()
    if (this._changeTimers.has(space.id)) return
    const timer = setTimeout(() => {
      this._changeTimers.delete(space.id)
      if (this._closed || !this.opened) return
      this.emit('event', 'space.changed', { spaceId: space.id })
    }, SPACE_CHANGED_DEBOUNCE_MS)
    this._changeTimers.set(space.id, timer)
  }

  // ---- Attachment seeding (server devices) ----

  _startSeeder(space) {
    const st = {
      have: new Set(),
      locations: new Map(),
      total: 0,
      timer: null,
      stopped: false,
      running: false,
      failures: 0
    }
    this._seeders.set(space.id, st)
    space.on('update', () => this._scheduleSeed(space))
    this._scheduleSeed(space)
  }

  _scheduleSeed(space) {
    const st = this._seeders.get(space.id)
    if (!st || st.stopped || this._closed) return
    if (st.timer) return // a pass or retry is already scheduled
    st.timer = setTimeout(() => {
      st.timer = null
      this._seedPass(space, st)
    }, SEED_DEBOUNCE_MS)
  }

  _stopSeeder(st) {
    st.stopped = true
    if (st.timer) {
      clearTimeout(st.timer)
      st.timer = null
    }
  }

  _seedPass(space, st) {
    if (st.stopped || this._closed || space.closing) return
    if (st.running) return
    st.running = true
    const p = (async () => {
      let remaining = []
      try {
        const atts = (await reader.listAttachments(space.view)).filter((a) => !a.deleted)
        for (const att of atts) {
          const location = att.blobsKey + ':' + att.blob
          if (st.locations.get(att.hash) !== location) st.have.delete(att.hash)
          st.locations.set(att.hash, location)
        }
        st.total = atts.length
        const pending = atts.filter((a) => !st.have.has(a.hash) && withinBlobCap(a.size, this.maxBlobBytes))
        await this._seedDrain(space, st, pending)
        remaining = (await reader.listAttachments(space.view)).filter(
          (a) => !a.deleted && !st.have.has(a.hash) && withinBlobCap(a.size, this.maxBlobBytes)
        )
        st.total = Math.max(st.total, (await reader.listAttachments(space.view)).filter((a) => !a.deleted).length)
      } catch (err) {
        this.log('warn', 'seed-attachments-error', { message: err.message })
      }
      if (st.stopped || this._closed || space.closing) return
      if (remaining.length > 0) {
        const delay = Math.min(SEED_BACKOFF_BASE * Math.pow(2, st.failures), SEED_BACKOFF_MAX)
        st.failures++
        st.timer = setTimeout(() => {
          st.timer = null
          this._seedPass(space, st)
        }, delay)
      } else {
        st.failures = 0
      }
    })()
    space.track(p)
    p.finally(() => {
      st.running = false
    }).catch(() => {})
  }

  async _seedDrain(space, st, pending) {
    const queue = [...pending]
    const concurrency = Math.max(1, Math.min(SEED_CONCURRENCY, queue.length))
    const workers = []
    for (let i = 0; i < concurrency; i++) workers.push(this._seedWorker(space, st, queue))
    await Promise.all(workers)
  }

  async _seedWorker(space, st, queue) {
    while (!st.stopped && !this._closed && !space.closing) {
      const att = queue.shift()
      if (!att) return
      if (att.deleted || st.have.has(att.hash)) continue
      try {
        // A blob in this device's own core is already fully local.
        if (!att.blobsKey || att.blobsKey === space.blobsKey) {
          st.have.add(att.hash)
          continue
        }
        const bytes = await space.attachmentBytes(att, { timeout: SEED_TIMEOUT_MS })
        if (bytes) st.have.add(att.hash)
      } catch {
        // leave unseeded; the backoff pass retries
      }
    }
  }

  _getSpace(spaceId) {
    const space = this.spaces.get(spaceId)
    if (!space) throw new PeerNotesError('NOT_FOUND', 'Space not found')
    return space
  }

  _invalidateBacklinks(space) {
    reader.invalidateBacklinksCache(space.id)
  }

  // Join the space's discovery key so replication has its own connection
  // (independent of the transient blind-pairing connection). Mirrors v1.
  _joinDiscovery(space) {
    if (!space.discovery && this.swarm) {
      space.discovery = this.swarm.join(space.discoveryKey, { client: true, server: true })
    }
  }

  // ---- Sharing: blind-pairing invites + join ----

  _createInviteRecord(space, role, ttlMs, { account = false } = {}) {
    const now = Date.now()
    const { id, invite, publicKey } = BlindPairing.createInvite(space.base.key)
    const rec = {
      inviteId: hex(id),
      publicKey: hex(publicKey),
      role,
      createdAt: now,
      expires: now + ttlMs,
      usedBy: null,
      revoked: false,
      ...(account ? { account: true } : {})
    }
    // Keep pending pairings and records that have not been expired for a full TTL.
    const cutoff = now - INVITE_TTL_MS
    const list = this.registry
      .loadInvites(space.localId)
      .filter((i) => i.pendingPerson || this._inviteClaims?.has(i.inviteId) || !(i.expires < cutoff))
    list.push(rec)
    this.registry.saveInvites(space.localId, list)
    return { inviteId: rec.inviteId, inviteBytes: invite, rec }
  }

  async _assertShareable(space) {
    const meta = await reader.getMeta(space.view)
    if (meta && meta.kind === 'personal')
      throw new PeerNotesError('PERSONAL_SPACE', 'Your Personal space cannot be shared')
  }

  async createInvite({ spaceId, role }) {
    const space = this._getSpace(spaceId)
    await this._assertShareable(space)
    const r = role || 'editor'
    if (r !== 'admin' && r !== 'editor' && r !== 'viewer') throw new PeerNotesError('INVALID_INPUT', 'role is invalid')
    const myRole = await space.myRole()
    if (myRole !== 'admin') throw new PeerNotesError('NOT_ADMIN', 'Not an admin')
    if (!space.writable) throw new PeerNotesError('NOT_WRITABLE', 'Not writable')
    this._maybeAddPairingMember(space)
    const { inviteId, inviteBytes } = this._createInviteRecord(space, r, INVITE_TTL_MS)
    return { inviteId, invite: INVITE_PREFIX + z32.encode(inviteBytes), role: r, expires: Date.now() + INVITE_TTL_MS }
  }

  async invitesList({ spaceId }) {
    const space = this._getSpace(spaceId)
    const now = Date.now()
    return this.registry
      .loadInvites(space.localId)
      .map((rec) => ({
        inviteId: rec.inviteId,
        role: rec.role,
        createdAt: rec.createdAt,
        expires: rec.expires,
        status: rec.revoked ? 'revoked' : rec.usedBy ? 'used' : rec.expires < now ? 'expired' : 'active'
      }))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  async invitesRevoke({ spaceId, inviteId }) {
    const space = this._getSpace(spaceId)
    if ((await space.myRole()) !== 'admin') throw new PeerNotesError('NOT_ADMIN', 'Not an admin')
    const list = this.registry.loadInvites(space.localId)
    const rec = list.find((i) => i.inviteId === inviteId)
    if (rec && !rec.revoked) {
      rec.revoked = true
      this.registry.saveInvites(space.localId, list)
    }
    for (const link of this.links.values()) {
      if (link.spaceId === spaceId && link.inviteId === inviteId) this._endLink(link.linkId, 'revoked')
    }
    return {}
  }

  // Background view reads are tracked on the space so Space.close() can wait for
  // them: a view snapshot opened while the Autobase is closing throws a
  // TypeError inside hypercore that surfaces as an uncaught exception.
  _maybeAddPairingMember(space) {
    if (space.closing || this._closed) return Promise.resolve()
    return space.track(this._maybeAddPairingMemberInner(space))
  }

  async _maybeAddPairingMemberInner(space) {
    if (space._addingMember || !space.view || !this.pairing) return
    space._addingMember = true
    try {
      const device = await reader.getDevice(space.view, space.myWriter)
      const person = device && (await reader.getPerson(space.view, device.person))
      if (space.closing || this._closed || !this.pairing) return
      const admin =
        device && device.status === 'active' && person && person.status === 'active' && person.role === 'admin'
      if (!admin && space.member) {
        const member = space.member
        space.member = null
        await member.close()
      } else if (admin && !space.member) {
        space.member = this.pairing.addMember({
          discoveryKey: space.discoveryKey,
          onadd: (req) => this._onPairRequest(space, req)
        })
      }
    } catch (err) {
      this.log('warn', 'add-member-error', { message: err.message })
    } finally {
      space._addingMember = false
    }
  }

  _onPairRequest(space, request) {
    if (space.closing || this._closed) return Promise.resolve()
    return space.track(this._onPairRequestInner(space, request))
  }

  async _onPairRequestInner(space, request) {
    let claimed = false
    let inviteId = null
    let writerKey = null
    let personId = null
    let addedPerson = false
    let addedDevice = false
    try {
      const me = await reader.getDevice(space.view, space.myWriter)
      if (!me || me.status !== 'active' || (await space.myRole()) !== 'admin') return
      inviteId = hex(request.inviteId)
      const list = this.registry.loadInvites(space.localId)
      const rec = list.find((i) => i.inviteId === inviteId)
      if (!rec || rec.revoked || rec.expires < Date.now()) return
      const userData = request.open(b4a.from(rec.publicKey, 'hex'))
      if (rec.account === true) {
        // v1: signed by the account identity (the joiner got the seed);
        // v2: signed by the device key this device certified on approval
        const inviteIdBuf = b4a.from(rec.inviteId, 'hex')
        const okV1 =
          !!userData &&
          userData.byteLength === 128 &&
          !rec.certified &&
          hex(userData.subarray(0, 32)) === this.personId &&
          A.verifyPairProof(this.identity.publicKey, userData.subarray(64), inviteIdBuf, userData.subarray(32, 64))
        const okV2 =
          !!userData &&
          userData.byteLength === 160 &&
          !!rec.certified &&
          hex(userData.subarray(0, 32)) === this.personId &&
          hex(userData.subarray(32, 64)) === rec.certified.writer &&
          hex(userData.subarray(64, 96)) === rec.certified.deviceKey &&
          A.verifyPairProofV2(userData.subarray(64, 96), userData.subarray(96), inviteIdBuf, userData.subarray(32, 64))
        if (!okV1 && !okV2) {
          this.log('warn', 'pair-request-account-proof-failed', { spaceId: space.id })
          return
        }
      } else if (!userData || userData.byteLength !== 64) return
      personId = hex(userData.subarray(0, 32))
      writerKey = hex(userData.subarray(32, 64))
      // Claim synchronously before any further view reads.
      if (rec.usedBy && rec.usedBy !== writerKey) return
      const usedBefore = rec.usedBy
      if (!usedBefore) {
        claimed = true
        this._inviteClaims ||= new Map()
        this._inviteClaims.set(inviteId, request)
        rec.usedBy = writerKey
        this.registry.saveInvites(space.localId, list)
      }
      const meta = await reader.getMeta(space.view)
      if (rec.account !== true && meta && meta.kind === 'personal') throw new Error('Personal space is not shareable')
      const person = await reader.getPerson(space.view, personId)
      const device = await reader.getDevice(space.view, writerKey)
      if (device && (device.status !== 'active' || device.person !== personId))
        throw new Error('Writer cannot be reactivated or reassigned')
      // Removed writers cannot reuse a previously consumed invite, even after re-invitation.
      if (
        usedBefore &&
        (!device || device.status !== 'active' || device.person !== personId || !person || person.status !== 'active')
      )
        throw new Error('Removed or incomplete invite consumer')
      const pendingRetry = rec.pendingPerson === personId && rec.pendingWriter === writerKey && !device
      if (
        !pendingRetry &&
        shouldRejectExistingPerson({
          rec: { ...rec, usedBy: usedBefore },
          writerKey,
          personId,
          selfPersonId: this.personId,
          personActive: !!(person && person.status === 'active'),
          existingDevicePerson: device && device.status === 'active' ? device.person : null
        })
      )
        throw new Error('Person already active')
      if (!person || person.status !== 'active') {
        await space.write('member.add', { person: personId, role: rec.role, displayName: '' })
        addedPerson = true
      }
      if (!device) {
        await space.write('device.add', { person: personId, target: writerKey, label: '' })
        addedDevice = true
      }
      // Approval can race revocation or demotion while the writes are queued.
      if (!(await this._membership(space)).active || (await space.myRole()) !== 'admin')
        throw new Error('Not an active admin')
      const current = this.registry.loadInvites(space.localId).find((i) => i.inviteId === inviteId)
      if (!current || current.revoked || current.expires < Date.now()) throw new Error('Invite no longer authorized')
      request.confirm({ key: space.base.key, encryptionKey: space.base.encryptionKey })
      const latest = this.registry.loadInvites(space.localId)
      const completed = latest.find((i) => i.inviteId === inviteId)
      delete completed.pendingPerson
      delete completed.pendingWriter
      this.registry.saveInvites(space.localId, latest)
    } catch (err) {
      if (claimed) {
        const list = this.registry.loadInvites(space.localId)
        const rec = list.find((i) => i.inviteId === inviteId)
        if (rec && rec.usedBy === writerKey) {
          rec.usedBy = null
          if (addedPerson && !addedDevice) {
            rec.pendingPerson = personId
            rec.pendingWriter = writerKey
          }
          this.registry.saveInvites(space.localId, list)
        }
        // Compensate any completed writes; removed records remain as log history.
        try {
          if (addedDevice) await space.write('device.remove', { target: writerKey })
          if (addedPerson) await space.write('member.remove', { person: personId })
        } catch (rollbackErr) {
          this.log('warn', 'pair-rollback-error', { message: rollbackErr.message })
        }
      }
      this.log('warn', 'pair-request-error', { message: err.message })
    } finally {
      if (claimed && this._inviteClaims.get(inviteId) === request) this._inviteClaims.delete(inviteId)
    }
  }

  // Single-flight: concurrent calls with the same key share one join and its result;
  // a call with a different key while one is running is rejected as BUSY (the
  // `_join` state is only set after async setup, so it cannot guard that window).
  _singleFlightJoin(key, fn) {
    if (!this._joinFlights) this._joinFlights = new Map()
    const existing = this._joinFlights.get(key)
    if (existing) return existing
    if (this._joinFlights.size > 0 || this._join)
      return Promise.reject(new PeerNotesError('BUSY', 'Another join in progress'))
    const p = fn().finally(() => {
      if (this._joinFlights.get(key) === p) this._joinFlights.delete(key)
    })
    this._joinFlights.set(key, p)
    return p
  }

  joinSpace({ invite }) {
    const key = 'invite:' + String(invite || '').replace(/\s+/g, '')
    return this._singleFlightJoin(key, () => this._joinSpace({ invite }))
  }

  // accountProof: false | true (seed proof) | { deviceKeyPair } (device-key proof).
  // localId: a pre-created writer namespace (account links name their writer in the hello).
  async _joinSpace({ invite, accountProof = false, localId: presetLocalId = null }) {
    if (this._join) throw new PeerNotesError('BUSY', 'Another join in progress')

    let encoded = String(invite || '').replace(/\s+/g, '')
    if (encoded === '') throw new PeerNotesError('INVALID_INVITE', 'Invite is required')
    if (encoded.startsWith(INVITE_PREFIX)) encoded = encoded.slice(INVITE_PREFIX.length)
    let inviteBytes
    try {
      inviteBytes = z32.decode(encoded)
    } catch {
      throw new PeerNotesError('INVALID_INVITE', 'Invalid invite format')
    }
    if (!inviteBytes || inviteBytes.byteLength === 0) throw new PeerNotesError('INVALID_INVITE', 'Invalid invite')

    let inviteId
    if (accountProof) {
      // decodeInvite().id derives the same id as createInvite(), stored as rec.inviteId.
      try {
        inviteId = BlindPairing.decodeInvite(inviteBytes).id
      } catch {
        throw new PeerNotesError('INVALID_INVITE', 'Invalid account invite')
      }
    }

    const localId = presetLocalId || newId()
    const ns = this.store.namespace('sp-' + localId)
    const blobsNs = this.store.namespace('sp-' + localId + '-blobs')
    const core = require('autobase').getLocalCore(ns)
    await core.ready()
    const writerKey = core.key
    await core.close()

    const deviceProof = accountProof && typeof accountProof === 'object' ? accountProof.deviceKeyPair : null
    const userData = b4a.concat(
      deviceProof
        ? [
            this.identity.publicKey,
            writerKey,
            deviceProof.publicKey,
            A.signPairProofV2(deviceProof, inviteId, writerKey)
          ]
        : accountProof
          ? [this.identity.publicKey, writerKey, A.signPairProof(this.identity, inviteId, writerKey)]
          : [this.identity.publicKey, writerKey]
    )

    return new Promise((resolve, reject) => {
      const state = {
        candidate: null,
        timer: null,
        writableTimer: null,
        paired: false,
        done: false,
        finalizing: false,
        space: null,
        opening: null,
        onUpdate: null
      }
      this._join = state

      const cleanup = () => {
        if (state.timer) {
          clearTimeout(state.timer)
          state.timer = null
        }
        if (state.writableTimer) {
          clearTimeout(state.writableTimer)
          state.writableTimer = null
        }
        if (state.space && state.onUpdate) state.space.off('update', state.onUpdate)
        if (state.candidate) {
          state.candidate.close().catch(() => {})
          state.candidate = null
        }
        if (this._join === state) this._join = null
      }

      const onError = async (err) => {
        if (state.done) return
        state.done = true
        cleanup()
        try {
          if (state.opening) {
            try {
              await state.opening
            } catch (openErr) {
              this.log('warn', 'join-open-error', { message: openErr.message })
            }
          }
          if (state.space) {
            this.spaces.delete(state.space.id)
            this._dropSpaceRefs(state.space)
            await this._closeSpace(state.space)
          }
          this.registry.removeNotebook(localId)
          this.registry.removeSecret(localId)
        } catch (cleanupErr) {
          this.log('warn', 'join-cleanup-error', { message: cleanupErr.message })
        } finally {
          reject(err)
        }
      }

      state.timer = setTimeout(
        () => onError(new PeerNotesError('JOIN_TIMEOUT', 'Join timeout')),
        this.joinPairTimeoutMs
      )

      const finalize = async (space) => {
        if (state.done || state.finalizing) return
        state.finalizing = true
        if (state.writableTimer) {
          clearTimeout(state.writableTimer)
          state.writableTimer = null
        }
        try {
          if (space.closing) throw new Error('space closing')
          const device = await reader.getDevice(space.view, space.myWriter)
          if (device)
            await space.write('device.label', {
              target: space.myWriter,
              label: this._defaultDeviceLabel(),
              ...this._deviceMeta()
            })
        } catch (err) {
          this.log('warn', 'join-label-error', { message: err.message })
        }
        if (state.candidate) {
          try {
            state.candidate.close().catch(() => {})
          } catch {
            // A failed close can leave the completed join candidate open.
          }
        }
        if (state.done) return
        state.done = true
        cleanup()
        resolve({ spaceId: space.id })
      }

      const onPaired = async (result) => {
        if (state.paired || state.done) return
        state.paired = true
        if (state.timer) {
          clearTimeout(state.timer)
          state.timer = null
        }

        const keyHex = hex(result.key)
        const stale = this.spaces.get(keyHex)
        if (stale) {
          // A copy whose membership is 'removed' is stale: drop it and join fresh
          // (new localId namespace, so a new writer key). No member.remove is written.
          if (!(await this._isRemovedMember(stale))) {
            onError(new PeerNotesError('ALREADY_JOINED', 'Already joined'))
            return
          }
          await this._hold(stale, { kind: 'leave', since: Date.now(), tell: false })
          if (state.done) return
        }
        if (this._removing.has(keyHex)) {
          onError(new PeerNotesError('BUSY', 'This space is still being removed from this device'))
          return
        }
        this.account.allowSpace(keyHex)

        this.registry.saveSecret(localId, { encryptionKey: hex(result.encryptionKey) })
        const entry = { localId, key: keyHex, name: 'Joining…', addedAt: Date.now() }
        this.registry.addEntry(entry)

        let space
        try {
          space = new Space({
            store: ns,
            blobsStore: blobsNs,
            key: keyHex,
            encryptionKey: hex(result.encryptionKey),
            localId,
            log: this.log,
            now: this.now,
            writerKey: hex(writerKey),
            wakeup: this.wakeup
          })
          state.space = space
          space._registryEntry = entry
          state.opening = space.open()
          await state.opening
          if (state.done) return // onError owns cleanup, including an in-flight open
          space.on('update', () => {
            this._maybeAddPairingMember(space)
          })
          this._joinDiscovery(space)
          this._registerSpace(space)
          await space.syncReady
        } catch (err) {
          onError(new PeerNotesError('INTERNAL', err.message))
          return
        }

        if (space.closing || this._closed) {
          onError(new PeerNotesError('INTERNAL', 'Closing'))
          return
        }
        const device = await reader.getDevice(space.view, space.myWriter)
        if (space.writable && device) {
          await finalize(space)
        } else {
          const onUpdate = () => {
            if (!space.writable || state.done) return
            if (space.closing) return
            space
              .track(reader.getDevice(space.view, space.myWriter))
              .then((d) => {
                if (d) finalize(space).catch(onError)
              })
              .catch(() => {})
          }
          state.onUpdate = onUpdate
          space.on('update', onUpdate)
          state.writableTimer = setTimeout(() => {
            space.off('update', onUpdate)
            onError(new PeerNotesError('JOIN_TIMEOUT', 'Writable timeout'))
          }, this.joinWritableTimeoutMs)
        }
      }

      state.candidate = this.pairing.addCandidate({
        invite: inviteBytes,
        userData,
        onadd: (result) => onPaired(result).catch(onError)
      })

      state.cancel = (reason) => {
        return onError(new PeerNotesError(reason, 'Join cancelled'))
      }
    })
  }

  async joinCancel() {
    if (!this._join) return {}
    const flights = this._joinFlights ? [...this._joinFlights.values()] : []
    if (this._join.cancel) await this._join.cancel('JOIN_CANCELLED')
    else await this._cancelJoin('JOIN_CANCELLED')
    // Account joins restore the original identity after the pairing cleanup.
    // Do not return until that rollback has also made a retry safe.
    await Promise.allSettled(flights)
    return {}
  }

  async _cancelJoin(reason) {
    const state = this._join
    if (!state) return
    if (state.type === 'code') {
      if (state.cancel) state.cancel(reason === 'close' ? 'JOIN_CANCELLED' : reason)
      return
    }
    if (reason === 'close') {
      if (state.timer) {
        clearTimeout(state.timer)
        state.timer = null
      }
      if (state.writableTimer) {
        clearTimeout(state.writableTimer)
        state.writableTimer = null
      }
      if (state.candidate) {
        state.candidate.close().catch(() => {})
        state.candidate = null
      }
      this._join = null
      return
    }
    if (state.cancel) state.cancel(reason)
  }

  // ---- Device linking: approved 8-digit code ----
  // A link is a short-lived code topic bound to a one-time blind-pairing
  // invite. The code flow sends a hello over the topic, waits for admin approval,
  // then delivers the internal invite text inside the encrypted channel.

  _attachCodeChannels(conn) {
    for (const link of this.links.values()) {
      if (!link.done) this._attachLinkChannel(conn, link)
    }
    if (this._join && this._join.type === 'code' && !this._join.done) {
      this._attachJoinerChannel(conn, this._join)
    }
  }

  _attachLinkChannel(conn, link) {
    if (link.done || link.approved || link.blockedPeers.has(hex(conn.remotePublicKey))) return
    const mux = Protomux.from(conn)
    const topic = link.topic
    if (!link.muxes.has(mux)) {
      link.muxes.add(mux)
      conn.once('close', () => {
        if (link.muxes) link.muxes.delete(mux)
      })
      // answer channels the remote opens later (e.g. a retry over the same connection)
      mux.pair({ protocol: CODE_PROTOCOL, id: topic }, () => {
        try {
          this._openLinkChannel(mux, link)
        } catch (err) {
          this.log('warn', 'link-pair-error', { message: err.message })
        }
      })
    }
    this._openLinkChannel(mux, link)
  }

  _openLinkChannel(mux, link) {
    if (link.done || link.approved || link.blockedPeers.has(hex(mux.stream.remotePublicKey))) return
    const topic = link.topic
    const channel = mux.createChannel({
      protocol: CODE_PROTOCOL,
      id: topic,
      onopen: () => {
        this._onLinkChannelOpen(link, channel, mux.stream)
      },
      onclose: () => {
        if (link.channels) link.channels.delete(channel)
        if (channel._helloTimer) {
          clearTimeout(channel._helloTimer)
          channel._helloTimer = null
        }
        // they got our confirm tag (enough to test a guess offline): leaving now still costs an attempt
        if (channel._cp && channel._cp.state === 'pake-recv' && !link.approved) this._recordLinkFailure(link, channel)
        else link.pendingPakes.delete(channel)
        this._dropLinkRequest(link, channel)
      }
    })
    if (channel === null) return
    channel._peerKey = hex(mux.stream.remotePublicKey)
    channel._conn = mux.stream
    channel.userData = channel.addMessage({
      encoding: c.json,
      onmessage: (m) => {
        this._onLinkMessage(link, channel, m)
      }
    })
    channel.open()
    link.channels.add(channel)
  }

  _onLinkChannelOpen(link, channel, conn) {
    if (link.done || !channel || channel.closed) return
    // the 30s timer covers the whole pre-hello phase: key exchange, then the hello
    if (channel._helloTimer) clearTimeout(channel._helloTimer)
    channel._helloTimer = setTimeout(() => {
      if (channel && !channel.closed) {
        try {
          channel.close()
        } catch (err) {
          this.log('warn', 'link-channel-close-error', { message: err.message })
        }
      }
    }, 30000)
    if (!this._beginPake(conn, channel, link.code)) this._failChannel(channel)
  }

  // ---- code-channel key exchange (CPace, see pake.js) ----
  // Every code channel, inviter and joiner side, first proves knowledge of the full
  // code, bound to the encrypted connection (conn.handshakeHash). Channel states:
  //   pake-sent -> pake-recv -> confirmed          (both sides)
  //   joiner after confirmed: hello-sent -> waiting
  //   any failure: failed (the channel is closed)
  // Nothing but the exchange is accepted before `confirmed`.

  // Sends our share. Fails closed (returns false) when the connection has no handshake hash.
  _beginPake(conn, channel, code) {
    try {
      const sid = conn && conn.handshakeHash
      if (!sid || !sid.byteLength) return false
      const p = pake.start(code, sid, !!conn.isInitiator)
      channel._cp = { state: 'pake-sent', p, fin: null }
      channel.userData.send({ v: 2, t: 'pake', y: pake.encodeShare(p.share) })
      return true
    } catch (err) {
      this.log('warn', 'pake-start-error', { message: err.message })
      return false
    }
  }

  // Feeds one message to the exchange: 'pending' | 'confirmed' | 'failed'.
  _pakeStep(channel, m) {
    const cp = channel._cp
    if (!cp || !m || typeof m !== 'object' || m.v !== 2) return 'failed'
    try {
      if (cp.state === 'pake-sent' && m.t === 'pake') {
        const share = pake.decodeShare(m.y)
        if (!share) return 'failed'
        cp.fin = cp.p.finish(share)
        cp.p = null
        cp.state = 'pake-recv'
        channel.userData.send({ v: 2, t: 'confirm', tag: pake.encodeShare(cp.fin.tag) })
        return 'pending'
      }
      if (cp.state === 'pake-recv' && m.t === 'confirm') {
        const tag = pake.decodeShare(m.tag) // same wire format as a share: 32 bytes, lowercase hex
        if (!tag || !cp.fin.verify(tag)) return 'failed'
        cp.fin = null
        cp.state = 'confirmed'
        return 'confirmed'
      }
    } catch (err) {
      this.log('warn', 'pake-step-error', { message: err.message })
    }
    return 'failed'
  }

  _isConfirmed(channel) {
    const st = channel && channel._cp && channel._cp.state
    return st === 'confirmed' || st === 'hello-sent' || st === 'waiting'
  }

  _failChannel(channel) {
    if (channel._cp) channel._cp.state = 'failed'
    else channel._cp = { state: 'failed' }
    if (!channel.closed) {
      try {
        channel.close()
      } catch (err) {
        this.log('warn', 'code-channel-close-error', { message: err.message })
      }
    }
  }

  _isValidHello(m) {
    return (
      m &&
      typeof m === 'object' &&
      m.v === 2 &&
      m.t === 'hello' &&
      (m.deviceLabel === undefined || typeof m.deviceLabel === 'string') &&
      (m.displayName === undefined || typeof m.displayName === 'string') &&
      (m.account === undefined || typeof m.account === 'boolean') &&
      (m.deviceKey === undefined || (typeof m.deviceKey === 'string' && /^[0-9a-f]{64}$/.test(m.deviceKey))) &&
      (m.writer === undefined || (typeof m.writer === 'string' && /^[0-9a-f]{64}$/.test(m.writer)))
    )
  }

  _reserveLinkAttempt(link, channel) {
    let peerPending = 0
    for (const ch of link.pendingPakes) if (ch._peerKey === channel._peerKey) peerPending++
    if (link.failedPakes + link.pendingPakes.size >= this.linkMaxHellos) return false
    if ((link.peerFailures.get(channel._peerKey) || 0) + peerPending >= CODE_LINK_MAX_PEER_FAILURES) return false
    link.pendingPakes.add(channel)
    return true
  }

  _recordLinkFailure(link, channel) {
    link.pendingPakes.delete(channel)
    this._failChannel(channel)
    if (link.done || link.blockedPeers.has(channel._peerKey)) return
    link.failedPakes++
    const count = (link.peerFailures.get(channel._peerKey) || 0) + 1
    link.peerFailures.set(channel._peerKey, count)
    if (count >= CODE_LINK_MAX_PEER_FAILURES) {
      link.blockedPeers.add(channel._peerKey)
      if (channel._conn) channel._conn.destroy()
    }
    if (link.failedPakes >= this.linkMaxHellos) this._endLink(link.linkId, 'too-many-attempts')
  }

  _onLinkMessage(link, channel, m) {
    const cp = channel._cp
    if (!cp || cp.state === 'failed') return

    if (cp.state !== 'confirmed') {
      // Our confirm tag lets a peer test one code guess offline, so a tag in flight
      // counts toward the attempt limits until its exchange settles; without a free
      // slot the channel just closes (no failure charged).
      if (cp.state === 'pake-sent' && !this._reserveLinkAttempt(link, channel)) {
        this._failChannel(channel)
        return
      }
      // a failed exchange (bad share, wrong tag, anything but the exchange) counts
      // against the link's attempt budget and closes the channel
      const step = this._pakeStep(channel, m)
      if (step === 'pending') return
      link.pendingPakes.delete(channel)
      if (step === 'failed') this._recordLinkFailure(link, channel)
      return
    }

    if (!this._isValidHello(m)) {
      this._recordLinkFailure(link, channel)
      return
    }
    if (channel._helloReceived) return
    channel._helloReceived = true

    if (channel._helloTimer) {
      clearTimeout(channel._helloTimer)
      channel._helloTimer = null
    }

    if (link.done || link.approved) {
      this._sendDenied(channel)
      try {
        channel.close()
      } catch (err) {
        this.log('warn', 'link-channel-close-error', { message: err.message })
      }
      return
    }

    if (!!link.account !== (m.account === true)) {
      this._sendDenied(channel, 'wrong-type')
      return
    }

    const labels = link.cleanHelloLabels({ displayName: m.displayName, deviceLabel: m.deviceLabel })
    const requestId = newId()
    link.pending.set(requestId, {
      channel,
      ...labels,
      account: m.account === true,
      deviceKey: m.deviceKey,
      writer: m.writer
    })

    try {
      channel.userData.send({ v: 2, t: 'wait' })
    } catch (err) {
      this.log('warn', 'link-wait-send-error', { message: err.message })
    }

    this.emit('event', 'link.request', {
      linkId: link.linkId,
      requestId,
      spaceId: link.spaceId,
      spaceName: link.spaceName,
      role: link.role,
      deviceLabel: labels.deviceLabel,
      displayName: labels.displayName,
      account: !!link.account
    })
  }

  _sendDenied(channel, reason) {
    if (!channel || channel.closed || !channel.userData || !this._isConfirmed(channel)) return
    try {
      channel.userData.send(reason ? { v: 2, t: 'deny', reason } : { v: 2, t: 'denied' })
    } catch (err) {
      this.log('warn', 'link-denied-send-error', { message: err.message })
    }
  }

  // Account links: a certificate for the joiner's device key and writer. The
  // account seed never leaves this device.
  async _accountLinkPayload(space, link, pending) {
    if (!pending.deviceKey || !pending.writer) {
      throw new PeerNotesError('NOT_ACCOUNT_LINK', 'The new device did not send a device key')
    }
    const chain = this.account.issueLinkChain(pending.deviceKey, pending.writer)
    const list = this.registry.loadInvites(space.localId)
    const rec = list.find((i) => i.inviteId === link.inviteId)
    if (!rec) throw new PeerNotesError('NOT_FOUND', 'Invite is no longer active')
    rec.certified = { deviceKey: pending.deviceKey, writer: pending.writer }
    this.registry.saveInvites(space.localId, list)
    const topic = this.account.topicKey
    return { person: this.personId, topicKey: topic ? hex(topic) : null, chain }
  }

  _dropLinkRequest(link, channel) {
    for (const [requestId, pending] of link.pending) {
      if (pending.channel !== channel) continue
      link.pending.delete(requestId)
      this.emit('event', 'link.request-ended', { linkId: link.linkId, requestId })
    }
  }

  _sendInvite(channel, inviteText, spaceName, account) {
    // never send an invite (or an account certificate) to a peer that did not prove the code
    if (
      !channel ||
      channel.closed ||
      channel._conn?.destroying ||
      channel._conn?.destroyed ||
      !channel.userData ||
      !this._isConfirmed(channel)
    )
      return false
    try {
      // the certificate travels only here: inside the encrypted pairing
      // connection, after the user approved the request on this device
      // Protomux can return false when the frame has been queued under backpressure.
      channel.userData.send({ v: 2, t: 'invite', invite: inviteText, spaceName, ...(account ? { account } : {}) })
      return true
    } catch {
      this.log('warn', 'link-invite-send-error')
      return false
    }
  }

  async _revokeInviteRecord(link) {
    try {
      const space = this.spaces.get(link.spaceId)
      if (!space) return
      const list = this.registry.loadInvites(space.localId)
      const rec = list.find((i) => i.inviteId === link.inviteId)
      if (rec && !rec.revoked && !rec.usedBy) {
        rec.revoked = true
        this.registry.saveInvites(space.localId, list)
      }
    } catch (err) {
      this.log('warn', 'link-revoke-error', { message: err.message })
    }
  }

  _endLink(linkId, reason) {
    const link = this.links.get(linkId)
    if (!link || link.done) return
    link.done = true
    if (link.usedTimer) {
      clearTimeout(link.usedTimer)
      link.usedTimer = null
    }
    if (link.timer) {
      clearTimeout(link.timer)
      link.timer = null
    }

    for (const pending of link.pending.values()) {
      this._sendDenied(pending.channel)
    }
    link.pending.clear()

    for (const channel of link.channels) {
      if (!channel.closed) {
        try {
          channel.close()
        } catch (err) {
          this.log('warn', 'link-channel-close-error', { message: err.message })
        }
      }
    }
    link.channels.clear()

    for (const mux of link.muxes) {
      try {
        mux.unpair({ protocol: CODE_PROTOCOL, id: link.topic })
      } catch (err) {
        this.log('warn', 'link-unpair-error', { message: err.message })
      }
    }
    link.muxes.clear()

    if (link.discovery) {
      try {
        link.discovery.destroy()
      } catch (err) {
        this.log('warn', 'link-discovery-destroy-error', { message: err.message })
      }
    }

    if (reason !== 'used') {
      this._revokeInviteRecord(link)
    }

    this.emit('event', 'link.ended', { linkId, reason })
  }

  // Public/RPC entry: never creates account invites (any `account` field is ignored).
  async linkCreate({ spaceId, role } = {}) {
    return this._linkCreate({ spaceId, role, account: false })
  }

  async _linkCreate({ spaceId, role, account = false }) {
    const space = this._getSpace(spaceId)
    if (!account) await this._assertShareable(space)
    const r = role || 'editor'
    if (r !== 'admin' && r !== 'editor' && r !== 'viewer') throw new PeerNotesError('INVALID_INPUT', 'role is invalid')
    const myRole = await space.myRole()
    if (myRole !== 'admin') throw new PeerNotesError('NOT_ADMIN', 'Not an admin')
    if (!space.writable) throw new PeerNotesError('NOT_WRITABLE', 'Not writable')

    this._maybeAddPairingMember(space)

    const meta = await reader.getMeta(space.view)
    const spaceName = meta ? meta.name : ''

    const { inviteId, inviteBytes } = this._createInviteRecord(space, r, this.linkTtlMs, { account })

    // one device never serves two live links on the same topic bucket, so a
    // connection carries at most one code channel per id
    const liveBuckets = new Set()
    for (const l of this.links.values()) {
      if (!l.done) liveBuckets.add(link.codeBucket(l.code))
    }
    let code
    for (let tries = 0; ; tries++) {
      if (tries >= 10000) throw new PeerNotesError('BUSY', 'Too many active links')
      code = link.newCode()
      if (!liveBuckets.has(link.codeBucket(code))) break
    }

    const topic = link.codeTopic(code)
    const discovery = this.swarm.join(topic, { server: true, client: false })
    const linkId = newId()
    const linkObj = {
      linkId,
      spaceId: space.id,
      localId: space.localId,
      role: r,
      code,
      topic,
      inviteText: INVITE_PREFIX + z32.encode(inviteBytes),
      inviteId,
      expires: Date.now() + this.linkTtlMs,
      approved: false,
      usedTimer: null,
      peerFailures: new Map(),
      blockedPeers: new Set(),
      failedPakes: 0,
      pendingPakes: new Set(), // channels holding our confirm tag, exchange not settled yet
      pending: new Map(),
      channels: new Set(),
      muxes: new Set(),
      discovery,
      done: false,
      timer: null,
      cleanHelloLabels: link.cleanHelloLabels,
      spaceName,
      account
    }

    linkObj.timer = setTimeout(() => {
      this._endLink(linkId, linkObj.approved ? 'used' : 'expired')
    }, this.linkTtlMs)

    this.links.set(linkId, linkObj)

    for (const conn of this.conns) {
      this._attachLinkChannel(conn, linkObj)
    }

    let flushTimer = null
    try {
      const timeout = new Promise((resolve) => {
        flushTimer = setTimeout(() => {
          this.log('warn', 'link-discovery-flush-timeout', {})
          resolve()
        }, LINK_FLUSH_TIMEOUT_MS)
      })
      await Promise.race([discovery.flushed(), timeout])
    } catch (err) {
      this.log('warn', 'link-discovery-flush-error', { message: err.message })
    } finally {
      if (flushTimer) clearTimeout(flushTimer)
    }

    return {
      linkId,
      code: link.formatCode(code),
      expires: linkObj.expires,
      role: r
    }
  }

  async linkRespond({ linkId, requestId, allow }) {
    const link = this.links.get(linkId)
    if (!link || link.done) throw new PeerNotesError('NOT_FOUND', 'Link not found')
    const pending = link.pending.get(requestId)
    if (!pending)
      throw new PeerNotesError('REQUEST_DISCONNECTED', 'That request is no longer connected. Ask them to try again.')

    let accountPayload = null
    if (allow) {
      if (link.approved) throw new PeerNotesError('NOT_FOUND', 'Link already approved')
      const space = this._getSpace(link.spaceId)
      const rec = this.registry.loadInvites(space.localId).find((i) => i.inviteId === link.inviteId)
      if (!rec || rec.revoked || rec.expires < Date.now()) {
        this._endLink(linkId, 'revoked')
        throw new PeerNotesError('NOT_FOUND', 'Invite is no longer active')
      }
      if ((await space.myRole()) !== 'admin') throw new PeerNotesError('NOT_ADMIN', 'Not an admin')
      // Re-check after the role read, then reserve before account preparation yields.
      if (link.done || link.approved || link.approving) {
        throw new PeerNotesError('NOT_FOUND', 'Link already ended or approved')
      }
      link.approving = true
      try {
        if (link.account) {
          await this.account.ensureAnnounced()
          await this.account.ensureKeysPublished()
          accountPayload = await this._accountLinkPayload(space, link, pending)
        }
        if (!(await this._membership(space)).active || (await space.myRole()) !== 'admin')
          throw new PeerNotesError('NOT_ADMIN', 'Not an admin')
        const current = this.registry.loadInvites(space.localId).find((i) => i.inviteId === link.inviteId)
        if (link.done || !current || current.revoked || current.expires < Date.now()) {
          throw new PeerNotesError('NOT_FOUND', 'Link ended')
        }
        if (
          link.pending.get(requestId) !== pending ||
          !this._sendInvite(pending.channel, link.inviteText, link.spaceName, accountPayload)
        ) {
          this._dropLinkRequest(link, pending.channel)
          throw new PeerNotesError(
            'REQUEST_DISCONNECTED',
            'That request is no longer connected. Ask them to try again.'
          )
        }
        link.approved = true
      } finally {
        link.approving = false
      }
      for (const [rid, p] of link.pending) {
        if (rid !== requestId) this._sendDenied(p.channel)
      }
      link.pending.clear()
      link.usedTimer = setTimeout(() => {
        this._endLink(linkId, 'used')
      }, 2000)
    } else {
      this._sendDenied(pending.channel)
      link.pending.delete(requestId)
    }

    return {}
  }

  async linkCancel({ linkId }) {
    const link = this.links.get(linkId)
    if (!link || link.done) return {}
    this._endLink(linkId, 'cancelled')
    return {}
  }

  _attachJoinerChannel(conn, state) {
    if (state.done) return
    const mux = Protomux.from(conn)
    const topic = link.codeTopic(state.code)
    const channel = mux.createChannel({
      protocol: CODE_PROTOCOL,
      id: topic,
      onopen: () => {
        this._onJoinerChannelOpen(state, channel, mux.stream)
      },
      onclose: () => {
        if (state.channels) state.channels.delete(channel)
      }
    })
    if (channel === null) return
    channel.userData = channel.addMessage({
      encoding: c.json,
      onmessage: (m) => {
        this._onJoinerMessage(state, channel, m)
      }
    })
    channel.open()
    state.channels.add(channel)
  }

  _onJoinerChannelOpen(state, channel, conn) {
    if (state.done || !channel || channel.closed) return
    if (!this._beginPake(conn, channel, state.code)) this._failChannel(channel)
  }

  _sendJoinerHello(state, channel) {
    const hello = link.cleanHelloLabels({
      displayName: state.displayName,
      deviceLabel: state.deviceLabel
    })
    try {
      const pre = state.accountJoin
      channel.userData.send({
        v: 2,
        t: 'hello',
        ...hello,
        ...(state.account ? { account: true } : {}),
        ...(pre ? { deviceKey: pre.deviceKey, writer: pre.writer } : {})
      })
      channel._cp.state = 'hello-sent'
    } catch (err) {
      this.log('warn', 'joiner-hello-send-error', { message: err.message })
    }
  }

  _onJoinerMessage(state, channel, m) {
    if (state.done) return
    const cp = channel._cp
    if (!cp || cp.state === 'failed') return

    if (cp.state === 'pake-sent' || cp.state === 'pake-recv') {
      // a failed exchange is most likely another user's link in the same bucket: drop it silently
      const r = this._pakeStep(channel, m)
      if (r === 'failed') this._failChannel(channel)
      else if (r === 'confirmed') {
        state.stopRefresh()
        this._sendJoinerHello(state, channel)
      }
      return
    }

    if (!m || typeof m !== 'object' || m.v !== 2) return

    if (m.t === 'wait') {
      if (cp.state !== 'hello-sent') return // only after our hello on this channel
      cp.state = 'waiting'
      if (state.waiting) return
      state.waiting = true
      if (state.findTimer) {
        clearTimeout(state.findTimer)
        state.findTimer = null
      }
      if (state.approvalTimer) clearTimeout(state.approvalTimer)
      state.approvalTimer = setTimeout(() => {
        state.cleanup()
        state.reject(new PeerNotesError('JOIN_TIMEOUT', 'Approval timeout'))
      }, this.codeApprovalTimeoutMs)
      this._emitJoinProgress('waiting-approval', 'Waiting for approval on the other device…')
      return
    }

    if (m.t === 'invite' && typeof m.invite === 'string') {
      if (cp.state !== 'waiting') return // only after `wait` on this same confirmed channel
      state.cleanup()
      const joined = state.account ? this._joinAccount(m, state.accountJoin) : this._joinSpace({ invite: m.invite })
      joined.then(state.resolve, state.reject)
      return
    }

    if (m.t === 'denied' || (m.t === 'deny' && m.reason === 'wrong-type')) {
      if (cp.state !== 'hello-sent' && cp.state !== 'waiting') return
      state.cleanup()
      state.reject(
        m.reason === 'wrong-type'
          ? new PeerNotesError('WRONG_CODE_TYPE', 'This code is for the other join flow')
          : new PeerNotesError('JOIN_DENIED', 'Join request denied')
      )
    }
  }

  joinWithCode({ code, account = false, deviceName }) {
    const key =
      'code:' +
      (account ? 'account:' : '') +
      String(code || '')
        .replace(/\s+/g, '')
        .toLowerCase()
    return this._singleFlightJoin(key, () => this._joinWithCode({ code, account, deviceName }))
  }

  async _joinWithCode({ code, account = false, deviceName }) {
    if (this._join) throw new PeerNotesError('BUSY', 'Another join in progress')

    const normalized = link.normalizeCode(code)
    if (!normalized) throw new PeerNotesError('INVALID_CODE', 'Invalid code')

    if (account) {
      await this.account.assertFresh()
      if (deviceName !== undefined) {
        const name = cleanLabel(deviceName)
        this.account.data.deviceName = name
        // Pending until announced on the new Personal space; an announce already
        // running for the old space sees the change and stops.
        if (name) this.account.data.deviceNameLocal = { name, at: Date.now() }
        this.account.save()
      }
    }
    const deviceLabel = this._defaultDeviceLabel()

    // Account links name this device's future Personal writer and its device key in
    // the hello, so the approving device can certify them (add-device-keys).
    let accountJoin = null
    if (account) {
      const localId = newId()
      const lc = require('autobase').getLocalCore(this.store.namespace('sp-' + localId))
      await lc.ready()
      const writer = hex(lc.key)
      await lc.close()
      const kp = this.account.newDeviceKeyPair()
      accountJoin = { localId, writer, deviceKey: hex(kp.publicKey) }
    }

    return new Promise((resolve, reject) => {
      const state = {
        type: 'code',
        account: !!account,
        accountJoin,
        code: normalized,
        deviceLabel,
        displayName: '',
        waiting: false,
        done: false,
        channels: new Set(),
        discovery: null,
        refreshTimer: null,
        refreshing: false,
        findTimer: null,
        approvalTimer: null
      }

      this._join = state
      this._emitJoinProgress('finding-code', 'Looking for the device showing this code…')

      const stopRefresh = () => {
        if (state.refreshTimer) {
          clearInterval(state.refreshTimer)
          state.refreshTimer = null
        }
      }
      state.stopRefresh = stopRefresh

      const cleanup = () => {
        if (state.done) return
        state.done = true
        stopRefresh()
        if (state.findTimer) {
          clearTimeout(state.findTimer)
          state.findTimer = null
        }
        if (state.approvalTimer) {
          clearTimeout(state.approvalTimer)
          state.approvalTimer = null
        }
        if (state.discovery) {
          try {
            state.discovery.destroy()
          } catch (err) {
            this.log('warn', 'code-discovery-destroy-error', { message: err.message })
          }
          state.discovery = null
        }
        for (const channel of state.channels) {
          if (!channel.closed) {
            try {
              channel.close()
            } catch (err) {
              this.log('warn', 'code-channel-close-error', { message: err.message })
            }
          }
        }
        state.channels.clear()
        if (this._join === state) this._join = null
      }
      state.cleanup = cleanup

      const onError = (err) => {
        cleanup()
        reject(err)
      }

      state.findTimer = setTimeout(() => {
        onError(new PeerNotesError('CODE_NOT_FOUND', 'Could not find a device showing that code'))
      }, this.codeFindTimeoutMs)

      try {
        state.discovery = this.swarm.join(link.codeTopic(normalized), { client: true, server: false })
        state.refreshTimer = setInterval(async () => {
          if (state.refreshing) return
          state.refreshing = true
          try {
            await state.discovery.refresh({ client: true, server: false })
          } catch (err) {
            this.log('warn', 'code-discovery-refresh-error', { message: err.message })
          } finally {
            state.refreshing = false
          }
        }, this.codeFindRefreshMs)
      } catch (err) {
        onError(new PeerNotesError('CODE_NOT_FOUND', err.message))
        return
      }

      for (const conn of this.conns) {
        this._attachJoinerChannel(conn, state)
      }

      state.cancel = (reason) => {
        cleanup()
        reject(new PeerNotesError(reason, 'Join cancelled'))
      }

      state.resolve = (value) => {
        cleanup()
        resolve(value)
      }

      state.reject = (err) => {
        cleanup()
        reject(err)
      }
    })
  }

  // Account link, joiner side: keep only the public identity, a certificate
  // chain for this device key and writer, and the account topic; join the
  // Personal space with a device-key proof, then drop the empty Personal space
  // this device created for itself.
  async _joinAccount(m, pre) {
    const a = m.account
    if (
      !pre ||
      !a ||
      !Array.isArray(a.chain) ||
      typeof a.person !== 'string' ||
      !/^[0-9a-f]{64}$/.test(a.person) ||
      typeof a.topicKey !== 'string' ||
      !/^[0-9a-f]{64}$/.test(a.topicKey)
    ) {
      throw new PeerNotesError('NOT_ACCOUNT_LINK', 'That code is not for linking a device to your account')
    }
    const leaf = A.verifyChain(a.chain, a.person, null)
    if (!leaf || leaf.device !== pre.deviceKey || leaf.writer !== pre.writer) {
      throw new PeerNotesError('NOT_ACCOUNT_LINK', 'The other device sent an invalid device certificate')
    }
    await this.account.assertFresh()
    const old = this.identity
    const oldSpaces = [...this.spaces.values()]
    const oldIds = new Set(oldSpaces.map((sp) => sp.id))
    const oldEntries = new Set(this.registry.entries().map((e) => e.localId))
    for (const sp of oldSpaces) sp._isPersonal = false
    const deviceKeyPair = this.account.deviceKeyPair()
    let result
    try {
      await this.account.adoptCertified({ person: a.person, topicKey: a.topicKey, chain: a.chain })
      result = await this._joinSpace({ invite: m.invite, accountProof: { deviceKeyPair }, localId: pre.localId })
    } catch (err) {
      for (const sp of [...this.spaces.values()]) {
        if (!oldIds.has(sp.id)) await this.account.dropSpace(sp)
      }
      for (const entry of this.registry.entries()) {
        if (oldEntries.has(entry.localId)) continue
        this.registry.removeNotebook(entry.localId)
        this.registry.removeSecret(entry.localId)
      }
      for (const sp of oldSpaces) sp._isPersonal = true
      const oldSeed = A.seedOf(old)
      try {
        await this.account.adoptSeed(oldSeed)
      } finally {
        oldSeed.fill(0)
      }
      throw err
    }
    if (old && old.secretKey) old.secretKey.fill(0)
    for (const sp of oldSpaces) await this.account.dropSpace(sp)
    const joined = this.spaces.get(result.spaceId)
    if (joined) joined._isPersonal = true
    this.account._join()
    try {
      await this.account.ensureAnnounced()
    } catch (err) {
      this.log('warn', 'announce-error', { message: err.message })
    }
    this.account.data.phraseShown = false
    this.account.save()
    this.account.changed('linked')
    return result
  }

  _emitJoinProgress(stage, message) {
    this.emit('event', 'join.progress', { stage, message })
  }

  // opts.folder: create a "Notes" folder; opts.welcome: also add the welcome note.
  // Both default to false (callers opt in; joined spaces and migration never seed).
  async createPersonalSpace(name, opts = {}) {
    const localId = this.registry.createLocalId()
    const ns = this.store.namespace('sp-' + localId)
    const blobsNs = this.store.namespace('sp-' + localId + '-blobs')
    const space = new Space({
      store: ns,
      blobsStore: blobsNs,
      key: null,
      encryptionKey: null,
      localId,
      log: this.log,
      now: this.now,
      wakeup: this.wakeup
    })
    await space.open()

    const entry = { localId, key: space.id, name, addedAt: Date.now(), welcomeExcerptBackfilled: true }
    await space.write('space.init', {
      name,
      kind: 'personal',
      person: this.personId,
      deviceLabel: this._defaultDeviceLabel(),
      ...this._deviceMeta()
    })
    space._isPersonal = true
    // The person secret key is never copied into the Personal view; it lives only in
    // secrets/identity.json and is recoverable from the recovery phrase (docs/developers/accounts.md).

    if (opts.folder || opts.welcome) {
      const folderId = newId()
      await space.write('folder.create', { folderId, parentId: null, name: 'Notes', order: 'a0' })
      if (opts.welcome) {
        const text = typeof opts.welcome === 'string' ? opts.welcome : WELCOME_NOTE_TEXT
        const noteId = newId()
        const doc = new Y.Doc()
        doc.getText('md').insert(0, text)
        const update = b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
        await space.write('note.create', { noteId, folderId, name: WELCOME_NOTE_NAME, order: 'a0' })
        await space.write('note.update', { noteId, update })
        // Lists show the stored excerpt, so the seeded note needs one too.
        await space.write('note.excerpt', { noteId, excerpt: excerptOf(text, WELCOME_NOTE_NAME) })
      }
    }

    this.registry.saveSecret(localId, { encryptionKey: space.encryptionKeyHex })
    this.registry.addEntry(entry)
    space._registryEntry = entry
    this._joinDiscovery(space)
    this._registerSpace(space)
    return space
  }

  // seed (default true): when this call CREATES the Personal space, add a "Notes"
  // folder and a welcome note. A string supplies the note text; false leaves the space empty.
  async ensurePersonalSpace({ seed = true } = {}) {
    // Cancelling a restore seeds later; it must use the text this app supplied.
    if (typeof seed === 'string') this._welcomeText = seed
    else if (seed === true && this._welcomeText) seed = this._welcomeText
    // a restore from phrase is pending: the Personal space arrives from another device
    if (this.account.data.restore && !this.account.personal()) return null
    for (const space of this.spaces.values()) {
      const meta = await reader.getMeta(space.view)
      if (meta && meta.kind === 'personal') {
        if (seed) await this._backfillWelcomeExcerpt(space)
        return space
      }
    }
    return this.createPersonalSpace('Personal', { welcome: seed })
  }

  async _backfillWelcomeExcerpt(space) {
    const entry = space._registryEntry
    if (!entry || entry.welcomeExcerptBackfilled || !space.writable) return
    if (!space._welcomeExcerptBackfill) {
      space._welcomeExcerptBackfill = (async () => {
        await space.syncReady
        if (!(await this._canEdit(space))) return
        for (const note of await reader.listNotes(space.view)) {
          if (note.deleted || note.excerpt || note.name !== WELCOME_NOTE_NAME || note.seq !== 1) continue
          if ((await reader.getNoteText(space.view, note.noteId)) !== WELCOME_NOTE_TEXT) continue
          await this._setExcerpt(space, note.noteId, WELCOME_NOTE_TEXT)
          break
        }
        entry.welcomeExcerptBackfilled = true
        try {
          this.registry.saveRegistry()
        } catch (err) {
          delete entry.welcomeExcerptBackfilled
          throw err
        }
      })().finally(() => {
        space._welcomeExcerptBackfill = null
      })
    }
    try {
      await space._welcomeExcerptBackfill
    } catch {
      this.log('warn', 'welcome-excerpt-backfill-failed', {})
    }
  }

  // Sharing: a shared folder is its own space with members.
  async createSharedSpace(name) {
    const localId = this.registry.createLocalId()
    const ns = this.store.namespace('sp-' + localId)
    const blobsNs = this.store.namespace('sp-' + localId + '-blobs')
    const space = new Space({
      store: ns,
      blobsStore: blobsNs,
      key: null,
      encryptionKey: null,
      localId,
      log: this.log,
      now: this.now,
      wakeup: this.wakeup
    })
    await space.open()

    const entry = { localId, key: space.id, name, addedAt: Date.now() }
    await space.write('space.init', {
      name,
      kind: 'shared',
      person: this.personId,
      deviceLabel: this._defaultDeviceLabel(),
      ...this._deviceMeta()
    })
    space._isPersonal = false
    if (this.account.data.displayName) {
      try {
        await space.write('member.update', {
          person: this.personId,
          role: 'admin',
          displayName: this.account.data.displayName
        })
      } catch {
        // The space opens even if the display name update fails.
      }
    }

    this.registry.saveSecret(localId, { encryptionKey: space.encryptionKeyHex })
    this.registry.addEntry(entry)
    space._registryEntry = entry
    this._joinDiscovery(space)
    this._registerSpace(space)
    return space
  }

  async membersList({ spaceId }) {
    const space = this._getSpace(spaceId)
    const persons = await reader.listPersons(space.view)
    const meta = await reader.getMeta(space.view)
    const devices = (await reader.listDevices(space.view)).map((d) => ({
      ...d,
      thisDevice: d.writer === space.myWriter
    }))
    for (const p of persons) {
      p.isMe = p.personId === this.personId
      if (meta && p.personId === meta.person) p.owner = true
      if (!p.displayName && p.isMe) p.displayName = this.account.data.displayName || ''
    }
    return { persons, devices }
  }

  async memberAdd({ spaceId, person, role, displayName }) {
    const space = this._getSpace(spaceId)
    await space.write('member.add', { person, role, displayName: displayName || '' })
    return {}
  }

  async memberUpdate({ spaceId, person, role, displayName }) {
    const space = this._getSpace(spaceId)
    await space.write('member.update', {
      person,
      ...(role === undefined ? {} : { role }),
      ...(role !== undefined && displayName === undefined ? {} : { displayName: displayName || '' })
    })
    return {}
  }

  async memberRemove({ spaceId, person }) {
    const space = this._getSpace(spaceId)
    const writers = new Set(
      (await reader.listDevices(space.view)).filter((d) => d.person === person).map((d) => d.writer)
    )
    await space.write('member.remove', { person })
    if (person !== this.personId) {
      for (const device of await reader.listDevices(space.view)) {
        if (device.person === person) writers.add(device.writer)
      }
    }
    const list = this.registry.loadInvites(space.localId)
    const revoked = new Set()
    for (const rec of list) {
      if (!writers.has(rec.usedBy) && rec.pendingPerson !== person) continue
      rec.revoked = true
      revoked.add(rec.inviteId)
    }
    if (revoked.size > 0) this.registry.saveInvites(space.localId, list)
    for (const link of this.links.values()) {
      if (link.spaceId === spaceId && revoked.has(link.inviteId)) this._endLink(link.linkId, 'revoked')
    }
    return {}
  }

  // ---- leaving and deleting spaces ----
  //
  // Leave: write member.remove for this person. Delete (admin): write it for every
  // other active member. Either way the space disappears from the UI at once, but its
  // data stays on disk and keeps replicating until the removals are signed and
  // another person's device has our events (or there is nobody to tell).

  async spaceLeave({ spaceId }) {
    const space = this._getSpace(spaceId)
    const meta = await reader.getMeta(space.view)
    if (meta && meta.kind === 'personal') throw new PeerNotesError('INVALID_INPUT', 'Cannot leave your personal space')
    const me = await this._leavingPerson(space)
    if (me?.status === 'removed') {
      await this._checkRemovedSpace(space)
      return { pending: this.spaces.has(spaceId) || this.isRemoving(spaceId) }
    }
    const others = me?.status === 'active' ? await this._otherActivePersons(space) : []
    // the apply rule records a last-admin rejection silently instead of throwing, so check here
    if (me?.role === 'admin' && others.length > 0 && !others.some((p) => p.role === 'admin')) {
      throw new PeerNotesError('LAST_ADMIN', 'You are the last admin — promote someone or delete the space')
    }
    // A solo space has nobody left to notify.
    return this._retire(space, 'leave', others.length > 0 ? [this.personId] : [])
  }

  async spaceDelete({ spaceId }) {
    const space = this._getSpace(spaceId)
    const meta = await reader.getMeta(space.view)
    if (meta && meta.kind === 'personal') {
      // Only the account's own Personal space is refused. Other personal spaces are
      // never published through the account keys, so they exist on this device only.
      if (space === this.account.personal())
        throw new PeerNotesError('INVALID_INPUT', "Cannot delete your account's personal space")
      return this._hold(space, { kind: 'delete', since: Date.now(), tell: false })
    }
    if (!meta || meta.person !== this.personId)
      throw new PeerNotesError('OWNER_ONLY', 'Only the space owner can delete this space. You can leave it instead.')
    const me = await this._leavingPerson(space)
    if (me?.status === 'removed') {
      await this._checkRemovedSpace(space)
      return { pending: this.spaces.has(spaceId) || this.isRemoving(spaceId) }
    }
    const others = me?.status === 'active' ? await this._otherActivePersons(space) : []
    return this._retire(
      space,
      'delete',
      others.map((p) => p.personId)
    )
  }

  async _leavingPerson(space) {
    const person = await reader.getPerson(space.view, this.personId)
    if (person?.status === 'active') {
      const device = await space._myDevice()
      if (!space.writable || space.interrupted || device?.status !== 'active' || device.person !== this.personId) {
        throw new PeerNotesError(
          'CANNOT_LEAVE',
          "This device can't make changes in this space yet, so it can't leave it. Open PeerNotes on a device that can edit."
        )
      }
    }
    return person
  }

  // Called by the account when another of its devices left this space.
  async removeSpaceLocally(space) {
    if (space._retiring || space.closing || this.isRemoving(space.id)) return
    const person = await reader.getPerson(space.view, this.personId)
    if (person?.status === 'removed') return this._checkRemovedSpace(space)
    if (space._retiring || space.closing || this._closed) return
    space._retiring = true
    await this._hold(space, { kind: 'leave', since: Date.now(), tell: false })
  }

  async _signedRemoval(space, person) {
    const length = space.view.core.signedLength
    if (length <= 1) return false
    const signed = space.view.checkout(length)
    try {
      const record = await reader.getPerson(signed, person.personId)
      return record?.status === 'removed' && record.removedAt === person.removedAt
    } finally {
      await signed.close()
    }
  }

  _checkRemovedSpace(space) {
    if (space._retiring || space.closing || this._closed) return
    if (space._removalCheck) {
      space._removalCheckAgain = true
      return space._removalCheck
    }
    const check = async () => {
      const person = await reader.getPerson(space.view, this.personId)
      if (space._retiring || space.closing || this._closed) return null
      const removed = person?.status === 'removed'
      if (removed !== !!space._personRemoved) {
        space._personRemoved = removed
        if (this.opened)
          this.emit('event', 'spaces.changed', removed ? { spaceId: space.id, access: 'person-removed' } : {})
      }
      return this.opened && removed && (await this._signedRemoval(space, person)) ? person : null
    }
    // Track the view reads only. Closing the space must not wait on its own removal.
    space._removalCheck = space
      .track(check())
      .then(async (signed) => {
        if (!signed || space._retiring || space.closing || this._closed) return
        const current = await space.track(reader.getPerson(space.view, this.personId))
        if (
          current?.status !== 'removed' ||
          current.removedAt !== signed.removedAt ||
          space._retiring ||
          space.closing ||
          this._closed
        )
          return
        space._retiring = true
        try {
          await this.account.forgetSpace(space.id)
          if (!this._closed && !space.closing) {
            await this._hold(space, { kind: 'leave', since: Date.now(), tell: false })
          }
        } catch (err) {
          space._retiring = false
          throw err
        }
      })
      .catch(() => {
        this.log('warn', 'removed-space-error')
      })
      .finally(() => {
        space._removalCheck = null
        if (space._removalCheckAgain) {
          space._removalCheckAgain = false
          this._checkRemovedSpace(space)
        }
      })
    return space._removalCheck
  }

  isRemoving(spaceId) {
    return this._removing.has(spaceId)
  }

  async _membership(space) {
    const device = await space._myDevice()
    const person = device ? await reader.getPerson(space.view, device.person) : null
    const active = !!(space.writable && device && device.status === 'active' && person && person.status === 'active')
    return { active, role: person ? person.role : null }
  }

  // True when this device's person or device record in the space is 'removed'.
  async _isRemovedMember(space) {
    try {
      const device = await space._myDevice()
      if (!device) return false
      if (device.status === 'removed') return true
      const person = await reader.getPerson(space.view, device.person)
      return !!person && person.status === 'removed'
    } catch {
      return false
    }
  }

  async _otherActivePersons(space) {
    return (await reader.listPersons(space.view)).filter((p) => p.personId !== this.personId && p.status === 'active')
  }

  // Writes the removals, proves they applied, then hides the space. Nothing is
  // hidden or purged if a removal did not apply, so the call can simply be repeated.
  async _retire(space, kind, personIds) {
    space._retiring = true
    try {
      if (space.pendingNotes) {
        for (const noteId of space.pendingNotes.keys()) await this.commitNote(space, noteId)
      }
      for (const person of personIds) await space.write('member.remove', { person })
      // A later Autobase acknowledgement can advance this writer after the
      // recipient has already removed its copy and disconnected.
      const removalLength = personIds.length ? space.base.local.length : undefined
      if (personIds.length > 0) {
        await space.base.update()
        for (const person of personIds) {
          const record = await reader.getPerson(space.view, person)
          if (!record || record.status !== 'removed') {
            throw new PeerNotesError('INTERNAL', 'Could not remove every member, so the space was kept. Try again.')
          }
        }
      }
      if (personIds.length === 0) await this.account.forgetSpace(space.id)
      return await this._hold(space, { kind, since: Date.now(), tell: personIds.length > 0, removalLength })
    } catch (err) {
      space._retiring = false
      throw err
    }
  }

  // Hides the space and finishes the removal now, or leaves it to the background loop.
  async _hold(space, pending) {
    // Cancelling a restore also holds a Personal space, to deliver a device removal.
    const membershipRemoval = pending.tell && (await reader.getMeta(space.view))?.kind !== 'personal'
    space._pendingMembershipRemoval = membershipRemoval
    this.registry.setPendingRemoval(space.localId, pending)
    this.spaces.delete(space.id)
    const spaceId = space.id
    this._removing.set(spaceId, space)
    if (!membershipRemoval) {
      this._dropSpaceRefs(space)
      await this._stopLive(space)
    }
    if (this.opened) this.emit('event', 'spaces.changed', {})
    await this._tryFinishRemoval(space)
    if (membershipRemoval && this.spaces.has(spaceId)) {
      throw new PeerNotesError('INTERNAL', 'The removal was reversed. Try again.')
    }
    if (this._removing.has(spaceId)) {
      this._startRemovalTimer()
      return { pending: true }
    }
    return { pending: false }
  }

  _dropSpaceRefs(space) {
    this._stopPresence(space)
    if (this.scheduler) this.scheduler.forgetSpace(space.id)
    const timer = this._changeTimers && this._changeTimers.get(space.id)
    if (timer) {
      clearTimeout(timer)
      this._changeTimers.delete(space.id)
    }
    for (const map of [this._lastSnap, this._excerptJobs]) {
      for (const key of [...map.keys()]) if (key.startsWith(space.id)) map.delete(key)
    }
    reader.dropBacklinksCache(space.id)
  }

  _startRemovalTimer() {
    if (this._removalTimer || this._closed) return
    this._removalTimer = setInterval(() => {
      this._removalTick().catch(() => {})
    }, this.removalPollMs)
    if (this._removalTimer.unref) this._removalTimer.unref()
  }

  async _removalTick() {
    if (this._removalBusy || this._closed || !this.opened || this.suspended) return
    this._removalBusy = true
    try {
      for (const space of [...this._removing.values()]) await this._tryFinishRemoval(space)
      if (this._removing.size === 0 && this._removalTimer) {
        clearInterval(this._removalTimer)
        this._removalTimer = null
      }
    } finally {
      this._removalBusy = false
    }
  }

  async _tryFinishRemoval(space) {
    if (space._finishingRemoval) return space._finishingRemoval
    const run = (async () => {
      try {
        // _purgeKeys is captured before close yields. Another removal tick must
        // not purge those cores until that close has actually completed.
        const pending = space._registryEntry.pendingRemoval
        if (!space._purgeKeys && pending.tell) {
          if (space._pendingMembershipRemoval && !this.opened) return
          let people = null
          if (space._pendingMembershipRemoval) {
            people =
              pending.kind === 'leave'
                ? [await reader.getPerson(space.view, this.personId)]
                : (await reader.listPersons(space.view)).filter((person) => person.personId !== this.personId)
          }
          if (people && (people.length === 0 || people.some((person) => person?.status !== 'removed'))) {
            this.registry.setPendingRemoval(space.localId, undefined)
            this._removing.delete(space.id)
            space._retiring = false
            this.spaces.set(space.id, space)
            if (this.opened) this.emit('event', 'spaces.changed', {})
            return
          }
          if (!(await this._removalDelivered(space))) return
          if (people) {
            for (const person of people) {
              if (!(await this._signedRemoval(space, person))) return
            }
            await this.account.forgetSpace(space.id)
            this._dropSpaceRefs(space)
          }
        }
        await this._finishRemoval(space)
      } catch (err) {
        this.log('warn', 'space-removal-error', { localId: space.localId.slice(0, 8), message: err.message })
      }
    })()
    space._finishingRemoval = run
    try {
      await run
    } finally {
      space._finishingRemoval = null
    }
  }

  // Older pending removals have no recorded length and still require the full writer.
  async _removalDelivered(space) {
    const length = space._registryEntry.pendingRemoval.removalLength
    return this._deliveredTo(space, await this._otherPeopleNets(space), length)
  }

  // True once a peer whose swarm key is in `nets` (null = any peer) holds all of
  // our local writer's events, including peers that already disconnected.
  _deliveredTo(space, nets, through) {
    if (!space.base || space.closing) return false
    const local = space.base.local
    const required = Number.isSafeInteger(through) && through > 0 ? through : local.length
    if (
      local.peers.some(
        (peer) => peer.remoteLength >= required && (nets === null || nets.has(hex(peer.stream.remotePublicKey)))
      )
    )
      return true
    for (const [net, length] of space._deliveredLengths || []) {
      if (length >= required && (nets === null || nets.has(net))) return true
    }
    return false
  }

  // Closes the engine and deletes everything under storageDir (account.logout).
  // The instance cannot be used afterwards; the host starts a new one.
  async eraseLocal() {
    const fs = require('#fs')
    const dir = this.storageDir
    try {
      await this._teardown()
    } catch (err) {
      this.log('warn', 'erase-close-error', { message: err.message })
    }
    this._erased = true
    // Windows releases file handles shortly after close: retry before giving up.
    let lastError = null
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        const entries = await fs.promises.readdir(dir).catch((err) => {
          if (err.code === 'ENOENT') return []
          throw err
        })
        for (const name of entries) await fs.promises.rm(path.join(dir, name), { recursive: true, force: true })
        lastError = null
        break
      } catch (err) {
        lastError = err
        await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)))
      }
    }
    if (lastError)
      throw new PeerNotesError(
        'INTERNAL',
        "Could not erase this device's data. Close other PeerNotes windows and try again."
      )
    this.emit('event', 'account.erased', {})
    return { erased: true }
  }

  // Swarm keys of the other members' devices; null when none is known (any peer then counts).
  async _otherPeopleNets(space) {
    const nets = new Set()
    for (const d of await reader.listDevices(space.view)) {
      if (d.person !== this.personId && d.net) nets.add(d.net)
    }
    return nets.size > 0 ? nets : null
  }

  async _includeRetiredCores(spaceId, keys) {
    // Autobase sets local referrer metadata on writers and views. Retired
    // ones may have neither a name nor an open session. Read only metadata,
    // without opening replication sessions for the other spaces.
    for await (const key of this.store.list()) {
      const id = hex(key)
      if (keys.has(id)) continue
      const storage = await this.store.storage.resumeCore(key)
      if (!storage) continue
      try {
        const batch = storage.read()
        const pending = batch.getUserData('referrer')
        batch.tryFlush()
        const owner = await pending
        if (owner && hex(owner) === spaceId) keys.set(id, key)
      } finally {
        await storage.close()
      }
    }
  }

  async _finishRemoval(space) {
    const entry = space._registryEntry
    if (!space._purgeKeys) space._purgeKeys = space.coreDiscoveryKeys()
    await this._closeSpace(space, { removing: true })
    // Open sessions include remote writers without aliases. Also collect named
    // cores after shutdown, including inactive ones and any opened by the flush.
    const keys = new Map(space._purgeKeys.map((key) => [b4a.toString(key, 'hex'), key]))
    for (const store of [space.store, space.blobsStore]) {
      if (!store) continue
      // An unscoped list would include every other space on this device.
      if (!store.ns?.length) throw new PeerNotesError('INTERNAL', 'Missing space namespace')
      for await (const key of this.store.list(store.ns)) keys.set(b4a.toString(key, 'hex'), key)
    }
    await this._includeRetiredCores(entry.key, keys)
    // corestore keeps every core of every space in one database, so cores are purged by key
    await this.store.purge(
      Array.from(keys.values(), (discoveryKey) => ({ discoveryKey })),
      { force: true }
    )
    this.registry.removeNotebook(entry.localId)
    this.registry.removeSecret(entry.localId)
    this.registry.removeInvites(entry.localId)
    this._removing.delete(entry.key) // space.id is empty once the space is closed
  }

  async _closeSpace(space, { removing = false } = {}) {
    try {
      await space.close()
    } catch (err) {
      this.log('warn', 'space-close-error', { message: err.message })
      if (removing) throw err
    }
    if (space.member) {
      try {
        await space.member.close()
      } catch {
        // The pairing member may remain active after local space removal.
      }
    }
    if (space.discovery) {
      try {
        await space.discovery.destroy()
      } catch {
        // Discovery may remain active after local space removal.
      }
      space.discovery = null
    }
    for (const store of [space.store, space.blobsStore]) {
      if (store) {
        try {
          await store.close()
        } catch (err) {
          this.log('warn', 'space-store-close-error', { message: err.message })
          if (removing) throw err
        }
      }
    }
  }

  async deviceAdd({ spaceId, person, writer, label }) {
    const space = this._getSpace(spaceId)
    await space.write('device.add', { person, target: writer, label: label || '' })
    return {}
  }

  async listSpaces() {
    const list = []
    for (const space of this.spaces.values()) {
      if (space._personRemoved) continue
      const meta = await reader.getMeta(space.view)
      const device = await space._myDevice()
      const person = await reader.getPerson(space.view, device?.person ?? this.personId)
      const writable = space.writable
      const access =
        person?.status === 'removed'
          ? 'person-removed'
          : device?.status === 'removed'
            ? 'removed'
            : person?.role === 'viewer'
              ? 'viewer'
              : writable && device?.status === 'active' && person?.status === 'active'
                ? 'edit'
                : 'waiting'
      list.push({
        spaceId: space.id,
        name: meta ? meta.name : space._registryEntry ? space._registryEntry.name : '',
        kind: meta ? meta.kind : null,
        person: meta ? meta.person : null,
        writable,
        role: device ? (person?.role ?? null) : null,
        access
      })
    }
    list.sort((a, b) => ((a.name || '').toLowerCase() < (b.name || '').toLowerCase() ? -1 : 1))
    return list
  }

  _startSyncSearch() {
    this._syncSearchUntil = this.now() + SYNC_SEARCH_MS
    clearTimeout(this._syncSearchTimer)
    const notify = () => {
      for (const space of this.spaces.values()) this._scheduleSyncChanged(space)
    }
    notify()
    this._syncSearchTimer = setTimeout(() => {
      this._syncSearchUntil = 0
      notify()
    }, SYNC_SEARCH_MS)
    if (this._syncSearchTimer.unref) this._syncSearchTimer.unref()
  }

  _scheduleSyncChanged(space) {
    if (space._syncChangeTimer || this._closed || this.spaces.get(space.id) !== space) return
    space._syncChangeTimer = setTimeout(() => {
      space._syncChangeTimer = null
      if (this.opened && !space.closing && this.spaces.get(space.id) === space) {
        this.emit('event', 'sync.changed', { spaceId: space.id })
      }
    }, SYNC_CHANGED_INTERVAL_MS)
    if (space._syncChangeTimer.unref) space._syncChangeTimer.unref()
  }

  _watchSync(space) {
    const base = space.base
    const changed = () => this._scheduleSyncChanged(space)
    const events = ['peer-add', 'peer-remove', 'append', 'upload']
    let cores = []
    const unbind = () => {
      for (const core of cores) for (const event of events) core.off(event, changed)
    }
    const bind = () => {
      unbind()
      cores = [base.local, base._viewStore.getSystemCore()]
      for (const core of cores) for (const event of events) core.on(event, changed)
      changed()
    }
    bind()
    base.on('reboot', bind)
    base.once('close', () => {
      unbind()
      base.off('reboot', bind)
      clearTimeout(space._syncChangeTimer)
    })
  }

  async _syncDetails(space) {
    const view = space.view
    const { version } = view
    const { fork } = view.core
    let cached = space._syncDetails
    if (!cached || cached.view !== view || cached.version !== version || cached.fork !== fork) {
      cached = {
        view,
        version,
        fork,
        read: Promise.all([reader.getMeta(view), reader.listDevices(view), reader.listPersons(view)])
      }
      space._syncDetails = cached
    }
    try {
      const [meta, devices, persons] = await cached.read
      return { meta, devices, persons, current: version === view.version && fork === view.core.fork }
    } catch (err) {
      if (space._syncDetails === cached) space._syncDetails = null
      throw err
    }
  }

  _syncPeers(space, devices, persons, current) {
    const base = space.base
    if (!base || base.closing || space.closing) return { connected: false, peers: [] }
    const local = base.local
    const system = base._viewStore.getSystemCore()
    const streams = new Map()
    const inspect = (core, check) => {
      for (const peer of core.peers) {
        if (peer.stream.destroyed) continue
        let status = streams.get(peer.stream)
        if (!status) {
          status = { delivered: local.length === 0, system: false, caughtUp: true }
          streams.set(peer.stream, status)
        }
        const sameLog = peer.remoteSynced && peer.remoteFork === core.fork
        check(peer, status, sameLog)
      }
    }
    inspect(local, (peer, status, sameLog) => {
      // A peer can know the signed length while still missing blocks.
      status.delivered = sameLog && Math.min(peer.remoteLength, peer.remoteContiguousLength) >= local.length
      if (!sameLog || peer.remoteLength > local.length) status.caughtUp = false
    })
    inspect(system, (peer, status, sameLog) => {
      // Replication advertises the signed system core. Autobase also has an unsigned local tip.
      status.system = sameLog && peer.remoteLength <= base.indexedLength
    })
    const checkWriter = (core, applied) => {
      inspect(core, (peer, status, sameLog) => {
        if (!sameLog || peer.remoteLength > Math.min(applied, core.contiguousLength)) status.caughtUp = false
      })
    }
    const bootstrap = base._primaryBootstrap
    if (bootstrap && !b4a.equals(bootstrap.key, local.key)) checkWriter(bootstrap, bootstrap.length)
    let writersCaughtUp = base._wakeupHints.size === 0
    for (const writer of base.activeWriters) {
      if (writer.seenLength > writer.length) writersCaughtUp = false
      if (writer.core !== local) checkWriter(writer.core, writer.length)
    }

    const settled =
      current &&
      !this.suspended &&
      this.swarm?.dht?.online !== false &&
      !space.interrupted &&
      !space.error &&
      !space.pendingNotes?.size &&
      !space._journalOpening &&
      !space.journalFailed &&
      !space._replaying &&
      !space._replayBlocked &&
      !base.appending &&
      !base._draining &&
      writersCaughtUp
    const people = new Map(persons.map((person) => [person.personId, person]))
    const knownNets = new Set()
    const activeNets = new Map()
    for (const device of devices) {
      if (!device.net) continue
      knownNets.add(device.net)
      if (
        device.writer !== space.myWriter &&
        device.status === 'active' &&
        people.get(device.person)?.status === 'active'
      ) {
        activeNets.set(device.net, device)
      }
    }

    let connected = false
    const peers = []
    for (const [stream, status] of streams) {
      const net = hex(stream.remotePublicKey)
      const device = activeNets.get(net)
      if (!device && knownNets.has(net)) continue
      connected = true
      if (!device) continue
      const person = people.get(device.person)
      peers.push({
        displayName: person.displayName || (device.person === this.personId ? this.account.data.displayName || '' : ''),
        deviceLabel: device.label || '',
        upToDate: settled && status.delivered && status.system && status.caughtUp
      })
    }
    return { connected, peers }
  }

  async syncStatus() {
    const list = []
    for (const space of this.spaces.values()) {
      let name = space._registryEntry?.name || ''
      let activeOthers = 0
      let connection = { connected: false, peers: [] }
      let readFailed = false
      try {
        const { meta, devices, persons, current } = await this._syncDetails(space)
        if (meta) name = meta.name
        activeOthers = devices.filter((d) => d.status === 'active' && d.writer !== space.myWriter).length
        connection = this._syncPeers(space, devices, persons, current)
      } catch {
        readFailed = true
      }
      const { connected, peers } = connection
      let state
      if (space.interrupted) state = 'update-required'
      else if (space.error || readFailed) state = 'error'
      else if (this.suspended) state = 'paused'
      else if (activeOthers === 0) state = 'solo'
      else if (this.swarm?.dht?.online === false) state = 'offline'
      else if (!connected) state = this.now() < this._syncSearchUntil ? 'searching' : 'no-peers'
      else state = peers.some((peer) => peer.upToDate) ? 'up-to-date' : 'syncing'
      const seeder = this._seeders.get(space.id)
      const entry = { spaceId: space.id, name, state, activeOthers, peers }
      if (seeder) entry.attachments = { have: seeder.have.size, total: seeder.total }
      list.push(entry)
    }
    return list
  }

  async foldersList({ spaceId }) {
    const space = this._getSpace(spaceId)
    return reader.effectiveFolders(space.view)
  }

  async folderCreate({ spaceId, folderId, parentId, name, order }) {
    const space = this._getSpace(spaceId)
    const id = folderId || newId()
    const siblings = (await reader.effectiveFolders(space.view)).filter((f) => f.parentId === (parentId || null))
    if (siblings.some((f) => f.folderId !== id && f.name.toLowerCase() === name.toLowerCase())) {
      throw new PeerNotesError('NAME_TAKEN', 'A folder with this name already exists here.')
    }
    const last = siblings[siblings.length - 1]
    const ev = await space.write('folder.create', {
      folderId: id,
      parentId: parentId || null,
      name,
      order: order || orderBetween(last ? last.order : null, null)
    })
    const invalid = await space.view.get(K.invalid(ev.id))
    if (invalid) throw new PeerNotesError('INVALID_INPUT', invalid.value.reason)
    return { folderId: id }
  }

  async folderUpdate({ spaceId, folderId, name, parentId, order, color, icon, sort, view }) {
    const space = this._getSpace(spaceId)
    const fields = { folderId }
    if (name !== undefined) {
      const current = await reader.getFolder(space.view, folderId)
      const targetParent = parentId === undefined ? current?.parentId : parentId
      const siblings = await reader.effectiveFolders(space.view)
      if (
        siblings.some(
          (f) => f.folderId !== folderId && f.parentId === targetParent && f.name.toLowerCase() === name.toLowerCase()
        )
      ) {
        throw new PeerNotesError('NAME_TAKEN', 'A folder with this name already exists here.')
      }
      fields.name = name
    }
    if (parentId !== undefined) {
      await preserveOnMove(this, spaceId, 'folder', folderId, parentId)
      fields.parentId = parentId
    }
    if (order !== undefined) fields.order = order
    if (color !== undefined) fields.color = color
    if (icon !== undefined) fields.icon = icon
    if (sort !== undefined) fields.sort = sort
    if (view !== undefined) fields.view = view
    const ev = await space.write('folder.update', fields)
    const invalid = await space.view.get(K.invalid(ev.id))
    if (invalid) throw new PeerNotesError('INVALID_INPUT', invalid.value.reason)
    return {}
  }

  async folderDelete({ spaceId, folderId }) {
    const space = this._getSpace(spaceId)
    await space.write('folder.delete', { folderId })
    this._invalidateBacklinks(space)
    return {}
  }

  async folderRestore({ spaceId, folderId }) {
    const space = this._getSpace(spaceId)
    await space.write('folder.restore', { folderId })
    this._invalidateBacklinks(space)
    return {}
  }

  async notesList({ spaceId, folderId }) {
    const space = this._getSpace(spaceId)
    return reader.visibleFolderNotes(space.view, folderId)
  }

  async noteTitles({ spaceId }) {
    return reader.noteTitles(this._getSpace(spaceId).view)
  }

  async noteGet({ spaceId, noteId, commitPending }, mobile = false) {
    const space = this._getSpace(spaceId)
    // Mobile note actions need the last journaled edit before reading the view.
    if (commitPending === true) await this.commitNote(space, noteId)
    const note = await reader.getNote(space.view, noteId)
    if (!note) throw new PeerNotesError('NOT_FOUND', 'Note not found')
    const doc = await reader.loadNoteDoc(space.view, noteId)
    const body = doc ? doc.getText('md').toString() : ''
    // Android ink has its own live cursor. Avoid transferring the same notebook
    // as text, base64 Yjs state and a second full snapshot on editor mount.
    if (mobile && isInk(body)) {
      if (this.liveSync && space.openNotes.has(noteId)) {
        const current = await this.inkRead({ spaceId, noteId })
        return { ...note, body: current.body, inkCursor: current.cursor }
      }
      return { ...note, body }
    }
    const ydoc = doc ? b4a.toString(Y.encodeStateAsUpdate(doc), 'base64') : ''
    return { ...note, excerpt: note.excerpt || '', body, ydoc }
  }

  async notesBacklinks({ spaceId, noteId }) {
    const space = this._getSpace(spaceId)
    const note = await reader.getNote(space.view, noteId)
    if (!note) throw new PeerNotesError('NOT_FOUND', 'Note not found')
    // Cached documents can hold live edits that are not in the view yet. The rest are read
    // from the view, so a scan never pushes open notes out of the cache.
    const isLive = (id) => this.liveSync && this.cache.has(space.id, id)
    const loadText = (id) => (isLive(id) ? this.cache.text(space.id, id) : reader.getNoteText(space.view, id))
    const items = await reader.backlinksFor(space.view, space.id, noteId, loadText, isLive)
    return items.sort((a, b) => a.name.localeCompare(b.name) || a.noteId.localeCompare(b.noteId))
  }

  // Create a note and set its initial body. `update` is a base64 Yjs update.
  async noteCreate({ spaceId, folderId, name, order, update }, requireApplied = false) {
    const space = this._getSpace(spaceId)
    return this._createNote(space, newId(), { folderId, name, order, update }, requireApplied)
  }

  async _createNote(
    space,
    noteId,
    { folderId, name, order, update, author = 'user', beforeAppend },
    requireApplied = false
  ) {
    // One append: a note is never saved without its text, and it costs one storage write.
    const followUps = []
    let text = ''
    if (update) {
      followUps.push({ type: 'note.update', payload: { noteId, update } })
      try {
        text = this._textFromUpdate(update)
      } catch (err) {
        this.log('warn', 'create-extras-failed', { message: err.message })
      }
    }
    if (text !== '') {
      // history starts with the initial text; the list preview is stored with the note
      const version = { noteId, label: null, text: reader.encodeVersionText(text), author }
      followUps.push({ type: 'note.version', payload: version, optional: true })
      const excerpt = excerptOf(text, name || '')
      if (excerpt !== '') followUps.push({ type: 'note.excerpt', payload: { noteId, excerpt }, optional: true })
    }
    const ev = await space.write('note.create', { noteId, folderId, name: name || '', order: order || 'a0' }, 0, {
      requireApplied,
      beforeAppend,
      followUps
    })
    if (text !== '') this._lastSnap.set(space.id + noteId, ev.ts)
    this._invalidateBacklinks(space)
    return { noteId }
  }

  async inkPreview({ spaceId, noteId, line }) {
    const space = this._getSpace(spaceId)
    if (!space.live?.canPreview(noteId) || !space.openNotes.has(noteId) || line.length > 1024) return { sent: 0 }
    await this._requireLiveEditor(space)
    if (space.closing || !space.live || !space.openNotes.has(noteId)) return { sent: 0 }
    return { sent: space.live.publishPreview(noteId, line) }
  }

  async inkRead({ spaceId, noteId, cursor }) {
    const space = this._getSpace(spaceId)
    await space.syncReady
    if (this.liveSync) {
      this.cache.pin(spaceId, noteId)
      try {
        return readInk(await this.cache.get(spaceId, noteId), cursor)
      } finally {
        this.cache.unpin(spaceId, noteId)
      }
    }
    const body = await reader.getNoteText(space.view, noteId)
    if (!isInk(body)) throw new PeerNotesError('INVALID_INPUT', 'Expected a handwritten note')
    return { body }
  }

  async inkCreate({ spaceId, folderId, name }) {
    return this.noteCreateText({ spaceId, folderId, name, text: INK_HEADER }, true)
  }

  // `author: 'ai'` (+ optional `label`) records the text as it was BEFORE the
  // edit as an 'ai' version, whatever the snapshot gap, so the edit is revertable.
  async noteUpdate({ spaceId, noteId, update, author, label }, inkLine = undefined) {
    const space = this._getSpace(spaceId)
    if (!this.liveSync) {
      if (inkLine === undefined) return this._noteUpdateImmediate(space, { noteId, update, author, label })
      return this._queueNote(spaceId, noteId, async () => {
        await this._requireEditor(space)
        const doc = await reader.loadNoteDoc(space.view, noteId)
        try {
          return await this._noteUpdateImmediate(space, { noteId, update: inkDelta(doc, inkLine) })
        } finally {
          doc?.destroy()
        }
      })
    }
    await this._readyForWrites(space)
    const result = await this._queueNote(spaceId, noteId, async () => {
      if (author === 'ai' || author === 'import' || author === 'restore') {
        await this._commitNote(space, noteId)
        return { saved: Promise.resolve(await this._noteUpdateImmediate(space, { noteId, update, author, label })) }
      }
      await this._requireLiveEditor(space)
      if (inkLine !== undefined) {
        if (space.pendingNotes.get(noteId)?.bytes >= this.commitTiming.maxPendingBytes)
          await this._commitNote(space, noteId)
        update = inkDelta(await this.cache.get(spaceId, noteId), inkLine)
      }
      const check = validateEvent(
        { v: 2, type: 'note.update', id: newId(), sp: space.id, ts: 1, writer: space.myWriter, noteId, update },
        space.myWriter
      )
      if (!check.ok) throw new PeerNotesError('INVALID_INPUT', check.reason || 'invalid event')
      const buf = b4a.from(update, 'base64')
      let needsSave
      let pending = space.pendingNotes.get(noteId)
      this.cache.pin(spaceId, noteId)
      try {
        needsSave = await this.cache.applyForSave(spaceId, noteId, buf)
        if (needsSave) pending = this._pendingNote(space, noteId)
      } finally {
        this.cache.unpin(spaceId, noteId)
      }
      if (!needsSave) {
        // A timed-out RPC can retry an edit that is only in the cache. Wait
        // outside the note lock, including retrying a failed durable fallback.
        if (!pending) return { saved: Promise.resolve({ noteId }) }
        return { saved: this._editorSaved(space, noteId, Promise.all(pending.edits.map((edit) => edit.ready))) }
      }
      if (space.openNotes.has(noteId)) {
        try {
          space.live.publish(noteId, buf)
        } catch {
          this.log('warn', 'live-publish-skipped', {})
        }
      }
      pending.last = Date.now()
      const edit = { seq: null, buf, bytes: buf.length, ready: null }
      // Queue the append without holding the note lock through fsync: later
      // keystrokes can publish live and join the same journal sync group.
      edit.ready = (
        space.journalFailed
          ? Promise.resolve()
          : space.journal.append(noteId, update).then(({ seq }) => {
              edit.seq = seq
            })
      ).catch(() => {
        space.journalFailed = true
        this.log('warn', 'journal-unavailable', {})
      })
      pending.edits.push(edit)
      pending.bytes += edit.bytes
      this._scheduleCommit(space, noteId, pending)
      return { saved: this._editorSaved(space, noteId, edit.ready) }
    })
    return result.saved
  }

  async _editorSaved(space, noteId, ready) {
    await ready
    if (space.journalFailed) await this.commitNote(space, noteId)
    return { noteId }
  }

  async _noteUpdateImmediate(space, { noteId, update, author, label }) {
    await this._snapshotBefore(space, noteId, { author, label })
    await space.write('note.update', { noteId, update })
    if (this.liveSync) await this.cache.apply(space.id, noteId, b4a.from(update, 'base64'), 'local')
    this._scheduleExcerpt(space, noteId)
    this._invalidateBacklinks(space)
    return { noteId }
  }

  // Text-based convenience wrappers: convert plain Markdown to a full-state
  // Yjs update inside the core (so browser renderers don't need Yjs/base64).
  _textToUpdate(text) {
    const doc = new Y.Doc()
    doc.getText('md').insert(0, typeof text === 'string' ? text : '')
    return b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
  }

  _textFromUpdate(update) {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, b4a.from(update, 'base64'))
    return doc.getText('md').toString()
  }

  async noteCreateText({ spaceId, folderId, name, order, text }, requireApplied = false) {
    return this.noteCreate({ spaceId, folderId, name, order, update: this._textToUpdate(text) }, requireApplied)
  }

  // Whole-text replace expressed as a minimal diff (common prefix/suffix kept,
  // middle deleted + inserted) against the note's current Y.Text, so concurrent
  // edits merge instead of duplicating the whole body.
  // updateText calls for one note run one at a time, so the optional
  // `expectedText` compare-and-swap is atomic with the write that follows it.
  async noteUpdateText(params) {
    const space = this._getSpace(params.spaceId)
    await this._readyForWrites(space)
    return this._queueNote(params.spaceId, params.noteId, () => this._noteUpdateTextInner(params))
  }

  async _noteUpdateTextInner({ spaceId, noteId, text, author, label, expectedText, beforeAppend }, restoring = false) {
    const space = this._getSpace(spaceId)
    await this._commitNote(space, noteId)
    const next = typeof text === 'string' ? text : ''
    const doc = await reader.loadNoteDoc(space.view, noteId)
    if (typeof expectedText === 'string') {
      const current = doc ? doc.getText('md').toString() : ''
      if (current !== expectedText) throw new PeerNotesError('CONFLICT', 'Note changed since it was read')
    }
    if (!doc) {
      const update = this._textToUpdate(next)
      await space.write('note.update', { noteId, update }, 0, { beforeAppend })
      if (this.liveSync) await this.cache.apply(spaceId, noteId, b4a.from(update, 'base64'), 'local')
      await this._trySetExcerpt(space, noteId, next)
      this._invalidateBacklinks(space)
      return { noteId }
    }
    const ytext = doc.getText('md')
    const prev = ytext.toString()
    if (prev === next) return { noteId }
    if (beforeAppend) await beforeAppend()
    if (isInk(prev) && !(restoring && isInk(next)))
      throw new PeerNotesError('INVALID_INPUT', 'Use the handwriting editor to edit this note')
    await this._snapshotBefore(space, noteId, { text: prev, author, label, beforeAppend })
    let start = 0
    const max = Math.min(prev.length, next.length)
    while (start < max && prev.charCodeAt(start) === next.charCodeAt(start)) start++
    // do not split a surrogate pair at the boundary
    if (start > 0 && prev.charCodeAt(start - 1) >= 0xd800 && prev.charCodeAt(start - 1) <= 0xdbff) start--
    let endPrev = prev.length
    let endNext = next.length
    while (endPrev > start && endNext > start && prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)) {
      endPrev--
      endNext--
    }
    if (
      endPrev < prev.length &&
      endPrev > start &&
      prev.charCodeAt(endPrev - 1) >= 0xd800 &&
      prev.charCodeAt(endPrev - 1) <= 0xdbff
    ) {
      endPrev++
      endNext++
    }
    const before = Y.encodeStateVector(doc)
    doc.transact(() => {
      if (endPrev > start) ytext.delete(start, endPrev - start)
      if (endNext > start) ytext.insert(start, next.slice(start, endNext))
    })
    const delta = Y.encodeStateAsUpdate(doc, before)
    await space.write('note.update', { noteId, update: b4a.toString(delta, 'base64') }, 0, { beforeAppend })
    if (this.liveSync) await this.cache.apply(spaceId, noteId, delta, 'local')
    await this._trySetExcerpt(space, noteId, next)
    this._invalidateBacklinks(space)
    return { noteId }
  }

  // ---- history (docs/developers/note-history.md) -----------------------------------------

  async _canEdit(space) {
    return space.writable && (await space.myRole()) !== 'viewer'
  }

  async _requireEditor(space) {
    if (!(await this._canEdit(space))) throw new PeerNotesError('NOT_WRITABLE', 'This space is read-only for you')
  }

  async _writeSnapshot(space, noteId, text, { author = 'user', label = null, beforeAppend }) {
    const ev = await space.write('note.version', { noteId, label, text: reader.encodeVersionText(text), author }, 0, {
      beforeAppend
    })
    this._lastSnap.set(space.id + noteId, ev.ts)
    return ev
  }

  // Called BEFORE a text change is written. Auto rule: if the newest snapshot of
  // the note is >= 10 minutes old (or there is none), snapshot the text as it is
  // right now (= the end state of the previous editing burst). Never throws: a
  // failed snapshot must not fail the edit.
  async _snapshotBefore(space, noteId, { text, author, label, beforeAppend }) {
    try {
      const getText = async () => (typeof text === 'string' ? text : reader.getNoteText(space.view, noteId))
      if (author === 'ai') {
        if (!(await this._canEdit(space))) return
        const cleaned = typeof label === 'string' ? cleanLabel(label) : ''
        await this._writeSnapshot(space, noteId, await getText(), {
          author: 'ai',
          label: cleaned || 'Edited by AI',
          beforeAppend
        })
        return
      }
      const key = space.id + noteId
      const nowTs = this.now()
      let last = this._lastSnap.get(key)
      if (last !== undefined && nowTs - last < SNAPSHOT_GAP_MS) return
      const latest = await reader.latestVersion(space.view, noteId)
      if (latest && (last === undefined || latest.createdAt > last)) last = latest.createdAt
      if (last !== undefined && nowTs - last < SNAPSHOT_GAP_MS) {
        this._lastSnap.set(key, last)
        return
      }
      if (!(await this._canEdit(space))) return
      const current = await getText()
      // nothing worth keeping, or identical to the newest snapshot: just restart the gap
      if (current === '' || (latest && reader.decodeVersionText(latest.value) === current)) {
        this._lastSnap.set(key, nowTs)
        return
      }
      await this._writeSnapshot(space, noteId, current, {})
    } catch (err) {
      this.log('warn', 'snapshot-failed', { message: err.message })
    }
  }

  async noteHistorySummary({ spaceId, noteId }) {
    const space = this._getSpace(spaceId)
    if (!(await reader.getNote(space.view, noteId))) throw new PeerNotesError('NOT_FOUND', 'Note not found')
    return reader.historySummary(space.view, noteId)
  }

  async noteHistory({ spaceId, noteId }) {
    const space = this._getSpace(spaceId)
    if (!(await reader.getNote(space.view, noteId))) throw new PeerNotesError('NOT_FOUND', 'Note not found')
    const list = await reader.listVersions(space.view, noteId)
    return list.map((v) => ({
      versionId: v.versionId,
      createdAt: v.createdAt,
      deviceId: v.deviceId,
      deviceName: v.deviceName,
      kind: v.kind,
      label: v.label,
      size: v.size
    }))
  }

  async noteVersionGet({ spaceId, noteId, versionId }) {
    const space = this._getSpace(spaceId)
    const v = await reader.getVersion(space.view, noteId, versionId)
    if (!v) throw new PeerNotesError('NOT_FOUND', 'Version not found')
    return v
  }

  async noteSaveVersion(params) {
    const space = this._getSpace(params.spaceId)
    await this._readyForWrites(space)
    return this._queueNote(params.spaceId, params.noteId, async () => {
      await this._commitNote(space, params.noteId)
      return this._noteSaveVersionInner(params)
    })
  }

  async _noteSaveVersionInner({ spaceId, noteId, label }) {
    const space = this._getSpace(spaceId)
    await this._requireEditor(space)
    if (!(await reader.getNote(space.view, noteId))) throw new PeerNotesError('NOT_FOUND', 'Note not found')
    const text = await reader.getNoteText(space.view, noteId)
    const name = cleanLabel(label) || 'Saved version'
    const ev = await this._writeSnapshot(space, noteId, text, { label: name })
    const me = await space._myDevice()
    return {
      versionId: ev.id,
      noteId,
      createdAt: ev.ts,
      deviceId: ev.writer,
      deviceName: me ? me.label || '' : '',
      kind: 'named',
      label: name,
      size: b4a.byteLength(text)
    }
  }

  // Snapshots the current text first (kind 'restore') so the restore can be undone.
  async noteRestoreVersion(params) {
    const space = this._getSpace(params.spaceId)
    await this._readyForWrites(space)
    return this._queueNote(params.spaceId, params.noteId, async () => {
      await this._commitNote(space, params.noteId)
      return this._noteRestoreVersionInner(params)
    })
  }

  async _noteRestoreVersionInner({ spaceId, noteId, versionId }) {
    const space = this._getSpace(spaceId)
    await this._requireEditor(space)
    if (!(await reader.getNote(space.view, noteId))) throw new PeerNotesError('NOT_FOUND', 'Note not found')
    const v = await reader.getVersion(space.view, noteId, versionId)
    if (!v) throw new PeerNotesError('NOT_FOUND', 'Version not found')
    const current = await reader.getNoteText(space.view, noteId)
    const backup = await this._writeSnapshot(space, noteId, current, { author: 'restore', label: 'Before restore' })
    await this._noteUpdateTextInner({ spaceId, noteId, text: v.text }, true)
    return { noteId, restoredVersionId: versionId, backupVersionId: backup.id }
  }

  async noteCopyVersionAsNote({ spaceId, noteId, versionId }) {
    const space = this._getSpace(spaceId)
    await this._requireEditor(space)
    const note = await reader.getNote(space.view, noteId)
    if (!note) throw new PeerNotesError('NOT_FOUND', 'Note not found')
    const v = await reader.getVersion(space.view, noteId, versionId)
    if (!v) throw new PeerNotesError('NOT_FOUND', 'Version not found')
    const suffix = ' (copy)'
    const name = (note.name || '').slice(0, 200 - suffix.length) + suffix
    const created = await this.noteCreateText({ spaceId, folderId: note.folderId, name, text: v.text })
    return { noteId: created.noteId, folderId: note.folderId }
  }

  // ---- excerpts ----------------------------------------------------------

  // Store the note's list excerpt (a note.excerpt event) when it changed.
  async _setExcerpt(space, noteId, text) {
    const note = await reader.getNote(space.view, noteId)
    if (!note || note.deleted) return
    const ex = excerptOf(text, note.name)
    if (note.excerpt === ex || (note.excerpt === undefined && ex === '')) return
    if (!(await this._canEdit(space))) return
    await space.write('note.excerpt', { noteId, excerpt: ex })
  }

  async _trySetExcerpt(space, noteId, text) {
    try {
      await this._setExcerpt(space, noteId, text)
    } catch (err) {
      this.log('warn', 'excerpt-failed', { message: err.message })
    }
  }

  // For raw Yjs updates (editor): refresh in the background, coalescing bursts.
  _scheduleExcerpt(space, noteId) {
    const key = space.id + noteId
    const job = this._excerptJobs.get(key)
    if (job) {
      job.dirty = true
      return
    }
    const state = { dirty: false }
    this._excerptJobs.set(key, state)
    space.track(
      (async () => {
        try {
          do {
            state.dirty = false
            if (space.closing || !space.base) break
            await this._setExcerpt(space, noteId, await reader.getNoteText(space.view, noteId))
          } while (state.dirty)
        } catch (err) {
          this.log('warn', 'excerpt-failed', { message: err.message })
        } finally {
          this._excerptJobs.delete(key)
        }
      })()
    )
  }

  // ---- daily note --------------------------------------------------------

  // Deterministic 32-hex id so two devices that both create "Daily" / today's
  // note produce the same record (note.create / folder.create are idempotent).
  _dailyId(kind, spaceId, date) {
    return hex(crypto.hash(b4a.from(['peernotes', 'daily', kind, spaceId, date || ''].join('/'))).subarray(0, 16))
  }

  async dailyOpen({ spaceId, date }) {
    const space = this._getSpace(spaceId)
    let day = date
    if (day === undefined || day === null) {
      const d = new Date(this.now())
      day =
        d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof day === 'string' ? day : '')
    const check = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null
    if (
      !check ||
      check.getUTCFullYear() !== +m[1] ||
      check.getUTCMonth() !== +m[2] - 1 ||
      check.getUTCDate() !== +m[3]
    ) {
      throw new PeerNotesError('INVALID_INPUT', 'date is invalid')
    }
    // serialized per core so concurrent calls on one device never double-create
    const run = this._dailyQueue.then(() => this._dailyOpen(space, day))
    this._dailyQueue = run.catch(() => {})
    return run
  }

  async _dailyOpen(space, day) {
    const view = space.view
    const folders = await reader.listFolders(view)
    const dailies = folders.filter((f) => !f.deleted && f.parentId === null && f.name === DAILY_FOLDER_NAME)
    let folderId
    if (dailies.length > 0) {
      folderId = dailies.map((f) => f.folderId).sort()[0]
    } else {
      await this._requireEditor(space)
      folderId = this._dailyId('folder', space.id)
      if (folders.some((f) => f.folderId === folderId)) folderId = newId() // the derived one was deleted
      await space.write('folder.create', { folderId, parentId: null, name: DAILY_FOLDER_NAME, order: 'a0' })
    }
    const notes = await reader.listNotes(view)
    const existing = notes
      .filter((n) => n.folderId === folderId && !n.deleted && n.name === day)
      .sort((a, b) => a.createdAt - b.createdAt || (a.noteId < b.noteId ? -1 : 1))
    if (existing.length > 0) return { noteId: existing[0].noteId, folderId, created: false }
    await this._requireEditor(space)
    let noteId = this._dailyId('note', space.id, day)
    if (notes.some((n) => n.noteId === noteId)) noteId = newId() // the derived one was deleted or moved
    await this._createNote(space, noteId, { folderId, name: day, order: 'a0', update: this._textToUpdate('') })
    return { noteId, folderId, created: true }
  }

  async noteRename({ spaceId, noteId, name }) {
    const space = this._getSpace(spaceId)
    await space.write('note.meta', { noteId, name })
    this._invalidateBacklinks(space)
    return {}
  }

  async noteMove({ spaceId, noteId, folderId }, requireApplied = false) {
    const space = this._getSpace(spaceId)
    await preserveOnMove(this, spaceId, 'note', noteId, folderId)
    await space.write('note.meta', { noteId, folderId }, 0, { requireApplied })
    this._invalidateBacklinks(space)
    return {}
  }

  async notePin({ spaceId, noteId, pinned }) {
    const space = this._getSpace(spaceId)
    await space.write('note.meta', { noteId, pinned })
    this._invalidateBacklinks(space)
    return {}
  }

  async noteDelete(params, ifEmpty = false) {
    const space = this._getSpace(params.spaceId)
    await this._readyForWrites(space)
    return this._queueNote(params.spaceId, params.noteId, async () => {
      await this._commitNote(space, params.noteId)
      return this._noteDeleteInner(params, ifEmpty)
    })
  }

  async _noteDeleteInner({ spaceId, noteId }, ifEmpty) {
    const space = this._getSpace(spaceId)
    if (ifEmpty) {
      await this._requireEditor(space)
      // If peer edits arrive after the local check, this soft delete leaves the note restorable from Trash.
      const event = await space.write('note.delete', { noteId }, 0, {
        requireApplied: true,
        beforeAppend: async () => {
          // The note lock already flushed the journal. Check committed text and edits still in the live cache.
          const doc = await reader.loadNoteDoc(space.view, noteId)
          if (doc) {
            const hasEdits = doc.getText('md').length > 0 || doc.store.pendingStructs || doc.store.pendingDs
            doc.destroy()
            if (hasEdits) return false
          }
          return !this.liveSync || (await this.cache.text(spaceId, noteId)) === ''
        }
      })
      if (!event) return { deleted: false }
      this._invalidateBacklinks(space)
      const note = await reader.getNote(space.view, noteId)
      return { deleted: note?.deleted === true }
    }
    await space.write('note.delete', { noteId })
    this._invalidateBacklinks(space)
    return {}
  }

  async noteRestore({ spaceId, noteId }) {
    const space = this._getSpace(spaceId)
    await space.write('note.restore', { noteId })
    this._invalidateBacklinks(space)
    return {}
  }

  async noteVersion(params) {
    const space = this._getSpace(params.spaceId)
    await this._readyForWrites(space)
    return this._queueNote(params.spaceId, params.noteId, async () => {
      await this._commitNote(space, params.noteId)
      return this._noteVersionInner(params)
    })
  }

  async _noteVersionInner({ spaceId, noteId, label, text, author }) {
    const space = this._getSpace(spaceId)
    await space.write('note.version', { noteId, label: label || null, text, author: author || 'user' })
    this._invalidateBacklinks(space)
    return {}
  }

  // Only the account's Personal space can hold the user's theme library.
  // Keep this interface narrower than theme.put (no CSS or arbitrary tokens).
  async personalThemes(action, { themeId, name, colours, font } = {}) {
    const space = await this.account.resolvePersonal()
    if (!space) throw new PeerNotesError('NOT_READY', 'Personal space not ready')
    if (action === 'list') {
      return (await reader.listThemes(space.view))
        .filter(({ theme }) => theme.mode === 'both' && typeof theme.colours === 'string')
        .map(({ themeId, theme }) => ({ themeId, name: theme.name, colours: theme.colours, font: theme.font }))
    }
    if (action === 'remove') {
      await space.write('theme.remove', { themeId })
      return {}
    }
    if (
      !name.trim() ||
      name.length > 36 ||
      /[\r\n]/.test(name) ||
      !/^[\da-f]{48}$/i.test(colours) ||
      !['serif', 'sans', 'mono'].includes(font)
    ) {
      throw new PeerNotesError('INVALID_INPUT', 'Invalid theme')
    }
    const id = themeId || newId()
    await space.write('theme.put', { themeId: id, theme: { name: name.trim(), mode: 'both', colours, font } })
    return { themeId: id }
  }

  async settingPut({ spaceId, key, value }) {
    const space = this._getSpace(spaceId)
    await space.write('settings.put', { key, value })
    return {}
  }

  async settingGet({ spaceId, key }) {
    const space = this._getSpace(spaceId)
    const s = await reader.getSetting(space.view, key)
    return s ? s.value : null
  }

  // Per-server MCP permissions. Deliberately narrow: the
  // renderer can only touch `device.<id>.mcp`, never arbitrary Personal settings.
  async deviceMcpGet({ deviceId }) {
    const personal = await this.account.resolvePersonal()
    if (!personal) throw new PeerNotesError('NOT_READY', 'Personal space not ready')
    return normalizeDeviceMcp(await this.settingGet({ spaceId: personal.id, key: deviceMcpKey(deviceId) }))
  }

  async deviceMcpSet({ deviceId, value }) {
    if (!isPlainObject(value) || typeof value.enabled !== 'boolean' || !isPlainObject(value.spaces)) {
      throw new PeerNotesError('INVALID_INPUT', 'value is invalid')
    }
    for (const [spaceId, level] of Object.entries(value.spaces)) {
      if (!this.spaces.has(spaceId)) throw new PeerNotesError('INVALID_INPUT', 'Unknown space: ' + spaceId)
      if (!MCP_LEVELS.includes(level)) throw new PeerNotesError('INVALID_INPUT', 'Access level is invalid')
    }
    const personal = await this.account.resolvePersonal()
    if (!personal) throw new PeerNotesError('NOT_READY', 'Personal space not ready')
    const { devices } = await this.account.devices()
    if (!devices.some((d) => d.deviceId === deviceId && d.kind === 'server')) {
      throw new PeerNotesError('NOT_FOUND', 'Server device not found')
    }
    const next = normalizeDeviceMcp(value)
    await this.settingPut({ spaceId: personal.id, key: deviceMcpKey(deviceId), value: next })
    return next
  }

  // Attachments: content-addressed via BLAKE2b-256, deduped by
  // hash, bytes stored in the space's Hyperblobs core.
  async attachmentPut({
    spaceId,
    name,
    mime,
    data,
    stored = 'raw',
    thumb = null,
    width = null,
    height = null,
    duration = null
  }) {
    const space = this._getSpace(spaceId)
    if (!space.blobs) throw new PeerNotesError('INTERNAL', 'Blob storage unavailable')
    const bytes = b4a.from(data, 'base64')
    const hash = hex(crypto.hash(bytes))

    const existing = await reader.getAttachment(space.view, hash)
    if (existing && !existing.deleted) return { hash, alreadyStored: true }

    const loc = await space.blobs.put(bytes)
    const blob = b4a.toString(b4a.from(JSON.stringify({ ...loc, e: 1 })), 'base64')

    await space.write('attachment.add', {
      hash,
      name,
      mime,
      size: bytes.byteLength,
      stored,
      blob,
      blobsKey: space.blobsKey,
      thumb,
      ...(width !== null ? { width } : {}),
      ...(height !== null ? { height } : {}),
      ...(duration !== null ? { duration } : {})
    })
    return { hash, alreadyStored: false }
  }

  async attachmentGet({ spaceId, hash, timeoutMs }) {
    const space = this._getSpace(spaceId)
    const att = await reader.getAttachment(space.view, hash)
    if (!att) throw new PeerNotesError('NOT_FOUND', 'Attachment not found')
    if (!space.blobs) throw new PeerNotesError('INTERNAL', 'Blob storage unavailable')

    // Read from the blob core named by the record, not always this device's.
    // For another device's core the bytes arrive over replication, so wait a
    // bounded time; a timeout / missing block must surface as NOT_FOUND rather
    // than hang (the editor shows the placeholder and retries later).
    const remote = !!att.blobsKey && att.blobsKey !== space.blobsKey
    if (remote && !withinBlobCap(att.size, this.maxBlobBytes))
      throw new PeerNotesError('NOT_FOUND', 'Attachment is above the download size cap')
    const timeout = timeoutMs !== undefined ? timeoutMs : remote ? 15000 : undefined

    const bytes = await space.attachmentBytes(att, { timeout })
    if (!bytes) throw new PeerNotesError('NOT_FOUND', 'Blob not available')
    return {
      hash: att.hash,
      name: att.name,
      mime: att.mime,
      size: att.size,
      stored: att.stored,
      thumb: att.thumb,
      width: att.w,
      height: att.h,
      duration: att.duration,
      deleted: att.deleted,
      data: b4a.toString(bytes, 'base64')
    }
  }

  async attachmentsList({ spaceId }) {
    const space = this._getSpace(spaceId)
    return reader.listAttachments(space.view)
  }

  async attachmentMetadata({ spaceId }) {
    return reader.attachmentMetadata(this._getSpace(spaceId).view)
  }

  async attachmentDelete({ spaceId, hash }) {
    const space = this._getSpace(spaceId)
    await space.write('attachment.delete', { hash })
    return {}
  }

  async storageStats({ spaceId }) {
    return storageStats(this, spaceId)
  }

  async exportSpace({ spaceId }) {
    return exportSpace(this, spaceId)
  }

  async exportNote({ spaceId, noteId }) {
    return exportNote(this, spaceId, noteId)
  }

  async importFolder({ spaceId, files }) {
    return importMarkdownFolder(this, spaceId, files)
  }

  // Git backup manager (desktop only). '#backup' maps to a stub under the
  // "bare" condition (package.json imports), so the Android worklet bundle never
  // contains isomorphic-git or node:child_process.
  get backup() {
    if (!this._backup) {
      if (this.platform === 'android')
        throw new PeerNotesError('NOT_READY', 'Git backup is not available on this platform')
      const { BackupManager } = require('#backup')
      // Backup restore predates author metadata and uses raw notes.update for
      // imported bodies. Give that caller the immediate import strategy while
      // leaving editor calls on the journalled path.
      const core = this.liveSync
        ? new Proxy(this, {
            get: (target, key) =>
              key === 'noteUpdate'
                ? (params) => target.noteUpdate({ ...params, author: 'import' })
                : Reflect.get(target, key)
          })
        : this
      this._backup = new BackupManager(core, { appVersion: core.versions.appVersion, ...this.backupOptions })
    }
    return this._backup
  }

  // ---- accounts (RPC surface) ----

  async accountLinkCreate() {
    const space = await this.account.resolvePersonal()
    if (!space) throw new PeerNotesError('NOT_READY', 'Personal space not ready')
    return this._linkCreate({ spaceId: space.id, role: 'admin', account: true })
  }

  async accountLinkJoin({ code, deviceName }) {
    return this.joinWithCode({ code, account: true, deviceName })
  }

  async recoveryKit() {
    return buildRecoveryKit(this)
  }

  // Scheduler RPCs
  async appNetworkChanged(params) {
    if (this.scheduler) this.scheduler.networkChanged(params || {})
    return {}
  }

  async appWake() {
    if (this.scheduler) this.scheduler.trigger('wake')
    return {}
  }

  async syncSearchNow() {
    if (this.scheduler) this.scheduler.searchNow()
    return {}
  }
}

// Device kind derived from the stored platform. Pure UI
// data: never persisted on its own, always computed from the device's platform.
function deviceKind(platform) {
  if (platform === 'windows' || platform === 'linux' || platform === 'macos') return 'desktop'
  if (platform === 'android' || platform === 'ios') return 'phone'
  if (platform === 'server') return 'server'
  return 'unknown'
}

// Decide whether a pair request names an already-active person and must be refused.
// Allowed: no active person; account-link invite for our own account person; or an
// idempotent retry (same writerKey already bound to that same person via this invite).
function shouldRejectExistingPerson({ rec, writerKey, personId, selfPersonId, personActive, existingDevicePerson }) {
  if (!personActive) return false
  if (rec && rec.account === true && personId === selfPersonId) return false
  if (rec && rec.usedBy === writerKey && existingDevicePerson === personId) return false
  return true
}

module.exports = SpacesCore
module.exports.shouldRejectExistingPerson = shouldRejectExistingPerson
module.exports.deviceKind = deviceKind
