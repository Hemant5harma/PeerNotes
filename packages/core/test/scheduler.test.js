const test = require('brittle')
const SyncScheduler = require('../lib/scheduler')

function noopLog() {}

function makeFakeCore(notebooks) {
  return {
    notebooks: new Map(notebooks.map((nb) => [nb.id, nb])),
    swarm: null,
    log: noopLog
  }
}

function fakeNotebook(id, counters) {
  return {
    id,
    status: {
      kick() {
        counters.kick++
      }
    },
    discovery: {
      refresh() {
        counters.refresh++
        return Promise.resolve()
      }
    },
    base: {
      update() {
        counters.update++
        return Promise.resolve()
      }
    }
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

test('coalesces multiple triggers into one rediscover', async function (t) {
  t.timeout(5000)
  const counters = { kick: 0, refresh: 0, update: 0 }
  const nb = fakeNotebook('aa'.repeat(32), counters)
  const core = makeFakeCore([nb])
  const sched = new SyncScheduler({ core, log: noopLog, coalesceMs: 60, backoffStepsMs: [5000] })

  for (let i = 0; i < 6; i++) sched.trigger('test-' + i)
  await sleep(20)
  t.is(counters.refresh, 0, 'no rediscover before the coalesce window')

  await sleep(120)
  t.is(counters.refresh, 1, 'exactly one rediscover after the burst')
  t.is(counters.kick, 1)
  t.is(counters.update, 1)

  sched.destroy()
})

test('backoff retries rediscovery at each step while no peer is connected', async function (t) {
  t.timeout(5000)
  const counters = { kick: 0, refresh: 0, update: 0 }
  const nb = fakeNotebook('aa'.repeat(32), counters)
  const core = makeFakeCore([nb])
  const sched = new SyncScheduler({ core, log: noopLog, coalesceMs: 1000, backoffStepsMs: [50, 60, 70] })

  sched.notePeerCount(nb.id, 0)
  await sleep(30)
  t.is(counters.refresh, 0, 'no rediscover before the first backoff step')
  await sleep(40) // ~70ms total: first step fired
  t.is(counters.refresh, 1, 'first backoff step fired')

  await sleep(60) // ~130ms: second step
  t.is(counters.refresh, 2, 'second backoff step fired')

  await sleep(70) // ~200ms: third (capped) step
  t.is(counters.refresh, 3, 'third backoff step fired')

  sched.destroy()
})

test('peer connecting clears the backoff', async function (t) {
  t.timeout(5000)
  const counters = { kick: 0, refresh: 0, update: 0 }
  const nb = fakeNotebook('aa'.repeat(32), counters)
  const core = makeFakeCore([nb])
  const sched = new SyncScheduler({ core, log: noopLog, coalesceMs: 1000, backoffStepsMs: [50, 50, 50, 50, 50] })

  sched.notePeerCount(nb.id, 0)
  await sleep(60)
  t.is(counters.refresh, 1, 'first backoff fired')
  sched.notePeerCount(nb.id, 1)
  await sleep(130)
  t.is(counters.refresh, 1, 'no further backoff after a peer connected')

  sched.destroy()
})

test('trigger resets backoff and re-schedules rediscover', async function (t) {
  t.timeout(5000)
  const counters = { kick: 0, refresh: 0, update: 0 }
  const nb = fakeNotebook('aa'.repeat(32), counters)
  const core = makeFakeCore([nb])
  const sched = new SyncScheduler({ core, log: noopLog, coalesceMs: 40, backoffStepsMs: [5000] })

  sched.notePeerCount(nb.id, 0)
  await sleep(5)
  sched.trigger('resume')
  await sleep(80)
  // trigger's coalesced rediscover fired once; backoff reset so its 5s step has not
  t.is(counters.refresh, 1)

  sched.destroy()
})

test('searchNow redisovers immediately, bypassing coalescing', async function (t) {
  t.timeout(5000)
  const counters = { kick: 0, refresh: 0, update: 0 }
  const nb = fakeNotebook('aa'.repeat(32), counters)
  const core = makeFakeCore([nb])
  const sched = new SyncScheduler({ core, log: noopLog, coalesceMs: 5000, backoffStepsMs: [5000] })

  sched.searchNow()
  await sleep(10)
  t.is(counters.refresh, 1, 'searchNow rediscovered immediately')
  t.is(counters.kick, 1)

  sched.destroy()
})

test('catch-up hook runs exactly once per notebook at a time', async function (t) {
  t.timeout(5000)
  const counters = { kick: 0, refresh: 0, update: 0 }
  const nb = fakeNotebook('aa'.repeat(32), counters)
  const core = makeFakeCore([nb])
  const sched = new SyncScheduler({ core, log: noopLog, coalesceMs: 40, backoffStepsMs: [5000] })

  let running = 0
  let maxRunning = 0
  sched.setCatchUp(() => {
    running++
    maxRunning = Math.max(maxRunning, running)
    return new Promise((r) =>
      setTimeout(() => {
        running--
        r()
      }, 30)
    )
  })

  sched.searchNow()
  sched.searchNow()
  sched.searchNow()
  await sleep(150)
  t.is(maxRunning, 1, 'catch-up never ran concurrently for the same notebook')

  sched.destroy()
})
