const path = require('#path')
const fs = require('#fs')
const { newId } = require('./ids')
const fsx = require('./fsx')

const REGISTRY_VERSION = 1
const DEFAULT_PROFILE = { displayName: '', deviceLabel: '' }

function secretsPath(storageDir, localId) {
  return path.join(storageDir, 'secrets', localId + '.json')
}

function invitesPath(storageDir, localId) {
  return path.join(storageDir, 'invites', localId + '.json')
}

class Registry {
  constructor(storageDir, log) {
    this.storageDir = storageDir
    this.log = log
    this.registryFile = path.join(storageDir, 'registry.json')
    this.profileFile = path.join(storageDir, 'profile.json')
    this._reg = null
    this._profile = null
  }

  ensureDirs() {
    fsx.mkdirp(this.storageDir)
    fsx.mkdirp(path.join(this.storageDir, 'secrets'))
    fsx.mkdirp(path.join(this.storageDir, 'invites'))
  }

  loadRegistry() {
    let reg
    try {
      reg = fsx.readJson(this.registryFile, null)
    } catch (err) {
      if (err.message === 'corrupt') {
        this.log('warn', 'registry-corrupt')
        reg = null
      } else {
        throw err
      }
    }
    if (!reg || typeof reg !== 'object' || !Array.isArray(reg.notebooks)) {
      reg = { version: REGISTRY_VERSION, notebooks: [] }
    }
    this._reg = reg
    return reg
  }

  saveRegistry() {
    fsx.writeJsonAtomic(this.registryFile, this._reg)
  }

  loadProfile() {
    let profile
    try {
      profile = fsx.readJson(this.profileFile, null)
    } catch (err) {
      if (err.message === 'corrupt') {
        this.log('warn', 'profile-corrupt')
        profile = null
      } else {
        throw err
      }
    }
    if (!profile || typeof profile !== 'object') {
      profile = { ...DEFAULT_PROFILE }
    }
    this._profile = profile
    return profile
  }

  saveProfile() {
    fsx.writeJsonAtomic(this.profileFile, this._profile)
  }

  createLocalId() {
    return newId()
  }

  addNotebook(key, name) {
    const localId = this.createLocalId()
    const entry = { localId, key, name, addedAt: Date.now() }
    this._reg.notebooks.push(entry)
    this.saveRegistry()
    return entry
  }

  updateNotebookName(key, name) {
    const entry = this._reg.notebooks.find((n) => n.key === key)
    if (entry && entry.name !== name) {
      entry.name = name
      this.saveRegistry()
      return true
    }
    return false
  }

  entries() {
    return [...this._reg.notebooks]
  }

  addEntry(entry) {
    this._reg.notebooks.push(entry)
    this.saveRegistry()
  }

  removeNotebook(localId) {
    const before = this._reg.notebooks.length
    this._reg.notebooks = this._reg.notebooks.filter((n) => n.localId !== localId)
    if (this._reg.notebooks.length !== before) this.saveRegistry()
  }

  // A space this person left or deleted stays hidden and keeps replicating until
  // the removal has reached another peer; the marker survives restarts.
  setPendingRemoval(localId, pending) {
    const entry = this._reg.notebooks.find((n) => n.localId === localId)
    if (!entry) return
    entry.pendingRemoval = pending
    this.saveRegistry()
  }

  loadSecret(localId) {
    try {
      return fsx.readJson(secretsPath(this.storageDir, localId), null)
    } catch (err) {
      if (err.message === 'corrupt') {
        this.log('warn', 'secret-corrupt', { localId: localId.slice(0, 8) })
        return null
      }
      throw err
    }
  }

  saveSecret(localId, secret) {
    fsx.writeJsonAtomic(secretsPath(this.storageDir, localId), secret, { secret: true })
  }

  removeSecret(localId) {
    try {
      fs.unlinkSync(secretsPath(this.storageDir, localId))
    } catch (err) {
      if (err.code !== 'ENOENT') this.log('warn', 'secret-remove-error', { message: err.message })
    }
  }

  removeInvites(localId) {
    try {
      fs.unlinkSync(invitesPath(this.storageDir, localId))
    } catch (err) {
      if (err.code !== 'ENOENT') this.log('warn', 'invites-remove-error', { message: err.message })
    }
  }

  loadInvites(localId) {
    try {
      const list = fsx.readJson(invitesPath(this.storageDir, localId), null)
      if (Array.isArray(list)) return list
      return []
    } catch (err) {
      if (err.message === 'corrupt') {
        this.log('warn', 'invites-corrupt', { localId: localId.slice(0, 8) })
        return []
      }
      throw err
    }
  }

  saveInvites(localId, list) {
    fsx.writeJsonAtomic(invitesPath(this.storageDir, localId), list, { secret: true })
  }
}

module.exports = { Registry, secretsPath, invitesPath, DEFAULT_PROFILE }
