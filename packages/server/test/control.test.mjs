import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { startControlServer, request, ControlError, toListenPath, MAX_LINE_BYTES } from '../src/control.ts'
import { run as status } from '../src/commands/status.ts'
import { run as token } from '../src/commands/token.ts'
import { run as mcp } from '../src/commands/mcp.ts'
import './update.test.mjs'

const IS_WINDOWS = process.platform === 'win32'
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'server-control-test-'))

function captureConsole() {
  const stdout = []
  const stderr = []
  const originalLog = console.log
  const originalError = console.error
  const originalWarn = console.warn
  console.log = (...args) => stdout.push(args.join(' '))
  console.error = (...args) => stderr.push(args.join(' '))
  console.warn = (...args) => stderr.push(args.join(' '))
  return {
    stdout,
    stderr,
    restore() {
      console.log = originalLog
      console.error = originalError
      console.warn = originalWarn
    }
  }
}

function socketPath(label) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, label))
  return path.join(dir, 'control.sock')
}

// Round-trip the documented control methods.
{
  const sock = socketPath('roundtrip-')
  const statusValue = {
    linked: true,
    deviceName: 'Test server',
    spaces: [{ name: 'Personal', writable: true, sync: 'synced' }],
    peers: 3,
    attachments: { have: 5, total: 10 },
    mcp: { enabled: true, url: 'http://127.0.0.1:9876/mcp' }
  }
  const mcpValue = { Personal: 'write', Work: 'read' }
  let reloaded = false

  const server = await startControlServer(
    {
      status: () => statusValue,
      tokenReload: () => {
        reloaded = true
      },
      mcpEffective: () => mcpValue
    },
    sock
  )

  try {
    const gotStatus = await request(sock, 'status')
    assert.deepEqual(gotStatus, statusValue)

    const gotReload = await request(sock, 'token.reload')
    assert.equal(gotReload, null)
    assert.equal(reloaded, true)

    const gotMcp = await request(sock, 'mcp.effective')
    assert.deepEqual(gotMcp, mcpValue)

    await assert.rejects(request(sock, 'nope'), /unknown method/)

    if (!IS_WINDOWS) {
      assert.equal(fs.statSync(sock).mode & 0o777, 0o600, 'socket file mode 0600')
    }
  } finally {
    await server.close()
  }
}

// Connecting to a socket with no server throws a NOT_RUNNING error.
{
  const sock = socketPath('missing-')
  await assert.rejects(
    () => request(sock, 'status'),
    (err) => err instanceof ControlError && err.code === 'NOT_RUNNING'
  )
}

// `status --json` against a running server prints JSON.
{
  const sock = socketPath('status-json-')
  const value = {
    linked: true,
    deviceName: 'JSON server',
    spaces: [{ name: 'Personal', writable: true, sync: 'synced' }],
    peers: 7,
    attachments: { have: 1, total: 2 },
    mcp: { enabled: true, url: 'http://127.0.0.1:9876/mcp' }
  }
  const server = await startControlServer({ status: () => value }, sock)
  const cap = captureConsole()
  try {
    const code = await status({ json: true }, { socketPath: sock })
    assert.equal(code, 0)
    assert.equal(cap.stdout.length, 1)
    assert.deepEqual(JSON.parse(cap.stdout[0]), value)
    value.version = '0.1.0'
    value.updates = {
      channel: 'beta',
      auto: false,
      checks: true,
      window: '23:00-02:00',
      available: '0.9.0',
      last: { version: '0.1.1', result: 'failed', at: '2026-11-24T00:00:00Z' }
    }
    assert.equal(await status({}, { socketPath: sock }), 0)
    const text = cap.stdout[1]
    assert.match(text, /Version: 0\.1\.0/)
    assert.match(text, /channel=beta auto=false checks=true window=23:00-02:00/)
    assert.match(text, /Available update: 0\.9\.0/)
    assert.match(text, /Last update: 0\.1\.1 failed 2026-11-24T00:00:00Z/)
  } finally {
    cap.restore()
    await server.close()
  }
}

