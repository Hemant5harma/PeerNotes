const { PeerNotesError } = require('./errors')
const { isHex } = require('./ids')
const { MAX_NOTE_TOTAL_INFLATED, MAX_NOTE_UPDATE } = require('./constants')

// Param validation for the RPC surface.

const TABLES = {
  'privacy.set': { spaceId: 'hex64', kind: 'string', id: 'hex32', private: 'boolean' },
  'privacy.list': { spaceId: 'hex64' },
  'privacy.preview': { spaceId: 'hex64', grant: 'object' },
  'privacy.writing': { spaceId: 'hex64', noteId: 'hex32', text: 'noteText' },
  'privacy.handwriting': { spaceId: 'hex64', noteId: 'hex32' },
  'app.networkChanged': { online: 'boolean?', expensive: 'boolean?' },
  'app.wake': {},
  'app.suspend': {},
  'app.resume': {},
  'sync.searchNow': {},
  'sync.status': {},
  'themes.list': {},
  'themes.save': { themeId: 'hex32?', name: 'string', colours: 'string', font: 'string' },
  'themes.remove': { themeId: 'hex32' },
  'spaces.list': {},
  'spaces.create': { name: 'string' },
  'spaces.createShared': { name: 'string' },
  'spaces.leave': { spaceId: 'hex64' },
  'spaces.delete': { spaceId: 'hex64' },
  'folders.list': { spaceId: 'hex64' },
  'folders.create': { spaceId: 'hex64', name: 'string', parentId: 'hex32?', order: 'string?' },
  'folders.update': {
    spaceId: 'hex64',
    folderId: 'hex32',
    name: 'string?',
    parentId: 'hex32?',
    order: 'string?',
    color: 'string?',
    icon: 'string?',
    sort: 'string?',
    view: 'string?'
  },
  'folders.delete': { spaceId: 'hex64', folderId: 'hex32' },
  'folders.restore': { spaceId: 'hex64', folderId: 'hex32' },
  'notes.list': { spaceId: 'hex64', folderId: 'hex32?' },
  'notes.titles': { spaceId: 'hex64' },
  'notes.get': { spaceId: 'hex64', noteId: 'hex32' },
  'notes.create': { spaceId: 'hex64', folderId: 'hex32', name: 'string', order: 'string?', update: 'string?' },
  'presence.publish': { spaceId: 'hex64', noteId: 'hex32', update: 'base64' },
  'notes.update': { spaceId: 'hex64', noteId: 'hex32', update: 'noteUpdate' },
  'notes.inkCreate': { spaceId: 'hex64', folderId: 'hex32', name: 'string' },
  'notes.inkRead': { spaceId: 'hex64', noteId: 'hex32', cursor: 'hex32?' },
  'notes.inkPreview': { spaceId: 'hex64', noteId: 'hex32', line: 'string' },
  'notes.inkAppend': { spaceId: 'hex64', noteId: 'hex32', line: 'string' },
  'notes.createText': { spaceId: 'hex64', folderId: 'hex32', name: 'string', order: 'string?', text: 'string' },
  'notes.updateText': { spaceId: 'hex64', noteId: 'hex32', text: 'noteText', expectedText: 'noteText?' },
  'notes.rename': { spaceId: 'hex64', noteId: 'hex32', name: 'string' },
  'notes.move': { spaceId: 'hex64', noteId: 'hex32', folderId: 'hex32' },
  'notes.pin': { spaceId: 'hex64', noteId: 'hex32', pinned: 'boolean' },
  'notes.delete': { spaceId: 'hex64', noteId: 'hex32' },
  'notes.deleteEmpty': { spaceId: 'hex64', noteId: 'hex32' },
  'notes.restore': { spaceId: 'hex64', noteId: 'hex32' },
  'notes.history': { spaceId: 'hex64', noteId: 'hex32' },
  'notes.historySummary': { spaceId: 'hex64', noteId: 'hex32' },
  'notes.version': { spaceId: 'hex64', noteId: 'hex32', versionId: 'hex32' },
  'notes.saveVersion': { spaceId: 'hex64', noteId: 'hex32', label: 'string' },
  'notes.restoreVersion': { spaceId: 'hex64', noteId: 'hex32', versionId: 'hex32' },
  'notes.copyVersionAsNote': { spaceId: 'hex64', noteId: 'hex32', versionId: 'hex32' },
  'notes.backlinks': { spaceId: 'hex64', noteId: 'hex32' },
  'daily.open': { spaceId: 'hex64', date: 'date?' },
  'search.build': { spaceId: 'hex64' },
  'search.query': { spaceId: 'hex64', query: 'string' },
  'link.create': { spaceId: 'hex64', role: 'string?' },
  'link.respond': { linkId: 'hex32', requestId: 'hex32', allow: 'boolean' },
  'link.cancel': { linkId: 'hex32' },
  'join.withCode': { code: 'string' },
  'join.cancel': {},
  'members.list': { spaceId: 'hex64' },
  'member.add': { spaceId: 'hex64', person: 'hex64', role: 'string', displayName: 'string?' },
  'member.update': { spaceId: 'hex64', person: 'hex64', role: 'string?', displayName: 'string?' },
  'member.remove': { spaceId: 'hex64', person: 'hex64' },
  createInvite: { spaceId: 'hex64', role: 'string?' },
  'invites.list': { spaceId: 'hex64' },
  'invites.revoke': { spaceId: 'hex64', inviteId: 'hex32' },
  'attachment.put': {
    spaceId: 'hex64',
    name: 'string',
    mime: 'string',
    data: 'base64',
    stored: 'string?',
    thumb: 'base64?',
    width: 'number?',
    height: 'number?',
    duration: 'number?'
  },
  'attachment.get': { spaceId: 'hex64', hash: 'hex64' },
  'attachments.list': { spaceId: 'hex64' },
  'attachments.metadata': { spaceId: 'hex64' },
  'attachment.delete': { spaceId: 'hex64', hash: 'hex64' },
  'storage.stats': { spaceId: 'hex64' },
  'export.space': { spaceId: 'hex64' },
  'export.note': { spaceId: 'hex64', noteId: 'hex32' },
  'import.folder': { spaceId: 'hex64', files: 'array' },
  'recovery.kit': {},
  // accounts
  'account.status': {},
  'account.createPhrase': { confirm: 'boolean' },
  'account.showPhrase': { confirm: 'boolean' },
  'account.verifyPhrase': { words: 'words24' },
  'account.devices': {},
  'devices.versions': {},
  'updates.verifyFile': { path: 'string', manifest: 'string', sig: 'string', platform: 'string' },
  'account.stopSyncing': { deviceId: 'hex64', erase: 'boolean?' },
  'account.logout': { force: 'boolean?', confirm: 'string?' },
  'account.restore': { words: 'words24?', file: 'recoveryFile?', password: 'string?', deviceName: 'string?' },
  'account.recoveryFile.create': { password: 'string' },
  'account.dropAccountKey': {},
  'account.restore.cancel': {},
  'account.profile.set': { displayName: 'string?', deviceName: 'string?' },
  'account.device.rename': { deviceId: 'hex64', name: 'string' },
  'account.device.mcp.get': { deviceId: 'hex64' },
  'account.device.mcp.set': { deviceId: 'hex64', value: 'object' },
  'account.link.create': {},
  'account.link.join': { code: 'string', deviceName: 'string?' },
  // Git backup. Tokens/keys are accepted as plain strings and are never echoed back.
  'backup.setup': {
    repoUrl: 'string?',
    createRepo: 'object?',
    authKind: 'string?',
    token: 'string?',
    mode: 'string?',
    hideNames: 'boolean?',
    spaceIds: 'hex64array?',
    attachmentLimitMB: 'number?',
    dailyAt: 'string?',
    branch: 'string?',
    runNow: 'boolean?'
  },
  'backup.test': { repoUrl: 'string', authKind: 'string?', token: 'string?', branch: 'string?' },
  'backup.status': {},
  'backup.now': { token: 'string?' },
  'backup.pause': { paused: 'boolean?' },
  'backup.disable': { deleteLocal: 'boolean?' },
  'backup.takeOver': { token: 'string?', newBranch: 'boolean?' },
  'backup.report': {},
  'backup.restorePreview': {
    repoUrl: 'string',
    authKind: 'string?',
    token: 'string?',
    backupKey: 'string?',
    branch: 'string?',
    allowReadable: 'boolean?'
  },
  'backup.restore': {
    restoreId: 'hex32',
    strategy: 'string?',
    spaceIds: 'array?',
    mapping: 'object?',
    includeSettings: 'boolean?',
    includeThemes: 'boolean?'
  }
}

