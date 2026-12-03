'use strict'

const DEFAULT_DELAYS = [200, 400, 800, 1600, 3000]

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Run startFn(); when it fails with EADDRINUSE (e.g. the previous server is
// still releasing its port), wait and try again. delays.length is the number
// of retries. Any other error, or the last EADDRINUSE, is rethrown.
async function retryOnAddrInUse(startFn, { delays = DEFAULT_DELAYS, sleep = defaultSleep } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await startFn(attempt)
    } catch (err) {
      if (!err || err.code !== 'EADDRINUSE' || attempt >= delays.length) throw err
      await sleep(delays[attempt])
    }
  }
}

module.exports = { retryOnAddrInUse, DEFAULT_DELAYS }
