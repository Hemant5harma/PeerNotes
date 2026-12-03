// Regression test for the background-sync toggle OFF bug.
//
// `foreground.ts` imports native modules that cannot run under Node, so the
// effective-state decision lives in `backgroundSyncDecision.ts` and is tested
// here. The original bug set `enabled = true` after stopping the service, so
// turning sync off persisted and returned "on"; the helper must return false
// whenever `on` is false.

import assert from 'node:assert/strict'
import { effectiveBackgroundSyncEnabled } from '../src/backgroundSyncDecision.ts'

// Turning on follows whether the native service actually started.
assert.equal(effectiveBackgroundSyncEnabled(true, true), true)
assert.equal(effectiveBackgroundSyncEnabled(true, false), false)

// Turning off is always off, regardless of stop-service success.
assert.equal(effectiveBackgroundSyncEnabled(false, true), false)
assert.equal(effectiveBackgroundSyncEnabled(false, false), false)

console.log('background-sync.test: ok')