function checkType(type, value) {
  switch (type) {
    case 'string':
      return typeof value === 'string' && value.length <= 200000
    case 'string?':
      return value === undefined || (typeof value === 'string' && value.length <= 200000)
    // Allow the base64 envelope. Event validation still enforces the exact
    // decoded byte limit, including the final padded quartet.
    case 'noteUpdate':
      return typeof value === 'string' && value.length <= 4 * Math.ceil(MAX_NOTE_UPDATE / 3)
    // a whole note body: notes grow past 200k chars by small edits, so cap at the note size limit
    case 'noteText':
      return typeof value === 'string' && value.length <= MAX_NOTE_TOTAL_INFLATED
    case 'noteText?':
      return value === undefined || checkType('noteText', value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'boolean?':
      return value === undefined || typeof value === 'boolean'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'number?':
      return value === undefined || (typeof value === 'number' && Number.isFinite(value))
    case 'array':
      return Array.isArray(value)
    case 'array?':
      return value === undefined || Array.isArray(value)
    case 'base64':
      return typeof value === 'string' && /^[A-Za-z0-9+/=]*$/.test(value)
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value)
    case 'object?':
      return value === undefined || (value !== null && typeof value === 'object' && !Array.isArray(value))
    case 'words24':
      return Array.isArray(value) && value.length === 24 && value.every((w) => typeof w === 'string' && w.length <= 40)
    case 'words24?':
      return value === undefined || checkType('words24', value)
    case 'recoveryFile?':
      // a recovery file as JSON text or as the parsed object; content is checked by account.js
      return (
        value === undefined ||
        (typeof value === 'string' && value.length <= 16384) ||
        (value !== null && typeof value === 'object' && !Array.isArray(value))
      )
    case 'date?':
      return value === undefined || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value))
    case 'hex64array?':
      return value === undefined || (Array.isArray(value) && value.length <= 200 && value.every((v) => isHex(v, 64)))
    case 'hex64':
      return isHex(value, 64)
    case 'hex32':
      return isHex(value, 32)
    case 'hex32?':
      return value === undefined || value === null || isHex(value, 32)
    default:
      return false
  }
}

function validateParams(method, params) {
  if (params == null) params = {}
  if (typeof params !== 'object' || Array.isArray(params)) {
    throw new PeerNotesError('INVALID_INPUT', 'params is invalid')
  }
  const table = TABLES[method]
  if (!table) return params
  for (const [field, type] of Object.entries(table)) {
    const optional = type.endsWith('?')
    if (!(field in params)) {
      if (optional) continue
      throw new PeerNotesError('INVALID_INPUT', field + ' is invalid')
    }
    if (!checkType(type, params[field])) {
      throw new PeerNotesError('INVALID_INPUT', field + ' is invalid')
    }
  }
  return params
}

module.exports = { validateParams, TABLES }
