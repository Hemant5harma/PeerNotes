// Shared recovery-file rules.
import assert from 'node:assert/strict'
import {
  RECOVERY_MIN_PASSWORD,
  recoveryPasswordProblem,
  recoveryFileName,
  RECOVERY_FILE_WARNING
} from '../src/recovery-file.ts'

assert.equal(RECOVERY_MIN_PASSWORD, 10)
assert.equal(recoveryPasswordProblem('', ''), 'Choose a password.')
assert.equal(recoveryPasswordProblem('short1234', 'short1234'), 'Use at least 10 characters (9 so far).')
assert.equal(recoveryPasswordProblem('long enough', ''), 'Type the password again.')
assert.equal(recoveryPasswordProblem('long enough', 'long enougH'), "The two passwords don't match.")
assert.equal(recoveryPasswordProblem('long enough', 'long enough'), null)
assert.equal(
  recoveryPasswordProblem('🔑🔑🔑🔑🔑🔑🔑🔑🔑🔑', '🔑🔑🔑🔑🔑🔑🔑🔑🔑🔑'),
  null,
  'counts characters, not UTF-16 units'
)
assert.equal(recoveryFileName(new Date(2026, 10, 3)), 'PeerNotes recovery 2026-11-03.peernotes-recovery')
assert.ok(RECOVERY_FILE_WARNING.includes('cannot recover'))
console.log('recovery-file.test: ok')
