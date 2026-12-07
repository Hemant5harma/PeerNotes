import assert from 'node:assert/strict'
import test from 'node:test'
import { noteSaveReceipt } from '../../../packages/shared/src/note-save-receipt.ts'

test('Android receipt delays Saving and makes a failed save actionable', () => {
  assert.deepEqual(noteSaveReceipt('dirty', false, 'offline'), noteSaveReceipt('clean', false, 'offline'))
  assert.equal(noteSaveReceipt('saving', false, 'offline').saveLabel, 'Saved on this device')
  assert.equal(noteSaveReceipt('clean', false, 'synced').syncLabel, 'Synced')
  assert.equal(noteSaveReceipt('dirty', false, 'synced').syncLabel, 'Not synced yet')
  assert.deepEqual(noteSaveReceipt('saving', true, 'offline'), {
    state: 'saving',
    saveLabel: 'Saving…',
    syncLabel: null
  })
  assert.deepEqual(noteSaveReceipt('error', false, 'synced'), {
    state: 'error',
    saveLabel: "Couldn't save · Retry",
    syncLabel: null
  })
})
