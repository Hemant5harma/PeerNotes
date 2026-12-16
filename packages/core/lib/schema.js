const b4a = require('b4a')
const {
  SCHEMA_VERSION,
  MAX_NAME,
  MAX_LABEL,
  MAX_SETTINGS_VALUE,
  MAX_SNIPPET_CSS,
  MAX_NOTE_UPDATE,
  MAX_VERSION_TEXT,
  MAX_EXCERPT,
  MAX_THUMB
} = require('./constants')

// Event schema (events are written as v2). Common fields:
//   v:2, type, id (32 hex), sp (space id, 64 hex), ts, writer (64 hex).
// Bodies are Yjs updates carried base64; metadata fields are LWW registers.

const COMMON_KEYS = ['v', 'type', 'id', 'sp', 'ts', 'writer']

const TYPE_KEYS = {
  'space.init': ['name', 'kind', 'person', 'deviceLabel'],
  'space.rename': ['name'],
  'member.add': ['person', 'role', 'displayName'],
  'member.update': ['person', 'displayName'],
  'member.remove': ['person'],
  'device.add': ['person', 'target', 'label'],
  'device.remove': ['target'],
  'device.label': ['target', 'label'],
  'device.request': ['spaceId'],
  'keys.put': ['spaceId', 'encryptionKey', 'name', 'role'],
  'keys.remove': ['spaceId'],
  'settings.put': ['key', 'value'],
  'theme.put': ['themeId', 'theme'],
  'theme.remove': ['themeId'],
  'snippet.put': ['snippetId', 'name', 'css', 'enabled'],
  'snippet.remove': ['snippetId'],
  'smart.put': ['smartId', 'name', 'query', 'icon', 'order'],
  'smart.remove': ['smartId'],
  'folder.create': ['folderId', 'parentId', 'name', 'order'],
  'folder.update': ['folderId'],
  'folder.delete': ['folderId'],
  'folder.restore': ['folderId'],
  'note.create': ['noteId', 'folderId', 'name', 'order'],
  'note.update': ['noteId', 'update'],
  'note.meta': ['noteId'],
  'note.delete': ['noteId'],
  'note.restore': ['noteId'],
  'note.version': ['noteId', 'label', 'text', 'author'],
  'note.excerpt': ['noteId', 'excerpt'],
  'attachment.add': ['hash', 'name', 'mime', 'size', 'stored', 'blob', 'blobsKey', 'thumb'],
  'attachment.delete': ['hash'],
  'attachment.restore': ['hash']
}

// Optional (allowed but not required) fields per type. An event may include any
// subset of these in addition to its required keys.
const OPTIONAL_KEYS = {
  'member.update': ['role'],
  'folder.update': ['name', 'parentId', 'order', 'color', 'icon', 'sort', 'view'],
  'note.meta': ['name', 'folderId', 'order', 'pinned', 'favorite', 'color', 'icon'],
  'note.update': ['z'],
  'attachment.add': ['width', 'height', 'duration'],
  // Accounts: device metadata. platform = short slug, net = the device's
  // swarm public key (lets other devices of the account cut it off on removal).
  'space.init': ['platform', 'net'],
  'device.add': ['platform', 'net'],
  'device.label': ['platform', 'net'],
  'device.request': ['target']
}

const isHex = (s, len) => typeof s === 'string' && s.length === len && /^[0-9a-f]+$/.test(s)

