const EventEmitter = require('bare-events')
const { REDISCOVER_COALESCE_MS, BACKOFF_STEPS_MS } = require('./constants')

// SyncScheduler — smart rediscovery and catch-up.
//
// Responsibilities:
//  - Coalesce rediscovery triggers (network change, resume, unlock, focus,
//    app active, connectivity change, end of suspend) to at most one per
//    REDISCOVER_COALESCE_MS, so a burst of triggers does not hammer the DHT.
//  - Rediscover every open space: refresh discovery, base.update() and kick
//    the status window so the UI flips out of "searching" honestly.
//  - Per-space backoff while a space has no connected peer: retry discovery
//    at BACKOFF_STEPS_MS, resetting on any trigger or when a peer connects.
//  - Catch-up priority hook: `catchUp(nb)` runs after a rediscover and is
//    overridden in later phases to pull membership → metadata → bodies →
//    attachments in priority order. Today it is simply `base.update()`.
//
// The scheduler never blocks writing: every operation is fire-and-forget
// with errors only logged.

function noop() {}

class SyncScheduler extends EventEmitter {
  constructor({ core, log, coalesceMs = REDISCOVER_COALESCE_MS, backoffStepsMs = BACKOFF_STEPS_MS }) {
    super()
    this.core = core
    this.log = log
    this.coalesceMs = coalesceMs
    this.backoffStepsMs = backoffStepsMs

    this._rediscoverTimer = null
    this._backoffs = new Map() // notebookId -> { step, timer }
    this._peerCounts = new Map() // notebookId -> number
    this._online = null
    this._destroyed = false
    this._catchingUp = new Set() // notebookIds currently in catchUp()

    // HyperDHT network-change and the online rising edge (network-update) both
    // mean "the network topology changed / we came back online" — rediscover.
    this._onNetworkChange = () => this.trigger('network-change')
    this._onNetworkUpdate = () => this.trigger('network-update')
    const dht = core.swarm && core.swarm.dht
    if (dht && typeof dht.on === 'function') {
      dht.on('network-change', this._onNetworkChange)
      dht.on('network-update', this._onNetworkUpdate)
    }
    this._online = dht && typeof dht.online === 'boolean' ? dht.online : null
  }

  // External trigger. Coalesced. `reason` is only used for logging.
  trigger(reason) {
    if (this._destroyed) return
    this.log('info', 'sync-scheduler-trigger', { reason: String(reason || 'unknown').slice(0, 40) })
    this._resetBackoffs()
    this._scheduleRediscover()
  }

  // Android NetInfo / Windows metered-network callback (RPC app.networkChanged).
  networkChanged(info) {
    if (this._destroyed) return
    const online = !!(info && typeof info.online === 'boolean' ? info.online : true)
    const expensive = !!(info && info.expensive)
    this.log('info', 'sync-scheduler-network-changed', { online, expensive })

    // Rising edge of "online" is the important one; an offline report
    // also deserves a rediscover attempt (it may be a transient flap).
    this._resetBackoffs()
    this._scheduleRediscover()
  }

  // Manual "Search now" (kept only in the Devices screen).
  searchNow() {
    if (this._destroyed) return
    this.log('info', 'sync-scheduler-search-now', {})
    this._resetBackoffs()
    if (this._rediscoverTimer) {
      clearTimeout(this._rediscoverTimer)
      this._rediscoverTimer = null
    }
    this.rediscoverAll()
  }

  _scheduleRediscover() {
    if (this._destroyed || this._rediscoverTimer) return
    this._rediscoverTimer = setTimeout(() => {
      this._rediscoverTimer = null
      this.rediscoverAll()
    }, this.coalesceMs)
  }

  rediscoverAll() {
    if (this._destroyed) return
    const spaces = this.core.spaces
      ? [...this.core.spaces.values()]
      : this.core.notebooks
        ? [...this.core.notebooks.values()]
        : []
    for (const space of spaces) {
      this._rediscoverOne(space)
    }
  }

  rediscoverOne(nb) {
    if (this._destroyed) return
    this._rediscoverOne(nb)
  }

