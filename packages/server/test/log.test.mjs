import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createLogger, redact } from '../src/log.ts'

function captured(code) {
  return spawnSync(process.execPath, ['--experimental-strip-types', '--eval', code], {
    encoding: 'utf8'
  })
}

const token = 'a'.repeat(64)
const id64 = 'b'.repeat(64)
const code8 = '12345678'

// Emits one JSON line per call
{
  const out = captured(`
    import { createLogger } from './src/log.ts'
    const log = createLogger({ level: 'info' })
    log.log('info', 'hello', { x: 1 })
    log.log('warn', 'again', { y: 2 })
  `)
  assert.equal(out.status, 0, out.stderr)
  const lines = out.stdout.trim().split('\n')
  assert.equal(lines.length, 2)
  const first = JSON.parse(lines[0])
  assert.equal(first.level, 'info')
  assert.equal(first.event, 'hello')
  assert.equal(first.x, 1)
  const second = JSON.parse(lines[1])
  assert.equal(second.level, 'warn')
  assert.equal(second.event, 'again')
}

// logLevel filters
{
  const out = captured(`
    import { createLogger } from './src/log.ts'
    const log = createLogger({ level: 'warn' })
    log.log('debug', 'dbg')
    log.log('info', 'inf')
    log.log('warn', 'wrn')
    log.log('error', 'err')
  `)
  assert.equal(out.status, 0, out.stderr)
  const lines = out.stdout.trim().split('\n')
  assert.equal(lines.length, 2)
  assert.equal(JSON.parse(lines[0]).level, 'warn')
  assert.equal(JSON.parse(lines[1]).level, 'error')
}

// Redaction of token, 8-digit code, and 64-hex id
{
  const out = captured(`
    import { createLogger } from './src/log.ts'
    const log = createLogger({ level: 'info' })
    log.log('info', 'secrets', { token: '${token}', code: '${code8}', id: '${id64}' })
  `)
  assert.equal(out.status, 0, out.stderr)
  const line = out.stdout.trim()
  assert.ok(!line.includes(token), 'token must be redacted')
  assert.ok(!line.includes(code8), 'code must be redacted')
  assert.ok(!line.includes(id64), 'id must be redacted')
  const parsed = JSON.parse(line)
  assert.equal(parsed.token, '<hex>')
  assert.equal(parsed.code, '<code>')
  assert.equal(parsed.id, '<hex>')
}

// Long field is truncated
{
  const out = captured(`
    import { createLogger } from './src/log.ts'
    const long = 'Z'.repeat(400)
    const log = createLogger({ level: 'info' })
    log.log('info', 'long', { body: long })
  `)
  assert.equal(out.status, 0, out.stderr)
  const parsed = JSON.parse(out.stdout.trim())
  assert.equal(parsed.body.length, 300)
}

console.log('log tests passed')