// `status` without a server prints "not running" and exits 3.
{
  const sock = socketPath('status-missing-')
  const cap = captureConsole()
  try {
    const code = await status({}, { socketPath: sock })
    assert.equal(code, 3)
    assert.ok(cap.stdout.some((line) => line.includes('not running')))
  } finally {
    cap.restore()
  }
}

// `token` with a bad subcommand exits 2 with usage.
{
  const cap = captureConsole()
  try {
    const code = await token({ subcommand: 'bad' }, {})
    assert.equal(code, 2)
    assert.ok(cap.stderr.some((line) => /Usage/.test(line)))
  } finally {
    cap.restore()
  }
}

// `mcp list` against a running server prints permissions.
{
  const sock = socketPath('mcp-list-')
  const perms = { Personal: 'write', Work: 'read', Archive: 'off' }
  const server = await startControlServer({ mcpEffective: () => perms }, sock)
  const cap = captureConsole()
  try {
    const code = await mcp({}, { socketPath: sock })
    assert.equal(code, 0)
    assert.equal(cap.stdout.length, 1)
    assert.deepEqual(JSON.parse(cap.stdout[0]), perms)
  } finally {
    cap.restore()
    await server.close()
  }
}

// C4: a non-object JSON line gets an error reply and the server stays up; an
// over-long line drops the connection; the server keeps serving afterwards.
{
  const sock = socketPath('hardening-')
  const server = await startControlServer({ status: () => ({ ok: 1 }) }, sock)
  const exchange = (payload) =>
    new Promise((resolve, reject) => {
      const socket = net.createConnection(toListenPath(sock), () => socket.write(payload))
      let data = ''
      let closed = false
      socket.on('data', (d) => {
        data += d.toString('utf8')
        if (data.includes('\n')) {
          socket.destroy()
          resolve({ data, closed })
        }
      })
      socket.on('error', () => {
        /* dropped connection is expected for the oversized line */
      })
      socket.on('close', () => {
        closed = true
        resolve({ data, closed })
      })
      setTimeout(() => {
        socket.destroy()
        reject(new Error('no reply'))
      }, 5000)
    })
  try {
    for (const bad of ['null', '42', '"str"', '[1]']) {
      const r = await exchange(bad + '\n')
      const reply = JSON.parse(r.data.split('\n')[0])
      assert.equal(reply.ok, false, `${bad} gets an error reply`)
      assert.match(reply.error, /JSON object/)
    }
    const big = await exchange('{"id":1,"method":"' + 'x'.repeat(MAX_LINE_BYTES + 10) + '"}\n')
    assert.equal(big.data, '', 'oversized line gets no reply')
    assert.ok(big.closed, 'oversized line drops the connection')
    const noNewline = await exchange('y'.repeat(MAX_LINE_BYTES * 2))
    assert.equal(noNewline.data, '', 'unterminated oversized input gets no reply')
    assert.ok(noNewline.closed, 'unterminated oversized input drops the connection')
    assert.deepEqual(await request(sock, 'status'), { ok: 1 }, 'server still serves after bad input')
  } finally {
    await server.close()
  }
}

fs.rmSync(tmpRoot, { recursive: true, force: true })
console.log('control tests passed')

// A reachable but hung control socket cannot keep an updater health probe open.
{
  const sock = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hung-control-')), 'control.sock')
  const connections = new Set()
  const server = net.createServer((socket) => {
    connections.add(socket)
    socket.on('close', () => connections.delete(socket))
  })
  await new Promise((resolve) => server.listen(toListenPath(sock), resolve))
  try {
    await assert.rejects(request(sock, 'status', 20), (err) => err instanceof ControlError && err.code === 'TIMEOUT')
  } finally {
    for (const socket of connections) socket.destroy()
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(path.dirname(sock), { recursive: true, force: true })
  }
}
