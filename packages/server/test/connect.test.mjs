import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildConnectInfo, run } from '../src/commands/connect.ts'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'server-connect-test-'))

function freshDir() {
  return fs.mkdtempSync(path.join(tmpRoot, 'd-'))
}

function makeCfg(overrides = {}) {
  return {
    version: 1,
    deviceName: 'Test server',
    mcp: {
      enabled: true,
      host: '127.0.0.1',
      port: 9876,
      allowedHosts: [],
      rateLimitPerMinute: 120,
      ...overrides.mcp
    },
    attachments: 'all',
    logLevel: 'info',
    ...overrides
  }
}

async function captureStderr(fn) {
  const originalError = console.error
  const originalWarn = console.warn
  const lines = []
  console.error = (...args) => lines.push(args.join(' '))
  console.warn = (...args) => lines.push(args.join(' '))
  try {
    const code = await fn()
    return { code, stderr: lines.join('\n') }
  } finally {
    console.error = originalError
    console.warn = originalWarn
  }
}

// Domain allowed host: buildConnectInfo returns the public https URL.
{
  const cfg = makeCfg({ mcp: { allowedHosts: ['notes.example.com'] } })
  const info = buildConnectInfo(cfg, 'tok')
  assert.equal(info.url, 'https://notes.example.com/mcp')
  assert.equal(info.tunnel, undefined)
  assert.match(info.claudeCode, /https:\/\/notes\.example\.com\/mcp/)
  assert.match(info.claudeCode, /Authorization: Bearer tok/)
  assert.equal(info.mcpServers.mcpServers['peernotes-server'].type, 'http')
  assert.equal(info.mcpServers.mcpServers['peernotes-server'].url, 'https://notes.example.com/mcp')
  assert.equal(info.mcpServers.mcpServers['peernotes-server'].headers.Authorization, 'Bearer tok')
}

// Loopback only: buildConnectInfo returns the local URL and an SSH tunnel line.
{
  const cfg = makeCfg()
  const info = buildConnectInfo(cfg, 'tok')
  assert.equal(info.url, 'http://127.0.0.1:9876/mcp')
  assert.equal(info.tunnel, 'ssh -N -L 9876:127.0.0.1:9876 <user>@<server>')
  assert.match(info.claudeCode, /http:\/\/127\.0\.0\.1:9876\/mcp/)
  assert.match(info.claudeCode, /Authorization: Bearer tok/)
  const server = info.mcpServers.mcpServers['peernotes-server']
  assert.equal(server.url, 'http://127.0.0.1:9876/mcp')
  assert.equal(server.headers.Authorization, 'Bearer tok')
}

// JSON output mode: buildConnectInfo returns an object with url, claudeCode,
// mcpServers, and no tunnel for a public host.
{
  const cfg = makeCfg({ mcp: { allowedHosts: ['notes.example.com'] } })
  const info = buildConnectInfo(cfg, 'tok', { json: true })
  assert.equal(info.url, 'https://notes.example.com/mcp')
  assert.equal(info.tunnel, undefined)
  assert.equal(typeof info.claudeCode, 'string')
  assert.ok(info.mcpServers)
  assert.ok(info.mcpServers.mcpServers['peernotes-server'])
}

// Missing token: run() returns non-zero and prints an error.
{
  const dir = freshDir()
  const { code, stderr } = await captureStderr(() =>
    run({}, { env: { PEERNOTES_DATA: dir }, socketPath: path.join(dir, 'control.sock') })
  )
  assert.notEqual(code, 0, 'missing token should return a non-zero exit code')
  assert.match(stderr, /No MCP token found/)
}

fs.rmSync(tmpRoot, { recursive: true, force: true })
console.log('connect tests passed')
