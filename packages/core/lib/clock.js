class Clock {
  constructor(last = 0, now = Date.now) {
    this.last = last
    this.now = now
  }

  next(minTs = 0) {
    const t = Math.max(this.now(), this.last + 1, minTs + 1)
    this.last = t
    return t
  }
}

module.exports = Clock
