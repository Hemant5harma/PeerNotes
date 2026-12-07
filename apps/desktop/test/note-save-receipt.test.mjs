import assert from 'node:assert/strict'
import test from 'node:test'
import { noteSaveReceipt, spaceSyncReceipt } from '../../../packages/shared/src/note-save-receipt.ts'

test('desktop receipt separates a local save from peer delivery', () => {
  assert.deepEqual(noteSaveReceipt('clean', false, null), {
    state: 'pending',
    saveLabel: 'Saved on this device',
    syncLabel: 'Not synced yet'
  })
  assert.equal(noteSaveReceipt('clean', false, 'synced').syncLabel, 'Synced')
  assert.equal(noteSaveReceipt('clean', false, 'offline').syncLabel, 'Offline')
  assert.equal(spaceSyncReceipt({ state: 'syncing', activeOthers: 1 }), 'pending')
  assert.equal(spaceSyncReceipt({ state: 'solo', activeOthers: 0 }), 'offline')
  assert.equal(spaceSyncReceipt({ state: 'offline', activeOthers: 1 }), 'offline')
})
