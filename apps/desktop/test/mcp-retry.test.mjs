import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'

const { retryOnAddrInUse } = createRequire(import.meta.url)('../main/mcp-retry.js')

const addrInUse = () => Object.assign(new Error('in use'), { code: 'EADDRINUSE' })

test('succeeds on the first try without sleeping', async () => {
  const slept = []
  const out = await retryOnAddrInUse(async () => 'ok', { delays: [1, 2], sleep: async (ms) => slept.push(ms) })
  assert.equal(out, 'ok')
  assert.deepEqual(slept, [])
})

test('succeeds after two EADDRINUSE failures with backoff', async () => {
  let calls = 0
  const slept = []
  const out = await retryOnAddrInUse(
    async () => {
      calls++
      if (calls <= 2) throw addrInUse()
      return 'up'
    },
    { delays: [200, 400, 800], sleep: async (ms) => slept.push(ms) }
  )
  assert.equal(out, 'up')
  assert.equal(calls, 3)
  assert.deepEqual(slept, [200, 400])
})

test('gives up after the retries and rethrows', async () => {
  let calls = 0
  await assert.rejects(
    retryOnAddrInUse(
      async () => {
        calls++
        throw addrInUse()
      },
      { delays: [1, 2, 3], sleep: async () => {} }
    ),
    (e) => e.code === 'EADDRINUSE'
  )
  assert.equal(calls, 4)
})

test('does not retry other errors', async () => {
  let calls = 0
  await assert.rejects(
    retryOnAddrInUse(
      async () => {
        calls++
        throw Object.assign(new Error('nope'), { code: 'EACCES' })
      },
      { delays: [1, 2], sleep: async () => {} }
    ),
    (e) => e.code === 'EACCES'
  )
  assert.equal(calls, 1)
})
