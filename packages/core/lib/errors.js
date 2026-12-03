class PeerNotesError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const CODES = [
  'INVALID_INPUT',
  'NAME_TAKEN',
  'UNKNOWN_METHOD',
  'NOT_READY',
  'NOT_FOUND',
  'NOT_WRITABLE',
  'NOT_ADMIN',
  'OWNER_PROTECTED',
  'OWNER_ONLY',
  'ALREADY_MEMBER',
  'DEVICE_CAP',
  'WRONG_CODE_TYPE',
  'PERSONAL_SPACE',
  'REMOVED',
  'LAST_ADMIN',
  'INVALID_INVITE',
  'JOIN_TIMEOUT',
  'JOIN_CANCELLED',
  'ALREADY_JOINED',
  'BUSY',
  'INVALID_CODE',
  'CODE_NOT_FOUND',
  'JOIN_DENIED',
  'UPDATE_REQUIRED',
  'UPDATE_UNVERIFIED',
  'INVALID_PHRASE',
  'NOT_FRESH',
  'NOT_ACCOUNT_LINK',
  'KEYSTORE_UNAVAILABLE',
  'NOTE_TOO_LARGE',
  'INTERNAL'
]

module.exports = { PeerNotesError, CODES }
