import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, assertSafeBind, resolveLogLevel } from '../src/config.ts'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'server-config-test-'))

function clean() {
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.mkdirSync(tmp, { recursive: true })
}

function cfg(fileContent, env = {}) {
  clean()
  if (fileContent !== undefined) {
    fs.writeFileSync(path.join(tmp, 'server.json'), JSON.stringify(fileContent), 'utf8')
  }
  return loadConfig({ dataDir: tmp, env })
}

function expectThrows(fn, expected) {
  try {
    fn()
    throw new Error('expected throw')
  } catch (err) {
    assert.ok(err.message.includes(expected), `expected "${expected}" in "${err.message}"`)
  }
}

// Defaults when file is missing
{
  const c = cfg(undefined)
  assert.equal(c.version, 1)
  assert.equal(c.deviceName, 'Home server')
  assert.equal(c.mcp.enabled, true)
  assert.equal(c.mcp.host, '127.0.0.1')
  assert.equal(c.mcp.port, 9876)
  assert.deepEqual(c.mcp.allowedHosts, [])
  assert.equal(c.mcp.rateLimitPerMinute, 120)
  assert.equal(c.attachments, 'all')
  assert.equal(c.logLevel, 'info')
}

// Env overrides apply
{
  const c = cfg(undefined, {
    PEERNOTES_MCP_HOST: '0.0.0.0',
    PEERNOTES_MCP_PORT: '3000',
    PEERNOTES_MCP_ALLOWED_HOSTS: 'host1, host2',
    PEERNOTES_LOG_LEVEL: 'debug'
  })
  assert.equal(c.mcp.host, '0.0.0.0')
  assert.equal(c.mcp.port, 3000)
  assert.deepEqual(c.mcp.allowedHosts, ['host1', 'host2'])
  assert.equal(c.logLevel, 'debug')
}

// Blank env values count as unset (a blank PEERNOTES_MCP_PORT must not become 0 → random port)
{
  assert.equal(cfg(undefined, { PEERNOTES_MCP_PORT: '' }).mcp.port, 9876)
  assert.equal(cfg(undefined, { PEERNOTES_MCP_PORT: '   ' }).mcp.port, 9876)
  assert.equal(
    cfg({ mcp: { port: 5000 } }, { PEERNOTES_MCP_PORT: '' }).mcp.port,
    5000,
    'blank port env leaves the file value'
  )
  assert.equal(cfg(undefined, { PEERNOTES_MCP_HOST: '' }).mcp.host, '127.0.0.1')
  assert.equal(cfg(undefined, { PEERNOTES_MCP_HOST: ' 0.0.0.0 ' }).mcp.host, '0.0.0.0', 'host env is trimmed')
  assert.equal(
    cfg(undefined, { PEERNOTES_MCP_HOST: ' 0.0.0.0' }).mcp.host,
    '0.0.0.0',
    'leading whitespace host env is trimmed'
  )
  assert.equal(cfg({ logLevel: 'warn' }, { PEERNOTES_LOG_LEVEL: ' ' }).logLevel, 'warn')
}

// Env port outside 0-65535 throws with a clear error
{
  expectThrows(() => cfg(undefined, { PEERNOTES_MCP_PORT: '70000' }), 'PEERNOTES_MCP_PORT must be an integer')
  expectThrows(() => cfg(undefined, { PEERNOTES_MCP_PORT: '-1' }), 'PEERNOTES_MCP_PORT must be an integer')
  expectThrows(() => cfg(undefined, { PEERNOTES_MCP_PORT: 'nope' }), 'PEERNOTES_MCP_PORT must be an integer')
}

// Env log level must be one of the logger's allowed levels
{
  expectThrows(
    () => cfg(undefined, { PEERNOTES_LOG_LEVEL: 'verbose' }),
    'PEERNOTES_LOG_LEVEL must be one of debug|info|warn|error, got "verbose"'
  )
}

// resolveLogLevel: what cli.ts/run.ts create their loggers with
{
  clean()
  assert.equal(resolveLogLevel({ dataDir: tmp, env: { PEERNOTES_LOG_LEVEL: 'debug' } }), 'debug')
  assert.equal(resolveLogLevel({ dataDir: tmp, env: {} }), 'info', 'no config file → default level')
  fs.writeFileSync(path.join(tmp, 'server.json'), '{ broken', 'utf8')
  assert.equal(
    resolveLogLevel({ dataDir: tmp, env: {} }),
    'info',
    'unreadable config → default level (run still logs the real error)'
  )
  assert.equal(
    resolveLogLevel({ dataDir: tmp, env: { PEERNOTES_LOG_LEVEL: 'error' } }),
    'info',
    'env override cannot rescue an invalid config file'
  )
}

// Unknown top-level key throws naming the field
{
  expectThrows(() => cfg({ unexpected: true }), 'unknown field "unexpected"')
}

// Wrong type throws naming the field
{
  expectThrows(() => cfg({ deviceName: 123 }), 'deviceName" must be a string')
  expectThrows(() => cfg({ mcp: { port: 'nope' } }), 'mcp.port" must be a number')
}

