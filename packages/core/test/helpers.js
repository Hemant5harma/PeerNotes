const b4a = require('b4a')
const tmp = require('test-tmp')
const createTestnet = require('hyperdht/testnet')
const { newId, isHex } = require('../lib/ids')

function fakeView() {
  const map = new Map()
  return {
    async get(k) {
      if (!map.has(k)) return null
      return { key: k, value: structuredClone(map.get(k)) }
    },
    async put(k, v) {
      map.set(k, structuredClone(v))
    },
    async del(k) {
      map.delete(k)
    },
    createReadStream({ gte, lt }, { reverse = false, limit = -1 } = {}) {
      const keys = [...map.keys()].filter((k) => k >= gte && k < lt).sort()
      if (reverse) keys.reverse()
      if (limit >= 0 && keys.length > limit) keys.length = limit
      let i = 0
      return {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              if (i >= keys.length) return { done: true, value: undefined }
              const key = keys[i++]
              return { done: false, value: { key, value: structuredClone(map.get(key)) } }
            }
          }
        }
      }
    },
    // Write-through batch: same semantics as a Hyperbee batch for tests that do not
    // inspect flushing (apply.test.js has its own buffering batch).
    batch() {
      return { get: this.get, put: this.put, del: this.del, createReadStream: this.createReadStream, async flush() {} }
    },
    _map: map
  }
}

function fakeHost() {
  const added = []
  const removed = []
  return {
    added,
    removed,
    interrupted: null,
    async addWriter(key, opts) {
      added.push({ key: b4a.toString(key, 'hex'), opts })
    },
    async removeWriter(key) {
      removed.push(b4a.toString(key, 'hex'))
    },
    removeable(key) {
      void key
      return true
    },
    interrupt(reason) {
      this.interrupted = reason
    }
  }
}

function node(writerHex, value) {
  return { value, from: { key: b4a.from(writerHex, 'hex') } }
}

async function testnet(t) {
  return createTestnet(3, { teardown: t.teardown })
}

async function waitFor(fn, ms = 30000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('waitFor timeout')
}

module.exports = { fakeView, fakeHost, node, testnet, waitFor, newId, isHex, tmp }
