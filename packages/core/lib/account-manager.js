const b4a = require('b4a')
const path = require('#path')
const Protomux = require('protomux')
const c = require('compact-encoding')
const crypto = require('hypercore-crypto')
const Autobase = require('autobase')
const fsx = require('./fsx')
const reader = require('./reader')
const Space = require('./space')
const A = require('./account')
const { saveIdentity, loadIdentity } = require('./identity-store')
const { PeerNotesError } = require('./errors')
const { newId, hex } = require('./ids')
const { cleanLabel } = require('./schema')

// Accounts. One person identity (the account seed) shared by all
// devices; everything device-unique (autobase writer keys, swarm key) stays
// per device. See docs/developers/accounts.md.

const ACCOUNT_PROTOCOL = 'peernotes/account/1'
// Personal-space setting key that asks a removed device to erase itself.
const ERASE_KEY_PREFIX = 'device.erase.'
const ERASE_PROTOCOL = 'peernotes/erase/1'
const ERASE_GRACE_MS = 5000
const WELCOME_NOTE_NAME = 'Welcome to PeerNotes'
const RECONCILE_DEBOUNCE_MS = 1500
const RESTORE_RETRY_MS = 15000

class AccountManager {
  constructor(core) {
    this.core = core
    this.file = path.join(core.storageDir, 'account.json')
    this.data = {
      version: 1,
      phraseShown: false,
      phraseSaved: false,
      displayName: '',
      deviceName: '',
      restore: null,
      lastSeen: {},
      chain: null,
      topicKey: null,
      seedWriters: []
    }
    this._deviceKey = null
    this.discovery = null
    this.topicKey = null
    this.channels = new Set()
    this.presence = new Map() // personal writer -> { count, lastSeen }
    this.blocked = new Set() // swarm public keys (hex) of removed devices
    this.eraseRequests = new Map() // swarm public key (hex) of a removed device -> its Personal writer, erase requested
    this._reconcileTimer = null
    this._reconciling = false
    this._again = false
    this._retryTimer = null
    this._finalizing = false
    this._stopped = false
  }

  // ---- persistence (no secrets here; the seed lives only in secrets/identity.json) ----

  load() {
    let d = null
    try {
      d = fsx.readJson(this.file, null)
    } catch (err) {
      if (err.message !== 'corrupt') throw err
      this.core.log('warn', 'account-corrupt')
    }
    if (d && typeof d === 'object') this.data = { ...this.data, ...d }
    if (!this.data.lastSeen || typeof this.data.lastSeen !== 'object') this.data.lastSeen = {}
    if (!Array.isArray(this.data.seedWriters)) this.data.seedWriters = []
  }

  save() {
    fsx.writeJsonAtomic(this.file, this.data)
  }

  changed(reason) {
    if (this.core.opened) this.core.emit('event', 'account.changed', { reason })
  }

  get deviceLabel() {
    return this.data.deviceName || ''
  }

  get seed() {
    return A.seedOf(this.core.identity)
  }

  // ---- device keys ----

  get hasSeed() {
    return A.hasSeed(this.core.identity)
  }

  get _deviceFile() {
    return path.join(this.core.storageDir, 'secrets', 'device.json')
  }

  // This device's own key pair (created on first use, kept in the encrypted store).
  deviceKeyPair() {
    if (this._deviceKey) return this._deviceKey
    let kp = loadIdentity(this._deviceFile, this.core.secretsCodec, this.core.log)
    if (!kp || !kp.secretKey) {
      kp = crypto.keyPair()
      saveIdentity(this._deviceFile, kp, this.core.secretsCodec)
    }
    this._deviceKey = kp
    return kp
  }

  // A fresh key pair for a new link: replaces any previous device key.
  newDeviceKeyPair() {
    const kp = crypto.keyPair()
    saveIdentity(this._deviceFile, kp, this.core.secretsCodec)
    this._deviceKey = kp
    return kp
  }

  _noteWriter(list, writer) {
    if (!writer || this.data[list].includes(writer)) return false
    this.data[list].push(writer)
    if (this.data[list].length > 200) this.data[list].shift()
    return true
  }

  // writer -> true (active device of this person) | false (removed / other person) | null (unknown)
  async _activeLookup() {
    const p = this.personal()
    if (!p || !p.view) return null
    const map = new Map()
    for (const d of await reader.listDevices(p.view))
      map.set(d.writer, d.status === 'active' && d.person === this.core.personId)
    return (writer) => (map.has(writer) ? map.get(writer) : null)
  }

  // Checks a device-key proof's chain for `writer`. Returns the leaf certificate or null.
  async _verifyDeviceChain(chain, writer) {
    const lookup = await this._activeLookup()
    const leaf = A.verifyChain(chain, this.core.personId, lookup)
    if (!leaf || leaf.writer !== writer) return null
    return leaf
  }

  // The chain to hand to a device this one links: our own chain (or none for a
  // seed holder) plus a new certificate for (deviceKey, writer).
  issueLinkChain(deviceKey, writer) {
    const core = this.core
    if (this.hasSeed) return [A.issueCert(core.identity, core.personId, deviceKey, writer)]
    const own = this.data.chain
    if (!Array.isArray(own) || own.length === 0)
      throw new PeerNotesError('NO_ACCOUNT_KEY', "This device can't add devices yet")
    if (own.length >= A.MAX_CHAIN)
      throw new PeerNotesError('NO_ACCOUNT_KEY', 'Add the device from your first device instead')
    return [...own, A.issueCert(this.deviceKeyPair(), core.personId, deviceKey, writer)]
  }

  // Joiner side of a link without the seed: keep only the public identity.
  async adoptCertified({ person, topicKey, chain }) {
    this._setIdentity({ publicKey: b4a.from(person, 'hex'), secretKey: null })
    this.data.chain = chain
    this.data.topicKey = topicKey
    this.save()
    this._join()
  }

  // "Remove the account key from this device".
  async dropAccountKey() {
    if (!this.hasSeed) return { removed: false, hasAccountKey: false }
    const p = this.personal()
    if (!p || !p.writable) throw new PeerNotesError('NOT_READY', 'Your Personal space is not ready yet')
    const status = await this.status()
    const lookup = await this._activeLookup()
    const otherSeed = this.data.seedWriters.some((w) => w !== p.myWriter && lookup && lookup(w) === true)
    if (!status.phraseSaved && !otherSeed) {
      throw new PeerNotesError(
        'LAST_ACCOUNT_KEY',
        'Save your recovery phrase or a recovery file first. This is the only device with your account key'
      )
    }
    const kp = this.newDeviceKeyPair()
    const chain = [A.issueCert(this.core.identity, this.core.personId, b4a.toString(kp.publicKey, 'hex'), p.myWriter)]
    const seed = this.seed
    try {
      this.data.topicKey = hex(A.accountTopic(seed))
    } finally {
      seed.fill(0)
    }
    this.data.chain = chain
    this.save()
    const old = this.core.identity
    this._setIdentity({ publicKey: b4a.from(old.publicKey), secretKey: null })
    if (old.secretKey) old.secretKey.fill(0)
    this._join()
    this.changed('account-key')
    return { removed: true, hasAccountKey: false }
  }

