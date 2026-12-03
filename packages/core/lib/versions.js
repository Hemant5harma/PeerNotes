const Protomux = require('protomux')
const c = require('compact-encoding')
const b4a = require('b4a')
const path = require('#path')
const fsx = require('./fsx')
const reader = require('./reader')
const { hex } = require('./ids')
const { parseVersion } = require('./updates')
const { VERSION_PROTOCOL, SCHEMA_VERSION } = require('./constants')

const MAX_BYTES = 256

function validReport(report) {
  if (
    report === null ||
    typeof report !== 'object' ||
    Array.isArray(report) ||
    !Number.isSafeInteger(report.schema) ||
    report.schema < 1
  )
    return false
  try {
    parseVersion(report.app)
  } catch {
    return false
  }
  return true
}

// Self-reported metadata only. Nothing in this module grants access, changes
// membership, or participates in event apply/replication decisions.
class Versions {
  constructor(core, { appVersion, enabled }) {
    this.core = core
    this.enabled = enabled
    this.file = path.join(core.storageDir, 'versions.json')
    parseVersion(appVersion)
    this.wire = b4a.from(JSON.stringify({ v: 1, app: appVersion, schema: SCHEMA_VERSION, platform: core.platform }))
    this.appVersion = appVersion
    this.channels = new Map()
    this.reports = new Map() // net key -> { app, schema, seenAt }
    this.pending = new Map()
    this.job = Promise.resolve()
    this.stopped = false
    this.stopping = false
  }

  load() {
    this.stopped = false
    this.stopping = false
    this.reports.clear()
    this.pending.clear()
    let saved
    try {
      saved = fsx.readJson(this.file, {})
    } catch (err) {
      // This cache is informational. An unreadable/corrupt cache must never
      // prevent opening the account or syncing its spaces.
      this.core.log('warn', 'versions-load-error', { code: err.code || 'CORRUPT' })
      return
    }
    if (saved === null || typeof saved !== 'object' || Array.isArray(saved)) return
    for (const [net, report] of Object.entries(saved)) {
      if (
        /^[0-9a-f]{64}$/.test(net) &&
        validReport(report) &&
        Number.isSafeInteger(report.seenAt) &&
        report.seenAt >= 0
      ) {
        this.reports.set(net, { app: report.app, schema: report.schema, seenAt: report.seenAt })
      }
    }
  }

  attach(conn) {
    if (!this.enabled || this.stopped || this.stopping || this.channels.has(conn) || this.wire.byteLength > MAX_BYTES)
      return
    const entry = { net: hex(conn.remotePublicKey), report: null, channel: null, message: null }
    const channel = Protomux.from(conn).createChannel({
      protocol: VERSION_PROTOCOL,
      onopen: () => {
        try {
          entry.message.send(this.wire)
        } catch (err) {
          this.core.log('warn', 'versions-send-error', { message: err.message })
        }
      },
      onclose: () => {
        this.channels.delete(conn)
      }
    })
    if (channel === null) return
    entry.channel = channel
    entry.message = channel.addMessage({ encoding: c.buffer, onmessage: (wire) => this._onWire(entry, wire) })
    this.channels.set(conn, entry)
    channel.open()
  }

  _onWire(entry, wire) {
    if (this.stopped || this.stopping || entry.report !== null || wire.byteLength > MAX_BYTES) return
    let report
    try {
      report = JSON.parse(b4a.toString(wire))
    } catch {
      return
    }
    if (
      !validReport(report) ||
      report.v !== 1 ||
      Object.keys(report).length !== 4 ||
      typeof report.platform !== 'string' ||
      !/^[a-z0-9-]{1,40}$/.test(report.platform)
    )
      return
    entry.report = { app: report.app, schema: report.schema, seenAt: this.core.now() }
    this.pending.set(entry.net, entry.report)
    this.refresh()
  }

  async _devices() {
    const devices = new Map()
    // Prefer the Personal writer id when the same net key appears in several
    // spaces, so own devices use the same ids as account.devices.
    const spaces = [...this.core.spaces.values()].sort((a, b) => Number(!!b._isPersonal) - Number(!!a._isPersonal))
    for (const space of spaces) {
      if (space.closing) continue
      const records = await space.track(reader.listDevices(space.view))
      for (const device of records) {
        if (device.status !== 'active') continue
        const key = device.net || device.writer
        if (!devices.has(key)) devices.set(key, device)
      }
    }
    return [...devices.values()]
  }

  refresh() {
    if (this.stopped || this.pending.size === 0) return this.job
    this.job = this.job
      .then(async () => {
        if (this.stopped || this.pending.size === 0) return
        // Keep early reports until replication supplies the device's net key.
        // A known device's last report survives closing its channel mid-lookup.
        const known = new Set(
          (await this._devices()).map((device) => device.net).filter((net) => typeof net === 'string')
        )
        if (this.stopped) return
        const connected = new Set([...this.channels.values()].map((entry) => entry.net))
        const next = new Map(this.reports)
        const accepted = []
        for (const [net, report] of this.pending) {
          if (!known.has(net)) {
            if (!connected.has(net)) this.pending.delete(net)
            continue
          }
          next.set(net, report)
          accepted.push([net, report])
        }
        if (accepted.length === 0) return
        fsx.writeJsonAtomic(this.file, Object.fromEntries(next))
        this.reports = next
        for (const [net, report] of accepted) {
          if (this.pending.get(net) === report) this.pending.delete(net)
        }
        if (this.core.opened) this.core.emit('event', 'versions.changed', {})
      })
      .catch((err) => this.core.log('warn', 'versions-refresh-error', { message: err.message }))
    return this.job
  }

  async list() {
    await this.refresh()
    const ownNet = this.core.swarm ? hex(this.core.swarm.keyPair.publicKey) : null
    return (await this._devices()).map((device) => {
      const report =
        device.net === ownNet
          ? { app: this.appVersion, schema: SCHEMA_VERSION, seenAt: this.core.now() }
          : this.reports.get(device.net)
      return {
        deviceId: device.writer,
        writer: device.writer,
        ...(device.person ? { personId: device.person } : {}),
        label: device.label || '',
        app: report ? report.app : null,
        schema: report ? report.schema : null,
        seenAt: report ? report.seenAt : null,
        outdated: report ? report.schema < SCHEMA_VERSION : false
      }
    })
  }

  async stop() {
    this.stopping = true
    await this.refresh()
    this.stopped = true
    for (const entry of this.channels.values()) {
      try {
        entry.channel.close()
      } catch (err) {
        this.core.log('warn', 'versions-close-error', { message: err.message })
      }
    }
    this.channels.clear()
    this.pending.clear()
    await this.job
  }
}

module.exports = Versions
