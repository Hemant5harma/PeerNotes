// Pure-logic tests for QR / deep-link parsing (src/qr.ts, src/deeplinks.ts parse helpers).
import assert from 'node:assert/strict'
import { parseLinkQr } from '../src/qr.ts'

assert.equal(parseLinkQr('peernotes://link?c=12345678'), '12345678')
assert.equal(parseLinkQr('peernotes://link?c=1234'), null)
assert.equal(parseLinkQr('peernotes://join?i=ybndrfg8'), null)
assert.equal(parseLinkQr(''), null)
assert.equal(parseLinkQr('hello'), null)
assert.equal(parseLinkQr('https://example.com'), null)

console.log('qr.test: ok')