  _rediscoverOne(nb) {
    if (this._destroyed) return
    if (nb.status) {
      try {
        nb.status.kick()
      } catch (err) {
        this.log('warn', 'scheduler-kick-error', { message: err.message })
      }
    }
    if (nb.discovery) {
      nb.discovery
        .refresh({ client: true, server: true })
        .catch((err) => this.log('warn', 'scheduler-refresh-error', { message: err.message }))
    }
    if (nb.base) {
      nb.base.update().catch((err) => this.log('warn', 'scheduler-update-error', { message: err.message }))
    }
    this.catchUp(nb)
  }

  // Catch-up priority hook. For now: pull everything via base.update() (already
  // triggered above). Later phases order membership → metadata → bodies →
  // attachments. Overridable and re-entrancy-safe.
  catchUp(nb) {
    if (typeof this._catchUpHook === 'function') {
      const id = nb.id
      if (this._catchingUp.has(id)) return
      this._catchingUp.add(id)
      Promise.resolve()
        .then(() => this._catchUpHook(nb))
        .catch((err) => this.log('warn', 'scheduler-catchup-error', { message: err.message }))
        .finally(() => this._catchingUp.delete(id))
    }
  }

  // Replace the catch-up implementation (used by later phases).
  setCatchUp(fn) {
    this._catchUpHook = typeof fn === 'function' ? fn : null
  }

  // Called by SyncStatus on every recompute with the current connected-peer
  // count. 0 → schedule backoff, >0 → clear it. Transitions only.
  notePeerCount(notebookId, count) {
    if (this._destroyed) return
    const prev = this._peerCounts.get(notebookId) || 0
    this._peerCounts.set(notebookId, count)
    if (count > 0) {
      this._clearBackoff(notebookId)
    } else if (prev > 0 || !this._backoffs.has(notebookId)) {
      this._scheduleBackoff(notebookId)
    }
  }

  _scheduleBackoff(notebookId) {
    if (this._destroyed) return
    this._clearBackoff(notebookId)
    const rec = { step: 0, timer: null }
    const tick = () => {
      if (this._destroyed) return
      const spaces = this.core.spaces || this.core.notebooks
      const nb = spaces && spaces.get(notebookId)
      if (nb) {
        this.log('info', 'sync-scheduler-backoff', { notebookId: notebookId.slice(0, 8), step: rec.step })
        this._rediscoverOne(nb)
      }
      // advance to the next (capped) step and re-arm
      if (rec.step < this.backoffStepsMs.length - 1) rec.step++
      rec.timer = setTimeout(tick, this.backoffStepsMs[rec.step])
    }
    rec.timer = setTimeout(tick, this.backoffStepsMs[0])
    this._backoffs.set(notebookId, rec)
  }

  _clearBackoff(notebookId) {
    const rec = this._backoffs.get(notebookId)
    if (rec) {
      if (rec.timer) clearTimeout(rec.timer)
      this._backoffs.delete(notebookId)
    }
  }

  // The space was removed from this device: stop retrying its discovery.
  forgetSpace(notebookId) {
    this._clearBackoff(notebookId)
    this._peerCounts.delete(notebookId)
  }

  _resetBackoffs() {
    for (const notebookId of [...this._backoffs.keys()]) {
      this._clearBackoff(notebookId)
    }
  }

  destroy() {
    if (this._destroyed) return
    this._destroyed = true
    const dht = this.core.swarm && this.core.swarm.dht
    if (dht && typeof dht.off === 'function') {
      dht.off('network-change', this._onNetworkChange)
      dht.off('network-update', this._onNetworkUpdate)
    }
    if (this._rediscoverTimer) {
      clearTimeout(this._rediscoverTimer)
      this._rediscoverTimer = null
    }
    for (const rec of this._backoffs.values()) {
      if (rec.timer) clearTimeout(rec.timer)
    }
    this._backoffs.clear()
    this._peerCounts.clear()
    this._catchingUp.clear()
  }
}

module.exports = SyncScheduler
