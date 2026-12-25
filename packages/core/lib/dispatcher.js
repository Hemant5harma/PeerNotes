const { validateParams } = require('./params')
const { PeerNotesError } = require('./errors')
const { assistant, privacy } = require('./ai-access')
const SearchIndex = require('./search-index')

// RPC dispatcher for the spaces core:
// handle(method, params) -> { ok, result } | { ok:false, error }.

function createDispatcher(getCore, { mobile = false } = {}) {
  // Per-space search indexes, built lazily. An entry is marked stale whenever the
  // space emits 'update' (local or remote write) and then refreshed for the changed
  // notes only; it is dropped if the space object was replaced/closed (left,
  // deleted, reopened). entry.ready is the running build/refresh: callers wait on
  // it, so nobody searches a half-built index and every waiter sees a failure.
  const indexes = new Map() // spaceId -> { idx, space, stale, ready }

  function track(spaceId, entry, promise) {
    entry.ready = promise.catch((err) => {
      entry.dispose()
      if (indexes.get(spaceId) === entry) indexes.delete(spaceId)
      throw err
    })
    return entry.ready
  }

  function buildIndex(spaceId) {
    const core = getCore()
    const space = core ? core.spaces.get(spaceId) : null
    if (!space) throw new PeerNotesError('NOT_FOUND', 'Space not found')
    const entry = { idx: new SearchIndex({ details: mobile }), space, stale: false, ready: null, dispose: () => {} }
    const onUpdate = () => {
      entry.stale = true
    }
    entry.dispose = () => space.removeListener('update', onUpdate)
    space.on('update', onUpdate)
    const prev = indexes.get(spaceId)
    if (prev) prev.dispose()
    indexes.set(spaceId, entry)
    track(spaceId, entry, entry.idx.build(space.view))
    return entry
  }

  async function ensureIndex(spaceId) {
    const core = getCore()
    const live = core ? core.spaces.get(spaceId) : null
    let entry = indexes.get(spaceId)
    if (entry && (entry.space !== live || entry.space.closing)) {
      entry.dispose()
      indexes.delete(spaceId)
      entry = null
    }
    if (!entry) entry = buildIndex(spaceId)
    await entry.ready
    // One refresh per call: in a busy shared space updates can keep arriving, so
    // never wait for a quiet moment; later writes are picked up by the next search.
    if (entry.stale) {
      entry.stale = false
      // chained, so two refreshes never edit the index at the same time
      track(
        spaceId,
        entry,
        entry.ready.then(() => entry.idx.refresh(entry.space.view))
      )
    }
    await entry.ready
    return entry.idx
  }

  const map = {
    'privacy.set': (core, p) => privacy(core, 'set', p),
    'privacy.list': (core, p) => privacy(core, 'list', p),
    'privacy.preview': (core, p) => privacy(core, 'preview', p),
    'privacy.writing': (core, p) => privacy(core, 'writing', p),
    'privacy.handwriting': (core, p) => privacy(core, 'handwriting', p),
    'app.suspend': (core) => core.suspend().then(() => ({})),
    'app.resume': (core) => core.resume().then(() => ({})),
    'app.networkChanged': (core, p) => core.appNetworkChanged(p),
    'app.wake': (core) => core.appWake(),
    'sync.searchNow': (core) => core.syncSearchNow(),
    'sync.status': (core) => core.syncStatus(),
    'themes.list': (core) => core.personalThemes('list'),
    'themes.save': (core, p) => core.personalThemes('save', p),
    'themes.remove': (core, p) => core.personalThemes('remove', p),
    'spaces.list': (core) => core.listSpaces(),
    'spaces.create': (core, p) => core.createPersonalSpace(p.name, { folder: true }).then((s) => ({ spaceId: s.id })),
    'spaces.createShared': (core, p) => core.createSharedSpace(p.name).then((s) => ({ spaceId: s.id })),
    'spaces.leave': (core, p) => core.spaceLeave(p),
    'spaces.delete': (core, p) => core.spaceDelete(p),
    'folders.list': (core, p) => core.foldersList({ spaceId: p.spaceId }),
    'folders.create': (core, p) => core.folderCreate(p),
    'folders.update': (core, p) => core.folderUpdate(p),
    'folders.delete': (core, p) => core.folderDelete(p),
    'folders.restore': (core, p) => core.folderRestore(p),
    'notes.list': (core, p) => core.notesList({ spaceId: p.spaceId, folderId: p.folderId || null }),
    'notes.titles': (core, p) => core.noteTitles(p),
    'notes.get': async (core, p) => {
      if (!mobile || p.query === undefined) return core.noteGet(p, mobile)
      validateParams('search.query', p)
      const note = await core.noteGet(p, true)
      return { ...note, matchLine: SearchIndex.findMatchingLine(note.body, p.query) }
    },
    'notes.open': (core, p) => core.notesOpen(p),
    'notes.inkCreate': (core, p) => core.inkCreate(p),
    'notes.inkRead': (core, p) => core.inkRead(p),
    'notes.inkPreview': (core, p) => core.inkPreview(p),
    'notes.inkAppend': (core, { spaceId, noteId, line }) => core.noteUpdate({ spaceId, noteId }, line),
    'notes.close': (core, p) => core.notesClose(p),
    'notes.diff': (core, p) => core.notesDiff(p),
    'notes.create': (core, p) => core.noteCreate(p),
    'presence.publish': (core, p) => core.presencePublish(p),
    'notes.update': (core, p) => core.noteUpdate(p),
    'notes.createText': (core, p) => core.noteCreateText(p, mobile),
    'notes.updateText': (core, p) => core.noteUpdateText(p),
    'notes.rename': (core, p) => core.noteRename(p),
    'notes.move': (core, p) => core.noteMove(p, mobile),
    'notes.pin': (core, p) => core.notePin(p),
    'notes.delete': (core, p) => core.noteDelete(p),
    'notes.deleteEmpty': (core, p) => core.noteDelete(p, true),
    'notes.restore': (core, p) => core.noteRestore(p),
    'notes.history': (core, p) => core.noteHistory(p),
    'notes.historySummary': (core, p) => core.noteHistorySummary(p),
    'notes.version': (core, p) => core.noteVersionGet(p),
    'notes.saveVersion': (core, p) => core.noteSaveVersion(p),
    'notes.restoreVersion': (core, p) => core.noteRestoreVersion(p),
    'notes.backlinks': (core, p) => core.notesBacklinks(p),
    'notes.copyVersionAsNote': (core, p) => core.noteCopyVersionAsNote(p),
    'daily.open': (core, p) => core.dailyOpen(p),
    'search.build': async (core, p) => {
      if (mobile && p.warm === true) return { count: (await ensureIndex(p.spaceId)).count }
      const entry = await buildIndex(p.spaceId)
      return { count: entry.idx.count }
    },
    'search.query': async (core, p) => {
      const idx = await ensureIndex(p.spaceId)
      if (mobile && p.details === true) return idx.searchDetails(p.query)
      return { noteIds: idx.search(p.query) }
    },
    'link.create': (core, p) => core.linkCreate(p),
    'link.respond': (core, p) => core.linkRespond(p),
    'link.cancel': (core, p) => core.linkCancel(p),
    'join.withCode': (core, p) => core.joinWithCode({ code: p.code }),
    'join.cancel': (core) => core.joinCancel(),
    'members.list': (core, p) => core.membersList({ spaceId: p.spaceId }),
    'member.add': (core, p) => core.memberAdd(p),
    'member.update': (core, p) => core.memberUpdate(p),
    'member.remove': (core, p) => core.memberRemove(p),
    createInvite: (core, p) => core.createInvite({ spaceId: p.spaceId, role: p.role }),
    'invites.list': (core, p) => core.invitesList({ spaceId: p.spaceId }),
    'invites.revoke': (core, p) => core.invitesRevoke({ spaceId: p.spaceId, inviteId: p.inviteId }),
    'attachment.put': (core, p) => core.attachmentPut(p),
    'attachment.get': (core, p) => core.attachmentGet({ spaceId: p.spaceId, hash: p.hash }),
    'attachments.list': (core, p) => core.attachmentsList({ spaceId: p.spaceId }),
    'attachments.metadata': (core, p) => core.attachmentMetadata(p),
    'attachment.delete': (core, p) => core.attachmentDelete({ spaceId: p.spaceId, hash: p.hash }),
    'storage.stats': (core, p) => core.storageStats({ spaceId: p.spaceId }),
    'export.space': (core, p) => core.exportSpace({ spaceId: p.spaceId }),
    'export.note': (core, p) => core.exportNote({ spaceId: p.spaceId, noteId: p.noteId }),
    'import.folder': (core, p) => core.importFolder({ spaceId: p.spaceId, files: p.files }),
    'recovery.kit': (core) => core.recoveryKit(),
    'account.status': (core) => core.account.status(),
    'account.createPhrase': (core, p) => core.account.createPhrase({ confirm: p.confirm }),
    'account.showPhrase': (core, p) => core.account.showPhrase({ confirm: p.confirm }),
    'account.verifyPhrase': (core, p) => core.account.verifyPhrase({ words: p.words }),
    'account.devices': (core) => core.account.devices(),
    'devices.versions': (core) => core.devicesVersions(),
    'updates.verifyFile': (core, p) => core.updatesVerifyFile(p),
    'account.stopSyncing': (core, p) => core.account.stopSyncing({ deviceId: p.deviceId, erase: p.erase === true }),
    'account.logout': (core, p) => core.account.logout({ force: p.force === true, confirm: p.confirm }),
    'account.restore': (core, p) =>
      core.account.restore({ words: p.words, file: p.file, password: p.password, deviceName: p.deviceName }),
    'account.recoveryFile.create': (core, p) => core.account.recoveryFileCreate({ password: p.password }),
    'account.dropAccountKey': (core) => core.account.dropAccountKey(),
    'account.restore.cancel': (core) => core.account.restoreCancel(),
    'account.profile.set': (core, p) => core.account.profileSet(p),
    'account.device.rename': (core, p) => core.account.deviceRename(p),
    'account.device.mcp.get': (core, p) => core.deviceMcpGet({ deviceId: p.deviceId }),
    'account.device.mcp.set': (core, p) => core.deviceMcpSet({ deviceId: p.deviceId, value: p.value }),
    'account.link.create': (core) => core.accountLinkCreate(),
    'account.link.join': (core, p) => core.accountLinkJoin(p),
    'backup.setup': (core, p) => core.backup.setup(p),
    'backup.test': (core, p) => core.backup.test(p),
    'backup.status': (core) => core.backup.status(),
    'backup.now': (core, p) => core.backup.now(p),
    'backup.pause': (core, p) => core.backup.pause(p),
    'backup.disable': (core, p) => core.backup.disable(p),
    'backup.takeOver': (core, p) => core.backup.takeOver(p),
    'backup.report': (core) => core.backup.report(),
    'backup.restorePreview': (core, p) => core.backup.restorePreview(p),
    'backup.restore': (core, p) => core.backup.restore(p)
  }

  async function handle(method, params) {
    const fn = Object.prototype.hasOwnProperty.call(map, method) ? map[method] : null
    if (typeof fn !== 'function') {
      return { ok: false, error: { code: 'UNKNOWN_METHOD', message: 'Unknown method' } }
    }
    if (params === null || params === undefined) params = {}
    try {
      validateParams(['notes.open', 'notes.close', 'notes.diff'].includes(method) ? 'notes.get' : method, params)
    } catch (err) {
      return { ok: false, error: { code: err.code || 'INVALID_INPUT', message: err.message } }
    }
    const core = getCore()
    if (!core || !core.opened) {
      return { ok: false, error: { code: 'NOT_READY', message: 'Core not ready' } }
    }
    try {
      const result = await fn(core, params)
      return { ok: true, result }
    } catch (err) {
      if (err instanceof PeerNotesError) {
        return {
          ok: false,
          error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) }
        }
      }
      return { ok: false, error: { code: 'INTERNAL', message: 'Internal error' } }
    }
  }

  return {
    handle,
    // Desktop main can supply its parser in-process. Ordinary RPC callers
    // can only ask if the current note is eligible for AI writing.
    async writingPage(args, InkBook) {
      const core = getCore()
      if (!core?.opened) throw new PeerNotesError('NOT_READY', 'PeerNotes is unavailable')
      validateParams('privacy.handwriting', { spaceId: args.spaceId, noteId: args.noteId })
      return privacy(core, 'handwriting', args, InkBook)
    },
    async assistant(tool, args, context) {
      const core = getCore()
      if (!core?.opened) throw new PeerNotesError('NOT_READY', 'PeerNotes is unavailable')
      return assistant(core, tool, args, context)
    }
  }
}

module.exports = createDispatcher
