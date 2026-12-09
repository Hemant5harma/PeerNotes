import assert from 'node:assert/strict'
import test from 'node:test'
import { noteSaveReceipt } from '../../../packages/shared/src/note-save-receipt.ts'

test('Android receipt delays Saving and makes a failed save actionable', () => {
  assert.equal(noteSaveReceipt('dirty', false, 'offline').saveLabel, 'Unsaved changes')
  assert.equal(noteSaveReceipt('saving', false, 'offline').saveLabel, 'Unsaved changes')
  assert.equal(noteSaveReceipt('clean', false, 'synced').syncLabel, 'Synced')
  assert.equal(noteSaveReceipt('dirty', false, 'synced').syncLabel, 'Not synced yet')
  assert.equal(noteSaveReceipt('dirty', false, 'offline').syncLabel, 'Offline')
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