// eslint-disable-next-line no-control-regex -- Validate inputs against control characters.
const CTRL = /[\u0000-\u001f\u007f]/
// eslint-disable-next-line no-control-regex -- Strip control characters from labels.
const CTRL_G = /[\u0000-\u001f\u007f]/g
// Two forms: a global one for replace(), and a non-global one for test()
// (a global regex's lastIndex state makes .test() non-deterministic in a loop).
const FORBIDDEN_G = /[/\\:*?"<>|]/g
const FORBIDDEN = /[/\\:*?"<>|]/

// Base64 string, optionally bounded by decoded byte length (Bare-safe, no Buffer).
function isBase64(s, maxBytes) {
  if (typeof s !== 'string') return false
  if (s.length === 0 || s.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return false
  if (maxBytes !== undefined) {
    try {
      if (b4a.byteLength(b4a.from(s, 'base64')) > maxBytes) return false
    } catch {
      return false
    }
  }
  return true
}

// Attachment records point at encrypted blob storage: the locator is base64
// JSON with e: 1.
function isEncryptedLocator(blob) {
  try {
    const loc = JSON.parse(b4a.toString(b4a.from(blob, 'base64')))
    return loc !== null && typeof loc === 'object' && loc.e === 1
  } catch {
    return false
  }
}

function cleanName(s) {
  let t = typeof s === 'string' ? s : ''
  t = t.replace(CTRL_G, '').replace(FORBIDDEN_G, '').trim()
  if (t.length > MAX_NAME) t = t.slice(0, MAX_NAME)
  return t
}

function cleanLabel(s) {
  let t = typeof s === 'string' ? s : ''
  t = t
    .replace(CTRL_G, '')
    .replace(/[\r\n]/g, ' ')
    .trim()
  if (t.length > MAX_LABEL) t = t.slice(0, MAX_LABEL)
  return t
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function badName(s) {
  return typeof s !== 'string' || s.length < 1 || s.length > MAX_NAME || CTRL.test(s) || FORBIDDEN.test(s)
}

function badLabel(s) {
  return typeof s !== 'string' || s.length > MAX_LABEL || CTRL.test(s) || /[\r\n]/.test(s)
}

function badId(s, len) {
  return !isHex(s, len)
}

// exact required + allowed optional keys (no other keys permitted)
function checkKeys(obj, required, optional) {
  const keys = Object.keys(obj)
  const allowed = required.concat(optional)
  for (const k of keys) {
    if (allowed.indexOf(k) === -1) return false
  }
  for (const k of required) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) return false
  }
  return true
}

function badBool(v) {
  return typeof v !== 'boolean'
}

function badInt(v, min) {
  return !Number.isSafeInteger(v) || v < (min || 0)
}

// value may be null/undefined; when present it must satisfy `check`.
function okOrNull(v, check) {
  return v === null || v === undefined || check(v)
}

const PLATFORM_RE = /^[a-z0-9-]{1,20}$/

function badDeviceMeta(ev) {
  if (ev.platform !== undefined && (typeof ev.platform !== 'string' || !PLATFORM_RE.test(ev.platform)))
    return 'bad-platform'
  if (ev.net !== undefined && !isHex(ev.net, 64)) return 'bad-net'
  return null
}

function validateTypeFields(ev) {
  switch (ev.type) {
    case 'space.init': {
      if (badName(ev.name)) return 'bad-name'
      if (ev.kind !== 'personal' && ev.kind !== 'shared') return 'bad-kind'
      if (badId(ev.person, 64)) return 'bad-person'
      if (badLabel(ev.deviceLabel)) return 'bad-label'
      return badDeviceMeta(ev)
    }
    case 'space.rename': {
      if (badName(ev.name)) return 'bad-name'
      return null
    }
    case 'member.add':
    case 'member.update': {
      if (badId(ev.person, 64)) return 'bad-person'
      if (
        !(ev.type === 'member.update' && ev.role === undefined) &&
        ev.role !== 'admin' &&
        ev.role !== 'editor' &&
        ev.role !== 'viewer'
      )
        return 'bad-role'
      if (badLabel(ev.displayName)) return 'bad-label'
      return null
    }
    case 'member.remove': {
      if (badId(ev.person, 64)) return 'bad-person'
      return null
    }
    case 'device.add': {
      if (badId(ev.person, 64)) return 'bad-person'
      if (badId(ev.target, 64)) return 'bad-target'
      if (badLabel(ev.label)) return 'bad-label'
      return badDeviceMeta(ev)
    }
    case 'device.remove': {
      if (badId(ev.target, 64)) return 'bad-target'
      return null
    }
    case 'device.label': {
      if (badId(ev.target, 64)) return 'bad-target'
      if (badLabel(ev.label)) return 'bad-label'
      return badDeviceMeta(ev)
    }
    case 'device.request': {
      if (badId(ev.spaceId, 64)) return 'bad-space-id'
      if (ev.target !== undefined && badId(ev.target, 64)) return 'bad-target'
      return null
    }
    case 'keys.put': {
      if (badId(ev.spaceId, 64)) return 'bad-space-id'
      if (badId(ev.encryptionKey, 64)) return 'bad-key'
      if (badName(ev.name)) return 'bad-name'
      if (ev.role !== 'admin' && ev.role !== 'editor' && ev.role !== 'viewer') return 'bad-role'
      return null
    }
    case 'keys.remove': {
      if (badId(ev.spaceId, 64)) return 'bad-space-id'
      return null
    }
    case 'settings.put': {
      if (typeof ev.key !== 'string' || ev.key.length < 1 || ev.key.length > 200) return 'bad-key'
      if (ev.value === undefined) return 'bad-value'
      let size
      try {
        size = b4a.byteLength(JSON.stringify(ev.value))
      } catch {
        return 'bad-value'
      }
      if (size > MAX_SETTINGS_VALUE) return 'bad-value'
      return null
    }
    case 'theme.put': {
      if (badId(ev.themeId, 32)) return 'bad-theme-id'
      if (!isPlainObject(ev.theme)) return 'bad-theme'
      if (typeof ev.theme.name !== 'string' || ev.theme.name.length > MAX_NAME) return 'bad-theme'
      if (ev.theme.mode !== 'light' && ev.theme.mode !== 'dark' && ev.theme.mode !== 'both') return 'bad-theme'
      return null
    }
    case 'theme.remove': {
      if (badId(ev.themeId, 32)) return 'bad-theme-id'
      return null
    }
    case 'snippet.put': {
      if (badId(ev.snippetId, 32)) return 'bad-snippet-id'
      if (badName(ev.name)) return 'bad-name'
      if (typeof ev.css !== 'string' || ev.css.length > MAX_SNIPPET_CSS) return 'bad-css'
      if (badBool(ev.enabled)) return 'bad-enabled'
      return null
    }
    case 'snippet.remove': {
      if (badId(ev.snippetId, 32)) return 'bad-snippet-id'
      return null
    }
    case 'smart.put': {
      if (badId(ev.smartId, 32)) return 'bad-smart-id'
      if (badName(ev.name)) return 'bad-name'
      if (typeof ev.query !== 'string' || ev.query.length > 200000) return 'bad-query'
      if (!okOrNull(ev.icon, (v) => typeof v === 'string' && v.length <= 200)) return 'bad-icon'
      if (typeof ev.order !== 'string' || ev.order.length < 1 || ev.order.length > 200) return 'bad-order'
      return null
    }
    case 'smart.remove': {
      if (badId(ev.smartId, 32)) return 'bad-smart-id'
      return null
    }
    case 'folder.create': {
      if (badId(ev.folderId, 32)) return 'bad-folder-id'
      if (ev.parentId !== null && !isHex(ev.parentId, 32)) return 'bad-parent'
      if (badName(ev.name)) return 'bad-name'
      if (typeof ev.order !== 'string' || ev.order.length < 1 || ev.order.length > 200) return 'bad-order'
      return null
    }
    case 'folder.update': {
      if (badId(ev.folderId, 32)) return 'bad-folder-id'
      if (ev.name !== undefined && badName(ev.name)) return 'bad-name'
      if (ev.parentId !== undefined && ev.parentId !== null && !isHex(ev.parentId, 32)) return 'bad-parent'
      if (ev.order !== undefined && (typeof ev.order !== 'string' || ev.order.length < 1 || ev.order.length > 200))
        return 'bad-order'
      if (ev.color !== undefined && ev.color !== null && (typeof ev.color !== 'string' || ev.color.length > 32))
        return 'bad-color'
      if (ev.icon !== undefined && ev.icon !== null && (typeof ev.icon !== 'string' || ev.icon.length > 200))
        return 'bad-icon'
      if (ev.sort !== undefined && ev.sort !== null && typeof ev.sort !== 'string') return 'bad-sort'
      if (ev.view !== undefined && ev.view !== null && typeof ev.view !== 'string') return 'bad-view'
      return null
    }
    case 'folder.delete':
    case 'folder.restore': {
      if (badId(ev.folderId, 32)) return 'bad-folder-id'
      return null
    }
    case 'note.create': {
      if (badId(ev.noteId, 32)) return 'bad-note-id'
      if (badId(ev.folderId, 32)) return 'bad-folder-id'
      if (badName(ev.name)) return 'bad-name'
      if (typeof ev.order !== 'string' || ev.order.length < 1 || ev.order.length > 200) return 'bad-order'
      return null
    }
    case 'note.update': {
      if (badId(ev.noteId, 32)) return 'bad-note-id'
      if (!isBase64(ev.update, MAX_NOTE_UPDATE)) return 'bad-update'
      if (ev.z !== undefined && ev.z !== 0 && ev.z !== 1) return 'bad-z'
      return null
    }
    case 'note.meta': {
      if (badId(ev.noteId, 32)) return 'bad-note-id'
      if (ev.name !== undefined && badName(ev.name)) return 'bad-name'
      if (ev.folderId !== undefined && ev.folderId !== null && !isHex(ev.folderId, 32)) return 'bad-folder-id'
      if (ev.order !== undefined && (typeof ev.order !== 'string' || ev.order.length < 1 || ev.order.length > 200))
        return 'bad-order'
      if (ev.pinned !== undefined && badBool(ev.pinned)) return 'bad-pinned'
      if (ev.favorite !== undefined && badBool(ev.favorite)) return 'bad-favorite'
      if (ev.color !== undefined && ev.color !== null && (typeof ev.color !== 'string' || ev.color.length > 32))
        return 'bad-color'
      if (ev.icon !== undefined && ev.icon !== null && (typeof ev.icon !== 'string' || ev.icon.length > 200))
        return 'bad-icon'
      return null
    }
    case 'note.delete':
    case 'note.restore': {
      if (badId(ev.noteId, 32)) return 'bad-note-id'
      return null
    }
    case 'note.excerpt': {
      if (badId(ev.noteId, 32)) return 'bad-note-id'
      if (typeof ev.excerpt !== 'string' || ev.excerpt.length > MAX_EXCERPT) return 'bad-excerpt'
      return null
    }
    case 'note.version': {
      if (badId(ev.noteId, 32)) return 'bad-note-id'
      if (ev.label !== null && (typeof ev.label !== 'string' || ev.label.length > MAX_NAME)) return 'bad-label'
      if (!isBase64(ev.text, MAX_VERSION_TEXT)) return 'bad-text'
      if (ev.author !== 'user' && ev.author !== 'ai' && ev.author !== 'import' && ev.author !== 'restore')
        return 'bad-author'
      return null
    }
    case 'attachment.add': {
      if (badId(ev.hash, 64)) return 'bad-hash'
      if (badName(ev.name)) return 'bad-name'
      if (typeof ev.mime !== 'string' || ev.mime.length < 1 || ev.mime.length > 200) return 'bad-mime'
      if (badInt(ev.size)) return 'bad-size'
      if (ev.stored !== 'raw' && ev.stored !== 'deflate' && ev.stored !== 'optimized') return 'bad-stored'
      if (!isBase64(ev.blob) || !isEncryptedLocator(ev.blob)) return 'bad-blob'
      if (badId(ev.blobsKey, 64)) return 'bad-blobs-key'
      if (ev.thumb !== null && !isBase64(ev.thumb, MAX_THUMB)) return 'bad-thumb'
      if (ev.width !== undefined && badInt(ev.width)) return 'bad-width'
      if (ev.height !== undefined && badInt(ev.height)) return 'bad-height'
      if (ev.duration !== undefined && badInt(ev.duration)) return 'bad-duration'
      return null
    }
    case 'attachment.delete':
    case 'attachment.restore': {
      if (badId(ev.hash, 64)) return 'bad-hash'
      return null
    }
  }
  return 'unknown-type'
}

function validateEvent(value, writerHex) {
  if (!isPlainObject(value)) return { ok: false, reason: 'not-object' }

  let size
  try {
    size = b4a.byteLength(JSON.stringify(value))
  } catch {
    return { ok: false, reason: 'too-large' }
  }
  if (size > 4 * 1024 * 1024) return { ok: false, reason: 'too-large' }

  if (!Number.isInteger(value.v) || value.v < 1) return { ok: false, reason: 'bad-version' }
  if (value.v > SCHEMA_VERSION) return { ok: false, unsupported: true }

  if (typeof value.type !== 'string' || !TYPE_KEYS[value.type]) return { ok: false, reason: 'unknown-type' }

  const required = COMMON_KEYS.concat(TYPE_KEYS[value.type])
  const optional = OPTIONAL_KEYS[value.type] || []
  if (!checkKeys(value, required, optional)) return { ok: false, reason: 'bad-keys' }

  if (!isHex(value.id, 32)) return { ok: false, reason: 'bad-id' }
  if (!isHex(value.sp, 64)) return { ok: false, reason: 'bad-sp' }
  if (!Number.isSafeInteger(value.ts) || value.ts < 1 || value.ts > 8640000000000000)
    return { ok: false, reason: 'bad-ts' }
  if (!isHex(value.writer, 64)) return { ok: false, reason: 'bad-writer' }
  if (value.writer !== writerHex) return { ok: false, reason: 'writer-mismatch' }

  const fieldReason = validateTypeFields(value)
  if (fieldReason) return { ok: false, reason: fieldReason }

  return { ok: true }
}

module.exports = { validateEvent, cleanName, cleanLabel, isHex, isBase64, COMMON_KEYS, TYPE_KEYS, OPTIONAL_KEYS }
