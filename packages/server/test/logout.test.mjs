// `peernotes-server logout`: control socket
// parameters, exit codes, confirmation and the no-service path. The engine side
// (removal, delivery, erase) is covered by packages/core/test/logout.test.js.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startControlServer, request } from '../src/control.ts'
import { paths } from '../src/paths.ts'
import { run as logout } from '../src/commands/logout.ts'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'server-logout-test-'))
const newDataDir = () => fs.mkdtempSync(path.join(tmpRoot, 'data-'))

function capture() {
  const out = []
  const err = []
  return { out, err, ctx: { out: (l) => out.push(l), err: (l) => err.push(l) } }
}

async function withService(result, fn) {
  const dataDir = newDataDir()
  const received = []
  const server = await startControlServer(
    {
      status: () => ({ linked: true }),
      logout: (params) => {
        received.push(params)
        return result
      }
    },
    paths(dataDir).controlSock
  )
  try {
    await fn(dataDir, received)
  } finally {
    await server.close()
  }
}

// The control socket carries parameters to the handler.
await withService({ erased: true }, async (dataDir, received) => {
  const res = await request(paths(dataDir).controlSock, 'logout', 5000, { force: true })
  assert.deepEqual(res, { erased: true })
  assert.deepEqual(received, [{ force: true }])
  await request(paths(dataDir).controlSock, 'logout', 5000)
  assert.deepEqual(received.at(-1), { force: false }, 'no params means no force')
})

// Running service, logged out: exit 0 and the service hint.
await withService({ erased: true, removalDelivered: true }, async (dataDir, received) => {
  const c = capture()
  assert.equal(await logout({ data: dataDir, yes: true }, c.ctx), 0)
  assert.deepEqual(received, [{ force: false }])
  assert.ok(c.out.some((l) => l.includes('Logged out')))
  assert.ok(c.out.some((l) => l.includes('systemctl disable --now peernotes-server')))
})

// No other device reached: exit 3, nothing erased; --force is passed through.
await withService({ erased: false, removalDelivered: false }, async (dataDir, received) => {
  const c = capture()
  assert.equal(await logout({ data: dataDir, yes: true }, c.ctx), 3)
  assert.ok(c.err.some((l) => l.includes('--force')))
  await logout({ data: dataDir, yes: true, force: true }, capture().ctx)
  assert.deepEqual(received.at(-1), { force: true })
})

// Only device on the account: exit 4.
await withService({ erased: false, lastDevice: true, phraseSaved: false }, async (dataDir) => {
  const c = capture()
  assert.equal(await logout({ data: dataDir, yes: true }, c.ctx), 4)
  assert.ok(c.err.some((l) => l.includes('only device')))
})

// Without --yes the operator must type "logout"; anything else cancels.
await withService({ erased: true }, async (dataDir, received) => {
  const c = capture()
  assert.equal(await logout({ data: dataDir }, { ...c.ctx, ask: async () => 'no' }), 1)
  assert.equal(received.length, 0, 'cancelled before asking the service')
  assert.equal(await logout({ data: dataDir }, { ...capture().ctx, ask: async () => ' LOGOUT ' }), 0)
  assert.equal(received.length, 1)
})

// No service running: the command opens the engine itself, under the lock, and closes it.
{
  const dataDir = newDataDir()
  const calls = []
  const c = capture()
  const code = await logout(
    { data: dataDir, yes: true, force: true },
    {
      ...c.ctx,
      startServer: async (dir) => {
        calls.push(['start', dir, fs.existsSync(paths(dir).lock)])
        return {
          logout: async (params) => {
            calls.push(['logout', params])
            return { erased: true }
          },
          close: async () => {
            calls.push(['close'])
          }
        }
      }
    }
  )
  assert.equal(code, 0)
  assert.deepEqual(calls, [['start', dataDir, true], ['logout', { force: true }], ['close']])
  assert.equal(fs.existsSync(paths(dataDir).lock), false, 'the lock is released')
}

fs.rmSync(tmpRoot, { recursive: true, force: true })
console.log('logout tests passed')
