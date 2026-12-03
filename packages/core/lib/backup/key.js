'use strict'

// Backup key lifecycle. The 32-byte key lives in the Personal space
// (setting `backup.key`, hex) so every device of the same person can restore / take over,
// and is added to the recovery kit by import-export.buildRecoveryKit.

const b4a = require('b4a')
const bcrypto = require('./crypto')
const reader = require('../reader')

const KEY_SETTING = 'backup.key'

async function personalSpaceId(core) {
  for (const s of await core.listSpaces()) if (s.kind === 'personal') return s.spaceId
  return null
}

function parseKeyHex(hexStr) {
  if (typeof hexStr !== 'string' || !/^[0-9a-f]{64}$/i.test(hexStr)) return null
  return b4a.from(hexStr.toLowerCase(), 'hex')
}

// Returns the key Buffer or null.
async function getBackupKey(core) {
  const sid = await personalSpaceId(core)
  if (!sid) return null
  const s = await reader.getSetting(core._getSpace(sid).view, KEY_SETTING)
  return s ? parseKeyHex(s.value) : null
}

// Returns { key, created }. Creates and stores a new random key when none exists.
async function ensureBackupKey(core) {
  const existing = await getBackupKey(core)
  if (existing) return { key: existing, created: false }
  const sid = await personalSpaceId(core)
  if (!sid) throw new Error('No Personal space')
  const key = bcrypto.generateKey()
  await core.settingPut({ spaceId: sid, key: KEY_SETTING, value: b4a.toString(key, 'hex') })
  return { key, created: true }
}

// Store a key obtained elsewhere (recovery kit / restore). Refuses to overwrite a different key.
async function importBackupKey(core, hexStr) {
  const key = parseKeyHex(hexStr)
  if (!key) throw new Error('Invalid backup key')
  const existing = await getBackupKey(core)
  if (existing && !b4a.equals(existing, key)) throw new Error('A different backup key already exists')
  if (!existing) {
    const sid = await personalSpaceId(core)
    await core.settingPut({ spaceId: sid, key: KEY_SETTING, value: b4a.toString(key, 'hex') })
  }
  return key
}

module.exports = { KEY_SETTING, getBackupKey, ensureBackupKey, importBackupKey, parseKeyHex, personalSpaceId }
