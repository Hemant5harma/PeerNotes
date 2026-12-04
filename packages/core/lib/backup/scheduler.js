'use strict'

// Backup scheduler: debounce after edits, daily run, retry with
// backoff (1, 2, 5, 10, 30 min). Timing only; the work is done by the injected run().
// run() must resolve to { ok: boolean, retryable?: boolean }; it must not reject.

const DEFAULT_DEBOUNCE_MS = 5 * 60 * 1000
const DEFAULT_RETRY_MS = [1, 2, 5, 10, 30].map((m) => m * 60 * 1000)

function msUntilDaily(now, hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '')
  const h = m ? Math.min(23, Number(m[1])) : 2
  const min = m ? Math.min(59, Number(m[2])) : 0
  const next = new Date(now.getTime())
  next.setHours(h, min, 0, 0)
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1)
  return next.getTime() - now.getTime()
}

class BackupScheduler {
  constructor({
    run,
    debounceMs = DEFAULT_DEBOUNCE_MS,
    dailyAt = '02:00',
    retryDelaysMs = DEFAULT_RETRY_MS,
    now = () => new Date()
  }) {
    this._run = run
    this.debounceMs = debounceMs
    this.dailyAt = dailyAt
    this.retryDelaysMs = retryDelaysMs
    this._now = now
    this._debounce = null
    this._daily = null
    this._retry = null
    this._running = null
    this._followUp = null
    this._dirty = false
    this._failures = 0
    this.started = false
    this.paused = false
    this.nextRunAt = null
  }

  start() {
    if (this.started) return
    this.started = true
    this._armDaily()
  }

  stop() {
    this.started = false
    for (const k of ['_debounce', '_daily', '_retry']) {
      if (this[k]) {
        clearTimeout(this[k])
        this[k] = null
      }
    }
    this.nextRunAt = null
  }

  pause() {
    this.paused = true
    this._clearPending()
  }
  resume() {
    this.paused = false
  }

  _clearPending() {
    for (const k of ['_debounce', '_retry']) {
      if (this[k]) {
        clearTimeout(this[k])
        this[k] = null
      }
    }
    this.nextRunAt = null
  }

  _armDaily() {
    if (!this.started) return
    if (this._daily) clearTimeout(this._daily)
    const t = setTimeout(
      () => {
        this._daily = null
        this._armDaily()
        this.runNow()
      },
      msUntilDaily(this._now(), this.dailyAt)
    )
    if (t.unref) t.unref()
    this._daily = t
  }

  // An edit happened: (re)start the quiet-period timer.
  notifyChange() {
    if (!this.started || this.paused) return
    if (this._running) {
      this._dirty = true
      return
    }
    if (this._retry) return // a retry is already scheduled and will pick the change up
    if (this._debounce) clearTimeout(this._debounce)
    const t = setTimeout(() => {
      this._debounce = null
      this.runNow()
    }, this.debounceMs)
    if (t.unref) t.unref()
    this._debounce = t
    this.nextRunAt = this._now().getTime() + this.debounceMs
  }

  // Run now (manual "Back up now", daily, debounce expiry, retry). Concurrent calls share one run,
  // except that a manual request made after edits landed during a run waits for that run and
  // then backs up again: the running backup took its snapshot before those edits.
  runNow({ manual = false } = {}) {
    if (this.paused && !manual) return Promise.resolve({ ok: true, skipped: 'paused' })
    if (this._running) {
      if (!manual || !this._dirty) return this._running
      if (!this._followUp) {
        this._followUp = this._running.then(() => {
          this._followUp = null
          return this.runNow({ manual: true })
        })
      }
      return this._followUp
    }
    this._clearPending()
    this._dirty = false
    const p = (async () => {
      let res
      try {
        res = await this._run({ manual })
      } catch {
        res = { ok: false, retryable: true }
      }
      if (res.ok) this._failures = 0
      else this._failures++
      this._running = null
      if (this.started && !this.paused) {
        if (!res.ok && res.retryable) this._scheduleRetry()
        else if (this._dirty) {
          this._dirty = false
          this.notifyChange()
        }
      }
      return res
    })()
    this._running = p
    return p
  }

  get failures() {
    return this._failures
  }

  _scheduleRetry() {
    if (this._retry) clearTimeout(this._retry)
    const delay = this.retryDelaysMs[Math.min(this._failures - 1, this.retryDelaysMs.length - 1)]
    const t = setTimeout(() => {
      this._retry = null
      this.runNow()
    }, delay)
    if (t.unref) t.unref()
    this._retry = t
    this.nextRunAt = this._now().getTime() + delay
  }
}

module.exports = { BackupScheduler, msUntilDaily, DEFAULT_DEBOUNCE_MS, DEFAULT_RETRY_MS }