  // ---- lifecycle ----

  async start() {
    this._stopped = false
    const r = this.data.restore
    if (r && r.state === 'adopting') {
      r.state = r.target === this.core.personId ? 'waiting' : 'interrupted'
      this.save()
    }
    this._join()
    await this.resolvePersonal()
    if (r && r.state === 'cancelling') {
      await this.restoreCancel()
      this.scheduleReconcile()
      return
    }
    await this._refreshBlocked()
    if (r && r.state !== 'interrupted') {
      // restart during a restore: resume waiting / finishing
      const space = this.personal()
      if (space) this._watchRestore(space)
      else this._startRetry()
    }
    this.scheduleReconcile()
  }

  stop() {
    this._stopped = true
    if (this._reconcileTimer) {
      clearTimeout(this._reconcileTimer)
      this._reconcileTimer = null
    }
    if (this._retryTimer) {
      clearInterval(this._retryTimer)
      this._retryTimer = null
    }
    for (const ch of this.channels) {
      try {
        ch.channel.close()
      } catch {
        // Channel close failure can leave an account channel attached.
      }
    }
    this.channels.clear()
    if (this.discovery) {
      try {
        this.discovery.destroy()
      } catch {
        // A synchronous failure can leave discovery active until swarm shutdown.
      }
      this.discovery = null
    }
    this.presence.clear()
  }

  _join() {
    if (!this.core.swarm) return
    if (this.discovery) {
      try {
        this.discovery.destroy()
      } catch {
        // A synchronous failure can leave the old topic active after rejoining.
      }
      this.discovery = null
    }
    if (this.hasSeed) {
      const seed = this.seed
      try {
        this.topicKey = A.accountTopic(seed)
      } finally {
        seed.fill(0)
      }
    } else if (typeof this.data.topicKey === 'string' && /^[0-9a-f]{64}$/.test(this.data.topicKey)) {
      this.topicKey = b4a.from(this.data.topicKey, 'hex')
    } else {
      this.topicKey = null
      return
    }
    this.discovery = this.core.swarm.join(this.topicKey, { client: true, server: true })
    for (const ch of this.channels) {
      try {
        ch.channel.close()
      } catch {
        // An old account channel may remain open after the rejoin.
      }
    }
    this.channels.clear()
    for (const conn of this.core.conns) this.attach(conn)
  }

  refresh() {
    if (this.discovery) this.discovery.refresh({ client: true, server: true }).catch(() => {})
  }

  personal() {
    for (const space of this.core.spaces.values()) {
      if (space._isPersonal) return space
    }
    return null
  }

  async resolvePersonal() {
    for (const space of this.core.spaces.values()) {
      if (space._isPersonal === undefined) {
        const meta = space.view ? await reader.getMeta(space.view) : null
        if (meta) space._isPersonal = meta.kind === 'personal'
      }
    }
    return this.personal()
  }

  // ---- fresh check ----

  async isFresh() {
    const spaces = [...this.core.spaces.values()]
    if (spaces.length > 1) return false
    for (const space of spaces) {
      const meta = await reader.getMeta(space.view)
      if (!meta || meta.kind !== 'personal') return false
      const devices = (await reader.listDevices(space.view)).filter((d) => d.status === 'active')
      if (devices.length > 1) return false
      const folders = await reader.listFolders(space.view)
      if (folders.some((f) => f.name !== 'Notes')) return false
      const notes = await reader.listNotes(space.view)
      if (notes.some((n) => n.name !== WELCOME_NOTE_NAME || n.seq > 1)) return false
      if ((await reader.listAttachments(space.view)).length > 0) return false
    }
    return true
  }

  async assertFresh() {
    if (this.data.restore || !(await this.isFresh())) {
      throw new PeerNotesError('NOT_FRESH', 'This device already has notes. Link or restore only on a new device')
    }
  }

  // ---- identity adoption ----

  _setIdentity(kp) {
    saveIdentity(path.join(this.core.storageDir, 'secrets', 'identity.json'), kp, this.core.secretsCodec)
    this.core.identity = kp
  }

  async adoptSeed(seed) {
    this._setIdentity(A.identityFromSeed(seed))
    this.data.chain = null
    this.data.topicKey = null
    this.save()
    this._join()
  }

  async dropSpace(space) {
    const core = this.core
    core.spaces.delete(space.id)
    const entry = space._registryEntry
    try {
      await space.close()
    } catch {
      // Space resources may remain open while registry cleanup proceeds.
    }
    if (space.member) {
      try {
        await space.member.close()
      } catch {
        // The pairing member may remain active after the space is dropped.
      }
    }
    if (space.discovery) {
      try {
        await space.discovery.destroy()
      } catch {
        // Space discovery may remain active until the swarm closes.
      }
      space.discovery = null
    }
    if (entry) {
      core.registry.removeNotebook(entry.localId)
      core.registry.removeSecret(entry.localId)
      core.registry.removeInvites(entry.localId)
    }
    core.emit('event', 'spaces.changed', {})
  }

  async dropAllSpaces() {
    for (const space of [...this.core.spaces.values()]) await this.dropSpace(space)
  }

  // ---- RPCs ----

  // Reveals the 24 words. Only ever called on an explicit request (confirm === true);
  // the words are returned to the caller and never logged or stored here.
  async phraseGet() {
    const seed = this.seed
    try {
      const words = A.seedToWords(seed)
      if (!this.data.phraseShown) {
        this.data.phraseShown = true
        this.save()
        this.changed('phrase-shown')
      }
      return { words }
    } finally {
      seed.fill(0)
    }
  }

  _needConfirm(confirm) {
    if (confirm !== true) throw new PeerNotesError('INVALID_INPUT', 'Showing the recovery phrase needs confirm: true')
  }

  // First reveal: creates the phrase for this identity (the phrase IS the identity seed,
  // so for a pre-existing identity this "creates" the phrase of the key it already has).
  async createPhrase({ confirm } = {}) {
    this._needConfirm(confirm)
    const res = await this.phraseGet()
    return { ...res, created: !this.data.phraseSaved }
  }

  async showPhrase({ confirm } = {}) {
    this._needConfirm(confirm)
    return this.phraseGet()
  }

  // Checks words typed back by the person against this account's seed. A correct
  // phrase marks it saved. Never returns the expected words.
  async verifyPhrase({ words }) {
    const typed = A.wordsToSeed(words) // throws INVALID_PHRASE with the offending word
    const seed = this.seed
    let ok
    try {
      ok = typed.byteLength === seed.byteLength && b4a.equals(typed, seed)
    } finally {
      typed.fill(0)
      seed.fill(0)
    }
    if (ok) await this.phraseMarkSaved()
    return { ok }
  }

