'use strict'

// Per-device MCP permissions. Stored in the Personal space
// as the setting `device.<deviceId>.mcp`; the server reads it, the desktop writes
// it through account.device.mcp.set. Missing or invalid -> default deny.

const LEVELS = ['off', 'read', 'write']

function deviceMcpKey(deviceId) {
  return 'device.' + deviceId + '.mcp'
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

// Pure and total: any input yields a well-formed value. `enabled` only counts
// when `spaces` is an object (matches the server's own reading); 'off' entries
// and unknown levels are dropped, since absent means off. askBeforeEachWrite is
// always false (nobody is present on a server to approve a write).
function normalizeDeviceMcp(raw) {
  const value = { v: 1, enabled: false, spaces: {}, askBeforeEachWrite: false }
  if (!isPlainObject(raw) || raw.enabled !== true || !isPlainObject(raw.spaces)) return value
  value.enabled = true
  for (const [spaceId, level] of Object.entries(raw.spaces)) {
    if (level === 'read' || level === 'write') value.spaces[spaceId] = level
  }
  return value
}

module.exports = { LEVELS, deviceMcpKey, normalizeDeviceMcp, isPlainObject }
