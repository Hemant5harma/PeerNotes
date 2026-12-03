import assert from 'node:assert/strict'
import { parseJoinLink } from '../src/joinLink.ts'

// Only code links are recognized; any other peernotes:// URL is unknown.
for (const url of ['peernotes://join?i=abc123xyz', 'peernotes://join', 'peernotes://other?c=12345678']) {
  assert.equal(parseJoinLink(url), null)
}
assert.equal(parseJoinLink('peernotes://link?c=12345678'), '12345678')
assert.equal(parseJoinLink('PEERNOTES://LINK/?c=12345678'), '12345678')
assert.equal(parseJoinLink('peernotes://link?c=1234'), null)
assert.equal(parseJoinLink('peernotes://link?c=abcdefgh'), null)
assert.equal(parseJoinLink('https://join?i=abc'), null)
assert.equal(parseJoinLink(undefined), null)
await import('./sharing-ui.test.mjs')
await import('./account-sharing.test.mjs')
await import('./updates-ui.test.mjs')
console.log('join-link tests passed')