  async devices() {
    const st = await this.status()
    return { devices: st.devices }
  }

  // erase: also ask the removed device to erase its data when it next connects.
  // Recorded as a plain setting so older apps still apply the removal itself.
  async stopSyncing({ deviceId, erase = false }) {
    const p = await this.resolvePersonal()
    const target = p ? await reader.getDevice(p.view, deviceId) : null
    const result = await this.deviceRemove({ deviceId })
    if (erase && p && p.writable) {
      try {
        await p.write('settings.put', {
          key: ERASE_KEY_PREFIX + deviceId,
          value: { net: (target && target.net) || null, at: Date.now() }
        })
      } catch (err) {
        this.core.log('warn', 'erase-request-error', { message: err.message })
      }
      await this._refreshBlocked()
    }
    return { ...result, eraseRequested: !!erase }
  }

  // ---- log out of this device ----

  // Removes this device from the account (Personal and every shared space it
  // writes to), waits for another device of the account to receive that, then
  // erases all local data.
  async logout({ force = false, confirm } = {}) {
    const core = this.core
    const p = await this.resolvePersonal()
    const otherDevices = async () =>
      p
        ? (await reader.listDevices(p.view)).filter(
            (d) => d.person === core.personId && d.status === 'active' && d.writer !== p.myWriter
          )
        : []
    const others = await otherDevices()
    if (others.length === 0) {
      if (confirm !== 'erase') return { erased: false, lastDevice: true, phraseSaved: !!this.data.phraseSaved }
      await core.eraseLocal()
      return { erased: true, lastDevice: true }
    }

    const notDelivered = { erased: false, removalDelivered: false }
    const me = await reader.getDevice(p.view, p.myWriter)
    let deviceRemoved = me?.status === 'removed'
    if (deviceRemoved && !force) return { ...notDelivered, deviceRemoved }

    const shared = [...core.spaces.values()].filter((space) => space !== p)
    const withoutDelivery = async () => {
      if (deviceRemoved) return { ...notDelivered, deviceRemoved }
      for (const space of shared) {
        if (space.closing) continue
        const device = await space._myDevice()
        if (device?.status !== 'removed' || space.closing) continue
        const person = await reader.getPerson(space.view, device.person)
        if (person?.status !== 'removed') return { ...notDelivered, deviceRemoved: true }
      }
      return notDelivered
    }

    const nets = new Set(others.map((d) => d.net).filter(Boolean))
    const connected = async () => {
      const active = await otherDevices()
      const activeNets = new Set(active.map((d) => d.net).filter(Boolean))
      // Older device records can lack a network key.
      for (const ch of this.channels) {
        if (ch.verified && !ch.channel.closed && active.some((d) => d.writer === ch.writer && !d.net)) {
          activeNets.add(hex(ch.conn.remotePublicKey))
        }
      }
      for (const net of activeNets) nets.add(net)
      return [...core.conns].some(
        (conn) => !conn.destroyed && conn.remotePublicKey && activeNets.has(hex(conn.remotePublicKey))
      )
    }
    if (!force) {
      const deadline = Date.now() + Math.min(core.logoutDeliveryMs, 3000)
      while (!(await connected())) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) return withoutDelivery()
        await new Promise((resolve) => setTimeout(resolve, Math.min(200, remaining)))
      }
    }

    if (p.writable && me?.status === 'active') {
      // Recheck at the first append. Once a removal is written, finish removing this device.
      let removalWritten = false
      const beforeAppend = () => force || removalWritten || connected()
      for (const space of [...shared, p]) {
        if (!space.writable || space.closing) continue
        try {
          const target = space.myWriter
          const sd = await reader.getDevice(space.view, target)
          if (sd?.status !== 'active') continue
          if (!(await space.write('device.remove', { target }, 0, { beforeAppend }))) return withoutDelivery()
          removalWritten = true
          const after = await reader.getDevice(space.view, target)
          if (after?.status === 'removed') deviceRemoved = true
        } catch (err) {
          if (space === p && !deviceRemoved) throw err
          core.log('warn', 'logout-space-remove-error')
        }
      }
    }
    const after = await reader.getDevice(p.view, p.myWriter)
    if (after?.status !== 'removed' && !force) {
      const result = await withoutDelivery()
      return result.deviceRemoved ? result : { ...result, reason: 'not-removeable' }
    }
    const deliveryNets = force && !nets.size ? null : nets
    const deadline = Date.now() + core.logoutDeliveryMs
    let delivered = core._deliveredTo(p, deliveryNets)
    while (!delivered && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200))
      delivered = core._deliveredTo(p, deliveryNets)
    }
    if (!delivered && !force) return { ...notDelivered, deviceRemoved: true }
    await core.eraseLocal()
    return { erased: true, removalDelivered: delivered }
  }

  // Saves the account seed as a password-protected recovery file (returned to the
  // caller, which writes it). Counts as a saved backup, like a verified phrase.
  async recoveryFileCreate({ password }) {
    A.checkRecoveryPassword(password)
    const seed = this.seed
    let file
    try {
      file = await A.encryptRecoveryFile(seed, password)
    } finally {
      seed.fill(0)
    }
    await this.phraseMarkSaved()
    return { file }
  }

  async phraseMarkSaved() {
    this.data.phraseSaved = true
    this.save()
    const p = this.personal()
    if (p && p.writable) {
      try {
        await p.write('settings.put', { key: 'account.phraseSaved', value: true })
      } catch (err) {
        this.core.log('warn', 'phrase-saved-sync-error', { message: err.message })
      }
    }
    this.changed('phrase-saved')
    return {}
  }

  async profileSet(params) {
    if (
      !params ||
      typeof params !== 'object' ||
      Array.isArray(params) ||
      (params.displayName === undefined && params.deviceName === undefined)
    ) {
      throw new PeerNotesError('INVALID_INPUT', 'displayName or deviceName is required')
    }
    const { displayName, deviceName } = params
    const p = await this.resolvePersonal()
    if (displayName !== undefined) {
      if (!p || !p.writable) throw new PeerNotesError('NOT_WRITABLE', 'Not writable')
      const name = cleanLabel(displayName)
      await p.write('settings.put', { key: 'account.displayName', value: name })
      this.data.displayName = name
    }
    if (deviceName !== undefined) {
      const name = cleanLabel(deviceName)
      if (!name) throw new PeerNotesError('INVALID_INPUT', 'name is invalid')
      this.data.deviceName = name
      this.data.deviceNameLocal = { name, at: Date.now() }
      this.save()
      await this.ensureAnnounced()
    }
    this.save()
    this.scheduleReconcile()
    this.changed('profile')
    return {}
  }

  async status() {
    const core = this.core
    const p = await this.resolvePersonal()
    // Lazy require: core.js requires this module at load time, so a top-level
    // require('./core') would capture core.js's exports before they are assigned.
    const { deviceKind } = require('./core')
    let phraseSaved = !!this.data.phraseSaved
    let displayName = this.data.displayName
    const devices = []
    if (p) {
      const setting = await reader.getSetting(p.view, 'account.displayName')
      if (setting) displayName = setting.value
      if (!phraseSaved) {
        const s = await reader.getSetting(p.view, 'account.phraseSaved')
        if (s && s.value === true) phraseSaved = true
      }
      const person = await reader.getPerson(p.view, core.personId)
      if (!setting && !displayName && person && person.displayName) displayName = person.displayName
      for (const d of await reader.listDevices(p.view)) {
        if (d.person !== core.personId || d.status !== 'active') continue
        const thisDevice = d.writer === p.myWriter
        const pres = this.presence.get(d.writer)
        const seen = Math.max(
          d.lastTs || 0,
          this.data.lastSeen[d.writer] || 0,
          pres ? pres.lastSeen : 0,
          thisDevice ? Date.now() : 0
        )
        const platform = d.platform || (thisDevice ? core.platform : null)
        devices.push({
          deviceId: d.writer,
          name: d.label || '',
          platform,
          kind: deviceKind(platform),
          thisDevice,
          online: thisDevice || !!(pres && pres.count > 0),
          lastSeen: seen
        })
      }
    }
    const r = this.data.restore
    const account = {
      state: r
        ? r.state === 'interrupted'
          ? 'interrupted'
          : r.state === 'waiting'
            ? 'waiting-for-devices'
            : 'restoring'
        : 'ready',
      since: r ? r.startedAt : null
    }
    return {
      personId: core.personId,
      displayName,
      deviceName: this.data.deviceName || core._defaultDeviceLabel(),
      phraseShown: !!this.data.phraseShown,
      phraseSaved,
      hasAccountKey: this.hasSeed,
      account,
      devices
    }
  }

  async deviceRename({ deviceId, name }) {
    const p = await this.resolvePersonal()
    if (!p || !p.writable) throw new PeerNotesError('NOT_WRITABLE', 'Not writable')
    const d = await reader.getDevice(p.view, deviceId)
    if (!d || d.status !== 'active' || d.person !== this.core.personId)
      throw new PeerNotesError('NOT_FOUND', 'Device not found')
    const label = cleanLabel(name)
    if (!label) throw new PeerNotesError('INVALID_INPUT', 'name is invalid')
    if (deviceId === p.myWriter) {
      this.data.deviceName = label
      this.data.deviceNameLocal = { name: label, at: Date.now() }
      this.save()
      await this.ensureAnnounced()
    } else await p.write('device.label', { target: deviceId, label })
    this.changed('device-renamed')
    return {}
  }

  // "Stop syncing with this device". No key rotation: the removed device still
  // holds the account key and everything it already downloaded.
  async deviceRemove({ deviceId }) {
    const p = await this.resolvePersonal()
    if (!p || !p.writable) throw new PeerNotesError('NOT_WRITABLE', 'Not writable')
    if (deviceId === p.myWriter)
      throw new PeerNotesError('INVALID_INPUT', 'Cannot stop syncing with this device from itself')
    const d = await reader.getDevice(p.view, deviceId)
    if (!d || d.status !== 'active' || d.person !== this.core.personId)
      throw new PeerNotesError('NOT_FOUND', 'Device not found')
    await p.write('device.remove', { target: deviceId })
    // cut its writer in the account's other spaces
    for (const req of await reader.listRequests(p.view)) {
      if (req.writer !== deviceId || !req.target) continue
      const sp = this.core.spaces.get(req.spaceId)
      if (!sp || !sp.writable) continue
      try {
        const sd = await reader.getDevice(sp.view, req.target)
        if (sd && sd.status === 'active') await sp.write('device.remove', { target: req.target })
      } catch (err) {
        this.core.log('warn', 'device-remove-space-error', { message: err.message })
      }
    }
    await this._refreshBlocked()
    this.changed('device-removed')
    return { removed: true, stillHoldsKey: true, keyRotated: false }
  }

  // ---- spaces this person left or deleted ----

  // Stops this account re-adding the space: the local skip list guards this device,
  // the keys.remove tombstone tells the account's other devices to drop it too.
  async forgetSpace(spaceId) {
    if (!this.data.skipped) this.data.skipped = {}
    this.data.skipped[spaceId] = true
    this.save()
    const p = this.personal()
    if (!p || !p.writable || p.closing) return
    try {
      await p.write('keys.remove', { spaceId })
    } catch (err) {
      this.core.log('warn', 'keys-remove-error', { message: err.message })
    }
  }

  // The person joined the space again on purpose.
  allowSpace(spaceId) {
    if (!this.data.skipped || !this.data.skipped[spaceId]) return
    delete this.data.skipped[spaceId]
    this.save()
  }

  // Drop spaces another device of the account left, unless this copy was joined
  // after the tombstone (a deliberate rejoin).
  async _applyKeyRemovals(p) {
    const core = this.core
    for (const k of await reader.listRemovedKeys(p.view)) {
      const space = core.spaces.get(k.spaceId)
      if (!space || !space._registryEntry || space._registryEntry.addedAt > k.ts) continue
      try {
        await core.removeSpaceLocally(space)
      } catch (err) {
        core.log('warn', 'account-drop-space-error', { message: err.message })
      }
    }
  }

  // ---- blocklist of removed devices ----

  async _refreshBlocked() {
    const p = await this.resolvePersonal()
    if (!p) return
    const set = new Set()
    const devices = await reader.listDevices(p.view)
    for (const d of devices) {
      if (d.status === 'removed' && d.net && d.person === this.core.personId) set.add(d.net)
    }
    for (const d of devices) {
      if (d.status === 'active' && d.net && d.person === this.core.personId) set.delete(d.net)
    }
    const erase = new Map()
    for (const d of devices) {
      if (d.status !== 'removed' || !d.net || !set.has(d.net) || d.person !== this.core.personId) continue
      if (await reader.getSetting(p.view, ERASE_KEY_PREFIX + d.writer)) erase.set(d.net, d.writer)
    }
    this.blocked = set
    this.eraseRequests = erase
    this._dropConns()
  }

  isBlocked(conn) {
    return !!(conn && conn.remotePublicKey && this.blocked.has(hex(conn.remotePublicKey)))
  }

  // ---- remote erase ----

  // The removed device's Personal writer when this blocked connection should get an erase notice.
  eraseTargetFor(conn) {
    if (!conn || !conn.remotePublicKey || !this.topicKey || !this.core.identity) return null
    return this.eraseRequests.get(hex(conn.remotePublicKey)) || null
  }

  // Sender: a blocked connection gets only the erase channel (no replication), one
  // signed notice, then the connection is closed.
  sendEraseNotice(conn, target) {
    const close = () => {
      try {
        conn.destroy()
      } catch {
        // A failed destroy can leave the blocked connection open.
      }
    }
    const timer = setTimeout(close, ERASE_GRACE_MS)
    conn.once('close', () => clearTimeout(timer))
    let mux
    try {
      mux = Protomux.from(conn)
    } catch {
      close()
      return
    }
    const channel = mux.createChannel({
      protocol: ERASE_PROTOCOL,
      id: this.topicKey,
      onopen: () => {
        try {
          if (this.hasSeed) {
            const sig = A.signEraseNotice(this.core.identity, conn.handshakeHash, b4a.from(target, 'hex'))
            msg.send({ v: 1, target, sig: hex(sig) })
          } else {
            const sig = A.signEraseNotice(this.deviceKeyPair(), conn.handshakeHash, b4a.from(target, 'hex'))
            msg.send({ v: 1, target, sig: hex(sig), chain: this.data.chain })
          }
        } catch (err) {
          this.core.log('warn', 'erase-notice-send-error', { message: err.message })
          close()
        }
      },
      onclose: close
    })
    if (channel === null) {
      close()
      return
    }
    const msg = channel.addMessage({ encoding: c.json })
    channel.open()
  }

  // Receiver: every account connection can carry an erase notice for this device.
  attachErase(conn) {
    if (this._stopped || !this.topicKey) return
    const mux = Protomux.from(conn)
    const open = () => {
      const channel = mux.createChannel({ protocol: ERASE_PROTOCOL, id: this.topicKey })
      if (channel === null) return
      channel.addMessage({
        encoding: c.json,
        onmessage: (m) => {
          this._onEraseNotice(conn, m).catch((err) =>
            this.core.log('warn', 'erase-notice-error', { message: err.message })
          )
        }
      })
      channel.open()
    }
    mux.pair({ protocol: ERASE_PROTOCOL, id: this.topicKey }, open)
  }

  async _onEraseNotice(conn, m) {
    if (this._erasing || !m || m.v !== 1 || typeof m.target !== 'string' || typeof m.sig !== 'string') return
    if (!/^[0-9a-f]{64}$/.test(m.target) || !/^[0-9a-f]{128}$/.test(m.sig)) return
    const p = this.personal()
    if (!p || m.target !== p.myWriter || !this.core.identity) return
    let signer = this.core.identity.publicKey
    if (m.chain !== undefined) {
      const lookup = await this._activeLookup()
      const leaf = A.verifyChain(m.chain, this.core.personId, lookup)
      if (!leaf) return
      signer = b4a.from(leaf.device, 'hex')
    }
    if (!A.verifyEraseNotice(signer, b4a.from(m.sig, 'hex'), conn.handshakeHash, b4a.from(m.target, 'hex'))) return
    this._erasing = true
    this.core.log('info', 'remote-erase', {})
    await this.core.eraseLocal()
  }

  _dropConns() {
    for (const conn of [...this.core.conns]) {
      if (this.isBlocked(conn)) {
        try {
          conn.destroy()
        } catch {
          // A failed destroy can leave a removed device connected.
        }
      }
    }
  }

  // ---- announce / publish / reconcile ----

  async ensureSpaceNetsAnnounced() {
    if (!this.core.swarm) return
    const meta = this.core._deviceMeta()
    for (const space of this.core.spaces.values()) {
      if (space.closing || !space.writable || this.core.isRemoving(space.id)) continue
      const device = await reader.getDevice(space.view, space.myWriter)
      if (!device || device.status !== 'active' || device.person !== this.core.personId) continue
      if (device.net === meta.net) continue
      await space.write('device.label', { target: space.myWriter, label: device.label || '', ...meta })
    }
  }

  async ensureAnnounced() {
    const p = this.personal()
    if (!p || !p.writable || !this.core.swarm) return
    const dev = await reader.getDevice(p.view, p.myWriter)
    // Linking can replace the Personal space while this call waits: never copy the
    // replaced space's label (its default name) into this device's name.
    if (this.personal() !== p) return
    if (!dev || dev.status !== 'active') return
    const net = hex(this.core.swarm.keyPair.publicKey)
    const platform = /^[a-z0-9-]{1,20}$/.test(this.core.platform) ? this.core.platform : 'unknown'
    const pending = this.data.deviceNameLocal
    const label = pending ? pending.name : dev.label || this.core._defaultDeviceLabel()
    if (dev.net !== net || dev.platform !== platform || dev.label !== label) {
      await p.write('device.label', { target: p.myWriter, label: cleanLabel(label), platform, net })
    }
    if (this.personal() !== p) return
    if (this.data.deviceNameLocal !== pending) return
    if (this.data.deviceName !== label || pending) {
      this.data.deviceName = label
      if (this.data.deviceNameLocal === pending) delete this.data.deviceNameLocal
      this.save()
    }
  }

  async ensureKeysPublished() {
    const p = this.personal()
    if (!p || !p.writable) return
    const have = new Map((await reader.listKeys(p.view)).map((k) => [k.spaceId, k]))
    for (const space of this.core.spaces.values()) {
      if (space === p || !space.writable) continue
      const meta = await reader.getMeta(space.view)
      if (!meta || meta.kind !== 'shared') continue
      const role = await space.myRole()
      if (!role) continue
      const name = meta.name
      const k = have.get(space.id)
      if (k && k.name === name && k.role === role && k.encryptionKey === space.encryptionKeyHex) continue
      await p.write('keys.put', { spaceId: space.id, encryptionKey: space.encryptionKeyHex, name, role })
    }
  }

  scheduleReconcile() {
    if (this._stopped || this._reconcileTimer) return
    this._reconcileTimer = setTimeout(() => {
      this._reconcileTimer = null
      this.reconcile().catch((err) => this.core.log('warn', 'account-reconcile-error', { message: err.message }))
    }, RECONCILE_DEBOUNCE_MS)
  }

  async reconcile() {
    const core = this.core
    if (this._reconciling) {
      this._again = true
      return
    }
    if (this._stopped || core._closed || !core.opened || core.suspended) return
    this._reconciling = true
    try {
      // Backfill existing shared-space records as well as newly joined spaces.
      await this.ensureSpaceNetsAnnounced()
      const p = await this.resolvePersonal()
      if (!p || !p.writable || p.closing) return
      const r = this.data.restore
      if (r && r.state !== 'waiting' && r.state !== 'restoring') return
      await this._refreshBlocked()
      const me = await reader.getDevice(p.view, p.myWriter)
      if (!me || me.status !== 'active') return
      for (const ch of this.channels) await this._countPresence(ch)
      const devices = (await reader.listDevices(p.view)).filter(
        (d) => d.status === 'active' && d.person === core.personId
      )
      await this.ensureAnnounced()
      if (devices.length > 1) {
        await this._applyKeyRemovals(p)
        await this.ensureKeysPublished()
        await this._consumeKeys(p)
      }
      await this._publishRequests(p)
      await this._fulfilRequests(p, devices)
      await this._propagateName()
    } catch (err) {
      this._again = true
      throw err
    } finally {
      this._reconciling = false
      if (this._again) {
        this._again = false
        this.scheduleReconcile()
      }
    }
  }

  async _publishRequests(p) {
    const requests = await reader.listRequests(p.view)
    for (const space of this.core.spaces.values()) {
      if (space === p || space.closing || this.core.isRemoving(space.id)) continue
      const meta = await reader.getMeta(space.view)
      if (!meta || meta.kind !== 'shared') continue
      if (requests.some((r) => r.writer === p.myWriter && r.spaceId === space.id && r.target === space.myWriter))
        continue
      await p.write('device.request', { spaceId: space.id, target: space.myWriter })
    }
  }

  // open spaces the account holds that this device does not have yet
  async _consumeKeys(p) {
    const core = this.core
    for (const k of await reader.listKeys(p.view)) {
      if (core.isRemoving(k.spaceId) || (this.data.skipped && this.data.skipped[k.spaceId])) continue
      const existing = core.spaces.get(k.spaceId)
      if (existing) {
        if (!existing.writable && !existing.closing) {
          const requests = await reader.listRequests(p.view)
          if (
            !requests.some((r) => r.writer === p.myWriter && r.spaceId === k.spaceId && r.target === existing.myWriter)
          ) {
            await p.write('device.request', { spaceId: k.spaceId, target: existing.myWriter })
          }
        }
        continue
      }
      if (core._joinsInFlight && core._joinsInFlight.has(k.spaceId)) continue
      if (!core._joinsInFlight) core._joinsInFlight = new Set()
      core._joinsInFlight.add(k.spaceId)
      let space = null
      let localId = null
      try {
        localId = newId()
        const ns = core.store.namespace('sp-' + localId)
        const blobsNs = core.store.namespace('sp-' + localId + '-blobs')
        const lc = Autobase.getLocalCore(ns)
        await lc.ready()
        const writer = hex(lc.key)
        await lc.close()
        await p.write('device.request', { spaceId: k.spaceId, target: writer })
        core.registry.saveSecret(localId, { encryptionKey: k.encryptionKey })
        const entry = { localId, key: k.spaceId, name: k.name, addedAt: Date.now() }
        core.registry.addEntry(entry)
        space = new Space({
          store: ns,
          blobsStore: blobsNs,
          key: k.spaceId,
          encryptionKey: k.encryptionKey,
          localId,
          log: core.log,
          wakeup: core.wakeup
        })
        await space.open()
        space._registryEntry = entry
        space.on('update', () => {
          core._maybeAddPairingMember(space)
        })
        core._joinDiscovery(space)
        core._registerSpace(space)
      } catch (err) {
        if (space) await this.dropSpace(space)
        if (localId) {
          core.registry.removeNotebook(localId)
          core.registry.removeSecret(localId)
        }
        this._again = true
        core.log('warn', 'account-open-space-error', { message: err.message })
      } finally {
        core._joinsInFlight.delete(k.spaceId)
      }
    }
  }

  // add other devices of the account as writers of spaces this device holds
  async _fulfilRequests(p, devices) {
    const active = new Map(devices.map((d) => [d.writer, d]))
    const removed = new Set(
      (await reader.listDevices(p.view))
        .filter((d) => d.person === this.core.personId && d.status === 'removed')
        .map((d) => d.writer)
    )
    for (const req of await reader.listRequests(p.view)) {
      if (!req.target || req.writer === p.myWriter) continue
      const dev = active.get(req.writer)
      if (!dev && !removed.has(req.writer)) continue
      const sp = this.core.spaces.get(req.spaceId)
      if (!sp || !sp.writable) continue
      try {
        const myDev = await reader.getDevice(sp.view, sp.myWriter)
        if (!myDev || myDev.status !== 'active') continue
        const target = await reader.getDevice(sp.view, req.target)
        if (!dev) {
          if (target && target.status === 'active' && target.person === this.core.personId)
            await sp.write('device.remove', { target: req.target })
          continue
        }
        if (target) continue
        await sp.write('device.add', {
          person: this.core.personId,
          target: req.target,
          label: cleanLabel(dev.label || ''),
          ...(dev.platform ? { platform: dev.platform } : {})
        })
      } catch (err) {
        this._again = true
        this.core.log('warn', 'account-device-add-error', { message: err.message })
      }
    }
  }

  async _propagateName() {
    const p = this.personal()
    if (!p || !p.writable) return
    let setting = await reader.getSetting(p.view, 'account.displayName')
    if (!setting) {
      const person = await reader.getPerson(p.view, this.core.personId)
      const value = (person && person.displayName) || this.data.displayName || ''
      await p.write('settings.put', { key: 'account.displayName', value })
      setting = await reader.getSetting(p.view, 'account.displayName')
    }
    if (!setting) return
    const name = setting.value
    if (this.data.displayName !== name) {
      this.data.displayName = name
      this.save()
      this.changed('profile')
    }
    for (const space of this.core.spaces.values()) {
      if (!space.writable || space.closing) continue
      const person = await reader.getPerson(space.view, this.core.personId)
      if (!person || person.status !== 'active' || person.displayName === name) continue
      try {
        await space.write('member.update', { person: person.personId, displayName: name })
      } catch {
        // This space may retain the old display name.
      }
    }
  }

  // ---- account channel ----

  attach(conn) {
    if (this._stopped || !this.topicKey) return
    const mux = Protomux.from(conn)
    const topic = this.topicKey
    mux.pair({ protocol: ACCOUNT_PROTOCOL, id: topic }, () => {
      try {
        this._open(conn, mux)
      } catch (err) {
        this.core.log('warn', 'account-pair-error', { message: err.message })
      }
    })
    this._open(conn, mux)
  }

  _open(conn, mux) {
    const ch = {
      conn,
      nonce: crypto.randomBytes(32),
      peerNonce: null,
      peerRestoring: false,
      verified: false,
      writer: null,
      channel: null,
      granted: false,
      queue: Promise.resolve()
    }
    const channel = mux.createChannel({
      protocol: ACCOUNT_PROTOCOL,
      id: this.topicKey,
      onopen: () => {
        this._onOpen(ch)
      },
      onclose: () => {
        this._onClose(ch)
      }
    })
    if (channel === null) return
    ch.channel = channel
    // Handle a channel's messages one at a time, in order: a grant must not be looked at
    // while the proof sent before it is still being verified, or it is dropped.
    const onmessage = (m) => {
      ch.queue = ch.queue
        .then(() => this._onMessage(ch, m))
        .catch((err) => this.core.log('warn', 'account-msg-error', { message: err.message }))
    }
    ch.msg = channel.addMessage({ encoding: c.json, onmessage })
    channel.open()
    this.channels.add(ch)
  }

  _send(ch, m) {
    if (!ch.channel || ch.channel.closed) return
    try {
      ch.msg.send({ v: 1, ...m })
    } catch (err) {
      this.core.log('warn', 'account-send-error', { message: err.message })
    }
  }

  _onOpen(ch) {
    this._send(ch, {
      t: 'hi',
      nonce: hex(ch.nonce),
      restoring: !!(this.data.restore && this.data.restore.state === 'waiting')
    })
  }

  _onClose(ch) {
    this.channels.delete(ch)
    if (ch.present && ch.writer) {
      const pres = this.presence.get(ch.writer)
      if (pres) {
        pres.count = Math.max(0, pres.count - 1)
        pres.lastSeen = Date.now()
        this.data.lastSeen[ch.writer] = pres.lastSeen
        try {
          this.save()
        } catch {
          // The last-seen update remains in memory if the save fails.
        }
      }
      this.changed('presence')
    }
  }

  async _countPresence(ch) {
    if (!ch.verified || ch.present || !ch.writer) return
    const p = this.personal()
    const dev = p && (await reader.getDevice(p.view, ch.writer))
    if (ch.present || (ch.channel && ch.channel.closed)) return
    if (!dev || dev.status !== 'active' || dev.person !== this.core.personId) return
    ch.peerRestoring = false
    ch.present = true
    const pres = this.presence.get(ch.writer) || { count: 0, lastSeen: 0 }
    pres.count++
    pres.lastSeen = Date.now()
    this.presence.set(ch.writer, pres)
    this.changed('presence')
  }

  _sendProof(ch) {
    const core = this.core
    const p = this.personal()
    const r = this.data.restore
    const writer = p ? p.myWriter : r && r.state === 'waiting' ? r.writer : null
    const base = {
      t: 'proof',
      writer,
      deviceName: this.data.deviceName || core._defaultDeviceLabel(),
      platform: core.platform
    }
    // A restoring device keeps saying so, so a grant that got lost is sent again.
    if (r && r.state === 'waiting' && !p) base.restoring = true
    if (this.hasSeed) {
      const sig = A.signProof(core.identity, ch.conn.handshakeHash, ch.peerNonce, !!ch.conn.isInitiator)
      this._send(ch, { ...base, sig: hex(sig) })
      return
    }
    if (!Array.isArray(this.data.chain) || !writer) return
    const sig = A.signProof(this.deviceKeyPair(), ch.conn.handshakeHash, ch.peerNonce, !!ch.conn.isInitiator)
    this._send(ch, { ...base, sig: hex(sig), chain: this.data.chain })
  }

  async _onMessage(ch, m) {
    if (!m || typeof m !== 'object' || m.v !== 1) return
    if (m.t === 'hi') {
      if (ch.peerNonce || typeof m.nonce !== 'string' || !/^[0-9a-f]{64}$/.test(m.nonce)) return
      const nonce = b4a.from(m.nonce, 'hex')
      if (b4a.equals(nonce, ch.nonce)) return // reflection
      ch.peerNonce = nonce
      ch.peerRestoring = m.restoring === true
      this._sendProof(ch)
      return
    }
    if (m.t === 'proof') {
      if (ch.verified) {
        const again = m.restoring === true
        if (again) ch.peerRestoring = true
        if (ch.peerRestoring && ch.rootProof && (again || !ch.granted)) await this._handleRestoreRequest(ch, again)
        await this._countPresence(ch)
        return
      }
      if (!ch.peerNonce || typeof m.sig !== 'string' || !/^[0-9a-f]{128}$/.test(m.sig)) return
      const writer = typeof m.writer === 'string' && /^[0-9a-f]{64}$/.test(m.writer) ? m.writer : null
      let ok = false
      let leaf = null
      if (m.chain === undefined) {
        ok = A.verifyProof(
          this.core.identity.publicKey,
          b4a.from(m.sig, 'hex'),
          ch.conn.handshakeHash,
          ch.nonce,
          !ch.conn.isInitiator
        )
        ch.rootProof = ok
      } else if (writer) {
        // a device without the seed: its certificate chain must name this writer
        leaf = await this._verifyDeviceChain(m.chain, writer)
        ok =
          !!leaf &&
          A.verifyProof(
            b4a.from(leaf.device, 'hex'),
            b4a.from(m.sig, 'hex'),
            ch.conn.handshakeHash,
            ch.nonce,
            !ch.conn.isInitiator
          )
      }
      if (!ok || ch.verified) return
      ch.verified = true
      ch.writer = writer
      let dirty = false
      if (ch.rootProof) dirty = this._noteWriter('seedWriters', writer) || dirty
      if (dirty) this.save()
      // re-certify devices linked through another device straight from the root
      if (leaf && m.chain.length > 1 && this.hasSeed) {
        this._send(ch, {
          t: 'cert',
          chain: [A.issueCert(this.core.identity, this.core.personId, leaf.device, leaf.writer)]
        })
      }
      ch.deviceName = typeof m.deviceName === 'string' ? cleanLabel(m.deviceName) : ''
      ch.platform = typeof m.platform === 'string' && /^[a-z0-9-]{1,20}$/.test(m.platform) ? m.platform : ''
      if (ch.peerRestoring && ch.rootProof) await this._handleRestoreRequest(ch)
      await this._countPresence(ch)
      return
    }
    if (m.t === 'cert') {
      if (!ch.verified || this.hasSeed || !Array.isArray(m.chain) || m.chain.length !== 1) return
      const p = this.personal()
      const mine = b4a.toString(this.deviceKeyPair().publicKey, 'hex')
      const leaf = A.verifyChain(m.chain, this.core.personId, null)
      if (!leaf || !p || leaf.device !== mine || leaf.writer !== p.myWriter) return
      if (Array.isArray(this.data.chain) && this.data.chain.length <= 1) return
      this.data.chain = m.chain
      this.save()
      return
    }
    if (m.t === 'grant') {
      if (!ch.verified) return
      await this._onGrant(ch, m)
    }
  }

  // ---- restore from phrase ----

  // Restore from the 24 words, or from a recovery file and its password. Both end in
  // the same seed and the same restore path below.
  async restore({ words, file, password, deviceName }) {
    const core = this.core
    if (this.data.restore) throw new PeerNotesError('BUSY', 'A restore is already in progress')
    if ((words === undefined) === (file === undefined)) {
      throw new PeerNotesError('INVALID_INPUT', 'Restore needs either the 24 words or a recovery file')
    }
    const seed = words !== undefined ? A.wordsToSeed(words) : await A.decryptRecoveryFile(file, password)
    try {
      await this.assertFresh()
      await this.dropAllSpaces()
      const localId = newId()
      const ns = core.store.namespace('sp-' + localId)
      const lc = Autobase.getLocalCore(ns)
      await lc.ready()
      const writer = hex(lc.key)
      await lc.close()
      if (deviceName !== undefined) this.data.deviceName = cleanLabel(deviceName)
      delete this.data.deviceNameLocal
      const identity = A.identityFromSeed(seed)
      const target = hex(identity.publicKey)
      identity.secretKey.fill(0)
      this.data.restore = { state: 'adopting', target, localId, writer, startedAt: Date.now() }
      this.data.phraseShown = true
      this.data.phraseSaved = true // the user just typed it
      this.save()
      await this.adoptSeed(seed)
      this.data.restore.state = 'waiting'
      this.save()
      this._join() // channels now announce restoring=true
    } finally {
      seed.fill(0)
    }
    this._startRetry()
    this.changed('restore-state')
    return { state: 'waiting-for-devices' }
  }

  async restoreCancel() {
    if (!this.data.restore) return {}
    // Prevent a late grant or completion check from reviving the cancelled restore.
    this.data.restore.state = 'cancelling'
    this.save()
    if (this._grantPromise) {
      try {
        await this._grantPromise
      } catch (err) {
        this.core.log('warn', 'cancel-grant-error', { message: err.message })
      }
    }
    const space = this.personal()
    let removed = false
    if (space && space.writable && !space.closing) {
      const dev = await reader.getDevice(space.view, space.myWriter)
      if (dev && dev.status === 'active' && dev.person === this.core.personId) {
        await space.write('device.remove', { target: space.myWriter })
        const current = await reader.getDevice(space.view, space.myWriter)
        removed = current && current.status === 'removed'
      }
    }
    this.data.restore = null
    this.data.phraseSaved = false
    this.data.phraseShown = false
    this.save()
    if (this._retryTimer) {
      clearInterval(this._retryTimer)
      this._retryTimer = null
    }
    // Keep replicating the removal until a peer has received it, even if it is
    // temporarily offline. The existing pending-removal machinery survives restart.
    if (removed) await this.core._hold(space, { kind: 'leave', since: Date.now(), tell: true })
    await this.dropAllSpaces()
    const identity = crypto.keyPair()
    const seed = A.seedOf(identity)
    try {
      await this.adoptSeed(seed)
    } finally {
      seed.fill(0)
      identity.secretKey.fill(0)
    }
    await this.core.ensurePersonalSpace({ seed: true })
    this.changed('restore-state')
    return {}
  }

  _startRetry() {
    if (this._retryTimer) return
    this._retryTimer = setInterval(() => {
      if (!this.data.restore || this.data.restore.state !== 'waiting' || this.core.suspended) return
      this.refresh()
      for (const ch of this.channels) if (ch.peerNonce) this._sendProof(ch)
    }, RESTORE_RETRY_MS)
    if (this._retryTimer.unref) this._retryTimer.unref()
  }

  // an online device of the account answers a restoring device. `again`: the device is
  // still waiting after a grant, so send the grant once more (the writes are idempotent).
  async _handleRestoreRequest(ch, again = false) {
    if (ch.granted && !again) {
      await this._countPresence(ch)
      return
    }
    const p = await this.resolvePersonal()
    if (!p || !p.writable || p.closing || !ch.writer) return
    const me = await reader.getDevice(p.view, p.myWriter)
    if (!me || me.status !== 'active') return
    const existing = await reader.getDevice(p.view, ch.writer)
    if (existing && existing.status === 'removed') return
    await this.ensureAnnounced()
    if (!existing) {
      await p.write('device.add', {
        person: this.core.personId,
        target: ch.writer,
        label: ch.deviceName || '',
        ...(ch.platform ? { platform: ch.platform } : {})
      })
    }
    await this.ensureKeysPublished()
    this._send(ch, { t: 'grant', key: p.id, encryptionKey: p.encryptionKeyHex, name: 'Personal' })
    ch.granted = true
    await this._countPresence(ch)
  }

  async _onGrant(ch, m) {
    if (this._grantPromise) return this._grantPromise
    this._grantPromise = this._acceptGrant(ch, m)
    try {
      await this._grantPromise
    } finally {
      this._grantPromise = null
    }
  }

  async _acceptGrant(ch, m) {
    const r = this.data.restore
    const core = this.core
    if (!r || r.state !== 'waiting' || this._finalizing) return
    if (!/^[0-9a-f]{64}$/.test(m.key || '') || !/^[0-9a-f]{64}$/.test(m.encryptionKey || '')) return
    this._finalizing = true
    try {
      let space = [...core.spaces.values()].find((sp) => sp.localId === r.localId)
      if (space && space.id !== m.key) return
      if (!space) {
        const ns = core.store.namespace('sp-' + r.localId)
        const blobsNs = core.store.namespace('sp-' + r.localId + '-blobs')
        core.registry.saveSecret(r.localId, { encryptionKey: m.encryptionKey })
        const entry = core.registry.entries().find((e) => e.localId === r.localId) || {
          localId: r.localId,
          key: m.key,
          name: 'Personal',
          addedAt: Date.now()
        }
        if (entry.key !== m.key) return
        if (!core.registry.entries().some((e) => e.localId === r.localId)) core.registry.addEntry(entry)
        space = new Space({
          store: ns,
          blobsStore: blobsNs,
          key: m.key,
          encryptionKey: m.encryptionKey,
          localId: r.localId,
          log: core.log,
          wakeup: core.wakeup
        })
        try {
          await space.open()
        } catch (err) {
          core.registry.removeNotebook(r.localId)
          core.registry.removeSecret(r.localId)
          throw err
        }
        space._registryEntry = entry
        space._isPersonal = true
        space.on('update', () => {
          core._maybeAddPairingMember(space)
        })
        core._joinDiscovery(space)
        core._registerSpace(space)
      }
      space._isPersonal = true
      if (r.state === 'cancelling') return
      r.state = 'restoring'
      this.save()
      if (this._retryTimer) {
        clearInterval(this._retryTimer)
        this._retryTimer = null
      }
      this.changed('restore-state')
      this._watchRestore(space)
    } finally {
      this._finalizing = false
    }
  }

  _watchRestore(space) {
    const check = async () => {
      const r = this.data.restore
      if (!r || r.state === 'cancelling' || this._stopped || space.closing) return
      if (!space.writable) return
      const dev = await reader.getDevice(space.view, space.myWriter)
      if (!dev || dev.status !== 'active') return
      space.off('update', onUpdate)
      space._isPersonal = true
      try {
        await this.ensureAnnounced()
        // Proofs can arrive before this device has downloaded the directory.
        for (const ch of this.channels) await this._countPresence(ch)
        if (!this.data.displayName) {
          const person = await reader.getPerson(space.view, this.core.personId)
          if (person && person.displayName) this.data.displayName = person.displayName
        }
      } catch (err) {
        this.core.log('warn', 'restore-announce-error', { message: err.message })
      }
      if (this.data.restore !== r || r.state === 'cancelling') return
      this.data.restore = null
      this.save()
      this.changed('restore-state')
      this.scheduleReconcile()
    }
    const onUpdate = () => {
      space.track(check()).catch(() => {})
    }
    space.on('update', onUpdate)
    onUpdate()
  }
}

module.exports = AccountManager