// Bad attachments value throws naming the field
{
  expectThrows(() => cfg({ attachments: 'some' }), 'attachments" must be "all" or "none"')
}

// Bad logLevel value throws naming the field
{
  expectThrows(() => cfg({ logLevel: 'verbose' }), 'logLevel" must be one of debug|info|warn|error')
}

// assertSafeBind refuses 0.0.0.0 with no allow-list
{
  const c = cfg({ mcp: { host: '0.0.0.0' } })
  expectThrows(() => assertSafeBind(c), 'allowedHosts')
}

// assertSafeBind refuses a specific non-loopback address with no allow-list
{
  const c = cfg({ mcp: { host: '192.168.1.5' } })
  expectThrows(() => assertSafeBind(c), 'allowedHosts')
}

// assertSafeBind allows 127.0.0.1 with empty allow-list
{
  const c = cfg({ mcp: { host: '127.0.0.1' } })
  assert.doesNotThrow(() => assertSafeBind(c))
}

// assertSafeBind allows any 127.x loopback address with empty allow-list
{
  const c = cfg({ mcp: { host: '127.0.0.2' } })
  assert.doesNotThrow(() => assertSafeBind(c))
}

// assertSafeBind allows 0.0.0.0 with non-empty allow-list
{
  const c = cfg({ mcp: { host: '0.0.0.0', allowedHosts: ['localhost'] } })
  assert.doesNotThrow(() => assertSafeBind(c))
}

// mcp.port / mcp.rateLimitPerMinute in server.json are validated like the env override
{
  expectThrows(() => cfg({ mcp: { port: 70000 } }), 'Config field "mcp.port" must be an integer between 0 and 65535')
  expectThrows(() => cfg({ mcp: { port: -1 } }), 'Config field "mcp.port"')
  expectThrows(() => cfg({ mcp: { port: 80.5 } }), 'Config field "mcp.port"')
  assert.equal(cfg({ mcp: { port: 0 } }).mcp.port, 0, 'port 0 (random free port) is valid')
  assert.equal(cfg({ mcp: { port: 65535 } }).mcp.port, 65535)
  expectThrows(
    () => cfg({ mcp: { rateLimitPerMinute: 0 } }),
    'Config field "mcp.rateLimitPerMinute" must be a positive integer'
  )
  expectThrows(() => cfg({ mcp: { rateLimitPerMinute: -5 } }), 'Config field "mcp.rateLimitPerMinute"')
  expectThrows(() => cfg({ mcp: { rateLimitPerMinute: 1.5 } }), 'Config field "mcp.rateLimitPerMinute"')
  assert.equal(cfg({ mcp: { rateLimitPerMinute: 30 } }).mcp.rateLimitPerMinute, 30)
}

console.log('config tests passed')

// defaultDataDir: a blank PEERNOTES_DATA counts as unset (never the cwd)
{
  const { defaultDataDir } = await import('../src/paths.ts')
  const saved = process.env.PEERNOTES_DATA
  const home = path.join(os.homedir(), '.peernotes-server')
  try {
    process.env.PEERNOTES_DATA = ''
    assert.equal(defaultDataDir(), home)
    process.env.PEERNOTES_DATA = '   '
    assert.equal(defaultDataDir(), home)
    process.env.PEERNOTES_DATA = '/srv/pn'
    assert.equal(defaultDataDir(), '/srv/pn')
  } finally {
    if (saved === undefined) delete process.env.PEERNOTES_DATA
    else process.env.PEERNOTES_DATA = saved
  }
}

// C1: attachment blob cap — default 100 MB, server.json override, env override
{
  const { maxBlobBytes } = await import('../src/config.ts')
  assert.equal(cfg(undefined).maxBlobMb, 100, 'default cap is 100 MB')
  assert.equal(maxBlobBytes(cfg(undefined)), 100 * 1024 * 1024)
  assert.equal(cfg({ maxBlobMb: 25 }).maxBlobMb, 25, 'server.json override')
  assert.equal(cfg({ maxBlobMb: 25 }, { PEERNOTES_MAX_BLOB_MB: '5' }).maxBlobMb, 5, 'env beats server.json')
  assert.equal(maxBlobBytes(cfg({ maxBlobMb: 0.5 })), 512 * 1024)
  assert.equal(cfg(undefined, { PEERNOTES_MAX_BLOB_MB: '  ' }).maxBlobMb, 100, 'blank env counts as unset')
  expectThrows(() => cfg({ maxBlobMb: 0 }), 'maxBlobMb')
  expectThrows(() => cfg({ maxBlobMb: 'big' }), 'maxBlobMb')
  expectThrows(() => cfg(undefined, { PEERNOTES_MAX_BLOB_MB: 'abc' }), 'PEERNOTES_MAX_BLOB_MB')
  expectThrows(() => cfg(undefined, { PEERNOTES_MAX_BLOB_MB: '-1' }), 'PEERNOTES_MAX_BLOB_MB')
}
