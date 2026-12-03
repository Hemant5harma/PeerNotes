const test = require('brittle')
const { redact, createLogger } = require('../lib/log')

test('redact removes 64-hex keys', function (t) {
  const hex64 = 'ab'.repeat(32)
  t.ok(redact('key=' + hex64).includes('<hex>'))
  t.absent(redact('key=' + hex64).includes(hex64))
})

test('redact removes invites and z32', function (t) {
  t.ok(redact('peernotes1:ybndrfg8ejkmcpqxot1uwisza345h769ybnd').includes('<invite>'))
  const z = 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8'
  t.ok(redact('x=' + z).includes('<z32>'))
})

test('invalid params style logger ring', function (t) {
  const logger = createLogger()
  logger.log('info', 'test-event', { code: 'OK', n: 1 })
  const lines = logger.lines()
  t.ok(lines.length >= 1)
  t.ok(lines[0].includes('test-event'))
})
