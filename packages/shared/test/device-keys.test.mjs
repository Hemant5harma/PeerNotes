// Shared device-key text.
import assert from 'node:assert/strict'
import { NO_ACCOUNT_KEY_TEXT, DROP_KEY_LABEL } from '../src/device-keys.ts'

assert.ok(NO_ACCOUNT_KEY_TEXT.includes('recovery phrase'))
assert.equal(DROP_KEY_LABEL, 'Remove the account key from this device')
console.log('device-keys.test: ok')
