'use strict'

// Stand-in for lib/backup on platforms without Git backup (the Android Bare
// worklet). package.json "imports" maps #backup here under the "bare"
// condition, so the bundler never traces isomorphic-git or child_process.
const { PeerNotesError } = require('../errors')

class BackupManager {
  constructor() {
    throw new PeerNotesError('NOT_READY', 'Git backup is not available on this platform')
  }
}

module.exports = { BackupManager }
