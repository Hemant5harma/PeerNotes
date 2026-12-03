const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const Y = require('yjs')
const { deflateSync } = require('fflate/browser')
const { inflateCapped } = require('./inflate')
const K = require('./keys')
const { isUnderDeleted } = require('./reader')
const { validateEvent } = require('./schema')
const { wins, stampOf } = require('./stamp')
const { checkMemberOp, MEMBER_TYPES } = require('./member-rules')
const {
  MAX_INDEXERS,
  MAX_AUTO_VERSIONS,
  FUTURE_SKEW_MS,
  MAX_NOTE_UPDATE_INFLATED,
  MAX_NOTE_TOTAL_INFLATED
} = require('./constants')

// Event types that only the Personal space may store.
const PERSONAL_TYPES = new Set([
  'device.request',
  'keys.put',
  'keys.remove',
  'settings.put',
  'theme.put',
  'theme.remove',
  'snippet.put',
  'snippet.remove',
  'smart.put',
  'smart.remove'
])

// Content-edit types: rejected when the author's role is 'viewer'.
const CONTENT_TYPES = new Set([
  'folder.create',
  'folder.update',
  'folder.delete',
  'folder.restore',
  'note.create',
  'note.update',
  'note.meta',
  'note.delete',
  'note.restore',
  'note.version',
  'note.excerpt',
  'attachment.add',
  'attachment.delete',
  'attachment.restore'
])

function digestKeyOf(value) {
  if (value && typeof value.id === 'string' && /^[0-9a-f]{32}$/.test(value.id)) return value.id
  let json
  try {
    json = JSON.stringify(value)
  } catch {
    json = 'unserializable'
  }
  return b4a.toString(crypto.hash(b4a.from(String(json))), 'hex').slice(0, 32)
}

function xorHex(a, b) {
  const x = b4a.from(a, 'hex')
  const y = b4a.from(b, 'hex')
  const out = b4a.alloc(16)
  for (let i = 0; i < 16; i++) out[i] = x[i] ^ y[i]
  return b4a.toString(out, 'hex')
}

async function getValue(view, key) {
  const node = await view.get(key)
  return node === null ? null : node.value
}

function ts16(ts) {
  return ts.toString(16).padStart(16, '0')
}

// Authorize the writer: returns { device, person, role } or a reason string.
async function authorOf(view, writer) {
  const device = await getValue(view, K.device(writer))
  if (!device || device.status !== 'active') return { reason: 'not-a-member' }
  const person = await getValue(view, K.person(device.person))
  if (!person || person.status !== 'active') return { reason: 'not-a-member' }
  return { device, person, role: person.role }
}

// compact: false is an internal hook for testing first-touch legacy compaction.
function createApply({ onRemoteNoteUpdate, onMembershipChange, compact = true } = {}) {
  return async function apply(nodes, view, host) {
    const b = view.batch()
    let membershipChanged = false
    const membershipApplied = () => {
      if (membershipChanged && onMembershipChange) {
        try {
          onMembershipChange()
        } catch {}
      }
    }
    for (const node of nodes) {
      const value = node.value
      if (value === null) continue // autobase ack
      const writer = b4a.toString(node.from.key, 'hex')
      const check = validateEvent(value, writer)
      if (check.unsupported) {
        // Earlier events used to be persisted individually before interruption.
        await b.flush()
        membershipApplied()
        host.interrupt('UPDATE_REQUIRED')
        return
      }
      const dkey = digestKeyOf(value)
      if ((await getValue(b, K.ev(dkey))) !== null) continue // duplicate id
      await b.put(K.ev(dkey), 1)
      const digest = (await getValue(b, K.DIGEST)) || { count: 0, hash: '0'.repeat(32) }
      await b.put(K.DIGEST, { count: digest.count + 1, hash: xorHex(digest.hash, dkey) })

      let event = value
      let ordering = null
      if (check.ok) {
        const meta = await getValue(b, K.META)
        if (meta) {
          const device = await getValue(b, K.device(writer))
          if (device) {
            const person = await getValue(b, K.person(device.person))
            const { top } = (await getValue(b, K.ORDER)) || { top: [] }
            const ref = top[0]?.person === device.person ? top[1]?.t : top[0]?.t
            const prev = person?.lastOrderTs || 0
            const orderTs = ref === undefined ? value.ts : Math.min(value.ts, Math.max(ref + FUTURE_SKEW_MS, prev + 1))
            event = { ...value, orderTs }
            ordering = { person: device.person, prev, top, orderTs }
          }
        }
      }
      const previousPerson =
        check.ok && value.type === 'member.update' ? await getValue(b, K.person(value.person)) : null
      const reason = check.ok ? await applyEvent(b, host, event, compact) : check.reason
      if (!reason) {
        if (value.type === 'member.remove' || value.type === 'device.remove') membershipChanged = true
        if (value.type === 'member.update' && previousPerson) {
          const person = await getValue(b, K.person(value.person))
          if (
            person.status === 'removed' ||
            (person.role === 'viewer' && ['editor', 'admin'].includes(previousPerson.role))
          )
            membershipChanged = true
        }
      }
      if (!reason && onRemoteNoteUpdate && value.type === 'note.update') {
        try {
          onRemoteNoteUpdate(value, writer)
        } catch {}
      }
      if (reason) {
        await b.put(K.invalid(dkey), {
          writer,
          type: typeof value?.type === 'string' ? value.type.slice(0, 40) : null,
          reason,
          ts: Number.isSafeInteger(value?.ts) ? value.ts : 0
        })
        const meta = await getValue(b, K.META)
        if (meta) await b.put(K.META, { ...meta, invalidCount: meta.invalidCount + 1 })
        continue
      }
      if (ordering) {
        const { person, prev, top, orderTs } = ordering
        // applyEvent may have updated this person's role, name or status.
        const record = await getValue(b, K.person(person))
        const t = Math.max(prev, orderTs)
        if (record) await b.put(K.person(person), { ...record, lastOrderTs: t })
        const next = top.filter((entry) => entry.person !== person)
        next.push({ person, t })
        next.sort((a, b) => b.t - a.t || (a.person < b.person ? -1 : a.person > b.person ? 1 : 0))
        await b.put(K.ORDER, { top: next.slice(0, 2) })
      }
      const dev = await getValue(b, K.device(writer))
      if (dev && value.ts > (dev.lastTs || 0)) await b.put(K.device(writer), { ...dev, lastTs: value.ts })
    }
    await b.flush()
    membershipApplied()
  }
}

async function applyEvent(view, host, ev, compact) {
  const meta = await getValue(view, K.META)

  if (ev.type === 'space.init') {
    if (meta !== null) return 'already-initialized'
    await view.put(K.META, {
      spaceId: ev.sp,
      name: ev.name,
      nameStamp: stampOf(ev),
      kind: ev.kind,
      person: ev.person,
      createdAt: ev.ts,
      createdBy: ev.writer,
      invalidCount: 0
    })
    await view.put(K.person(ev.person), {
      personId: ev.person,
      role: 'admin',
      status: 'active',
      displayName: '',
      addedAt: ev.ts,
      removedAt: null
    })
    await view.put(K.device(ev.writer), {
      writer: ev.writer,
      person: ev.person,
      label: ev.deviceLabel,
      labelStamp: stampOf(ev),
      indexer: true,
      status: 'active',
      lastTs: ev.ts,
      platform: ev.platform || null,
      net: ev.net || null
    })
    return null
  }

  if (meta === null) return 'not-initialized'
  if (ev.sp !== meta.spaceId) return 'wrong-space'
  if (PERSONAL_TYPES.has(ev.type) && meta.kind !== 'personal') return 'not-personal'

  const auth = await authorOf(view, ev.writer)
  if (auth.reason) return auth.reason
  const { device, role } = auth
  const isAdmin = role === 'admin'
  if (MEMBER_TYPES.has(ev.type)) {
    const reason = await checkMemberOp(view, device.person, ev)
    if (reason) return reason
  }

  switch (ev.type) {
    case 'space.rename': {
      if (!isAdmin) return 'not-admin'
      if (wins(stampOf(ev), meta.nameStamp)) await view.put(K.META, { ...meta, name: ev.name, nameStamp: stampOf(ev) })
      return null
    }
    case 'member.add': {
      // a removed person invited back is reactivated; their removed devices stay removed
      await view.put(K.person(ev.person), {
        personId: ev.person,
        role: ev.role,
        status: 'active',
        displayName: ev.displayName,
        addedAt: ev.ts,
        removedAt: null
      })
      return null
    }
    case 'member.update': {
      const target = await getValue(view, K.person(ev.person))
      const nextRole = ev.role === undefined ? target.role : ev.role
      await view.put(K.person(ev.person), { ...target, role: nextRole, displayName: ev.displayName })
      if (nextRole === 'viewer' && target.role !== 'viewer') {
        // Autobase 7.28 PrivateApplyCalls.addWriter updates existing indexers too.
        // Collect first: the loop below writes device records.
        const demoted = []
        for await (const { value } of view.createReadStream(K.prefixRange('device/'))) {
          if (value.person === ev.person && value.status === 'active' && value.indexer) demoted.push(value)
        }
        for (const value of demoted) {
          // Hand the indexer slot to an admin's device first (as device.remove does).
          // Never leave the space without an indexer: if no admin device can take
          // over and this is the last one, the demoted device keeps indexing.
          const promote = await oldestPromotable(view)
          if (promote !== null) {
            await host.addWriter(b4a.from(promote, 'hex'), { indexer: true })
            const pm = await getValue(view, K.device(promote))
            if (pm) await view.put(K.device(promote), { ...pm, indexer: true })
          } else if ((await countIndexers(view)) <= 1) {
            continue
          }
          await host.addWriter(b4a.from(value.writer, 'hex'), { indexer: false })
          await view.put(K.device(value.writer), { ...value, indexer: false })
        }
      }
      return null
    }
    case 'member.remove': {
      const target = await getValue(view, K.person(ev.person))
      // also remove the person's devices
      for await (const { value } of view.createReadStream(K.prefixRange('device/'))) {
        if (value.person === ev.person && value.status === 'active') {
          const key = b4a.from(value.writer, 'hex')
          if (host.removeable(key)) {
            await host.removeWriter(key)
            await view.put(K.device(value.writer), { ...value, status: 'removed' })
          }
        }
      }
      await view.put(K.person(ev.person), { ...target, status: 'removed', removedAt: ev.ts })
      return null
    }
    case 'device.add': {
      const targetPerson = await getValue(view, K.person(ev.person))
      const isViewer = targetPerson.role === 'viewer'
      const indexer = isViewer ? false : (await countIndexers(view)) < MAX_INDEXERS
      await host.addWriter(b4a.from(ev.target, 'hex'), { indexer })
      await view.put(K.device(ev.target), {
        writer: ev.target,
        person: ev.person,
        label: ev.label,
        labelStamp: stampOf(ev),
        indexer,
        status: 'active',
        lastTs: 0,
        platform: ev.platform || null,
        net: ev.net || null
      })
      return null
    }
    case 'device.remove': {
      const target = await getValue(view, K.device(ev.target))
      if (!target || target.status !== 'active') return 'not-active'
      const samePerson = target.person === device.person
      if (!isAdmin && !samePerson) return 'not-admin'
      if (target.person === meta.person && device.person !== meta.person) {
        const owner = await getValue(view, K.person(meta.person))
        if (owner && owner.status === 'active' && owner.role === 'admin') return 'owner-protected'
      }
      const key = b4a.from(ev.target, 'hex')
      if (target.indexer) {
        const promote = await oldestPromotable(view)
        if (promote !== null) {
          await host.addWriter(b4a.from(promote, 'hex'), { indexer: true })
          const pm = await getValue(view, K.device(promote))
          if (pm) await view.put(K.device(promote), { ...pm, indexer: true })
        }
      }
      if (!host.removeable(key)) return 'not-removeable'
      await host.removeWriter(key)
      await view.put(K.device(ev.target), { ...target, status: 'removed' })
      return null
    }
    case 'device.label': {
      const target = await getValue(view, K.device(ev.target))
      if (!target) return 'unknown-device'
      const samePerson = target.person === device.person
      if (!isAdmin && !samePerson) return 'not-admin'
      if (wins(stampOf(ev), target.labelStamp)) {
        const next = { ...target, label: ev.label, labelStamp: stampOf(ev) }
        if (ev.platform !== undefined) next.platform = ev.platform
        if (ev.net !== undefined) next.net = ev.net
        await view.put(K.device(ev.target), next)
      }
      return null
    }
    case 'device.request': {
      // Personal only: a device asks to join a shared space.
      await view.put(K.req(ev.writer, ev.spaceId), {
        spaceId: ev.spaceId,
        writer: ev.writer,
        target: ev.target || null,
        ts: ev.ts
      })
      return null
    }
    case 'keys.put': {
      if (!isAdmin) return 'not-admin'
      await view.put(K.keys(ev.spaceId), {
        spaceId: ev.spaceId,
        encryptionKey: ev.encryptionKey,
        name: ev.name,
        role: ev.role,
        ts: ev.ts
      })
      return null
    }
    case 'keys.remove': {
      if (!isAdmin) return 'not-admin'
      // Tombstone, not a delete: the account's other devices must still learn the
      // space was left, or they would publish its keys again.
      await view.put(K.keys(ev.spaceId), { spaceId: ev.spaceId, removed: true, ts: ev.ts })
      return null
    }
    case 'settings.put': {
      if (!isAdmin) return 'not-admin'
      await view.put(K.settings(ev.key), { key: ev.key, value: ev.value, ts: ev.ts, writer: ev.writer })
      return null
    }
    case 'theme.put': {
      if (!isAdmin) return 'not-admin'
      await view.put(K.theme(ev.themeId), { themeId: ev.themeId, theme: ev.theme, ts: ev.ts })
      return null
    }
    case 'theme.remove': {
      if (!isAdmin) return 'not-admin'
      await view.del(K.theme(ev.themeId))
      return null
    }
    case 'snippet.put': {
      if (!isAdmin) return 'not-admin'
      await view.put(K.snippet(ev.snippetId), {
        snippetId: ev.snippetId,
        name: ev.name,
        css: ev.css,
        enabled: ev.enabled,
        ts: ev.ts
      })
      return null
    }
    case 'snippet.remove': {
      if (!isAdmin) return 'not-admin'
      await view.del(K.snippet(ev.snippetId))
      return null
    }
    case 'smart.put': {
      if (!isAdmin) return 'not-admin'
      await view.put(K.smart(ev.smartId), {
        smartId: ev.smartId,
        name: ev.name,
        query: ev.query,
        icon: ev.icon,
        order: ev.order,
        ts: ev.ts
      })
      return null
    }
    case 'smart.remove': {
      if (!isAdmin) return 'not-admin'
      await view.del(K.smart(ev.smartId))
      return null
    }
    case 'folder.create': {
      if (role === 'viewer') return 'not-allowed'
      // idempotent on the id: deterministic ids (daily folder) may be created by two devices
      if ((await getValue(view, K.folder(ev.folderId))) !== null) return null
      if (ev.parentId !== null && (await isUnderDeleted(view, ev.parentId))) return 'unknown-parent'
      await view.put(K.folder(ev.folderId), {
        folderId: ev.folderId,
        parentId: ev.parentId,
        name: ev.name,
        order: ev.order,
        color: null,
        icon: null,
        sort: null,
        view: null,
        deleted: false,
        deletedAt: null,
        nameStamp: stampOf(ev),
        parentStamp: stampOf(ev),
        orderStamp: stampOf(ev),
        colorStamp: null,
        iconStamp: null,
        sortStamp: null,
        viewStamp: null,
        deletedStamp: null
      })
      return null
    }
    case 'folder.update': {
      if (role === 'viewer') return 'not-allowed'
      const f = await getValue(view, K.folder(ev.folderId))
      if (!f) return 'unknown-folder'
      if (ev.parentId !== undefined && ev.parentId !== null && (await isUnderDeleted(view, ev.parentId)))
        return 'unknown-parent'
      if (ev.parentId !== undefined && (await wouldCycle(view, ev.folderId, ev.parentId))) return 'cycle'
      const next = { ...f }
      if (ev.name !== undefined && wins(stampOf(ev), f.nameStamp)) {
        next.name = ev.name
        next.nameStamp = stampOf(ev)
      }
      if (ev.parentId !== undefined && wins(stampOf(ev), f.parentStamp)) {
        next.parentId = ev.parentId
        next.parentStamp = stampOf(ev)
      }
      if (ev.order !== undefined && wins(stampOf(ev), f.orderStamp)) {
        next.order = ev.order
        next.orderStamp = stampOf(ev)
      }
      if (ev.color !== undefined && wins(stampOf(ev), f.colorStamp)) {
        next.color = ev.color
        next.colorStamp = stampOf(ev)
      }
      if (ev.icon !== undefined && wins(stampOf(ev), f.iconStamp)) {
        next.icon = ev.icon
        next.iconStamp = stampOf(ev)
      }
      if (ev.sort !== undefined && wins(stampOf(ev), f.sortStamp)) {
        next.sort = ev.sort
        next.sortStamp = stampOf(ev)
      }
      if (ev.view !== undefined && wins(stampOf(ev), f.viewStamp)) {
        next.view = ev.view
        next.viewStamp = stampOf(ev)
      }
      await view.put(K.folder(ev.folderId), next)
      return null
    }
    case 'folder.delete':
    case 'folder.restore': {
      if (role === 'viewer') return 'not-allowed'
      const f = await getValue(view, K.folder(ev.folderId))
      if (!f) return 'unknown-folder'
      const deleted = ev.type === 'folder.delete'
      if (wins(stampOf(ev), f.deletedStamp)) {
        await view.put(K.folder(ev.folderId), {
          ...f,
          deleted,
          deletedAt: deleted ? ev.ts : null,
          deletedStamp: stampOf(ev)
        })
      }
      return null
    }
    case 'note.create': {
      if (role === 'viewer') return 'not-allowed'
      if ((await getValue(view, K.folder(ev.folderId))) === null) return 'unknown-folder'
      // idempotent on the id: a repeated create (deterministic ids) never resets the live record
      if ((await getValue(view, K.note(ev.noteId))) !== null) return null
      await view.put(K.note(ev.noteId), {
        noteId: ev.noteId,
        folderId: ev.folderId,
        name: ev.name,
        order: ev.order,
        pinned: false,
        favorite: false,
        color: null,
        icon: null,
        excerpt: '',
        excerptStamp: null,
        deleted: false,
        deletedAt: null,
        createdAt: ev.ts,
        createdBy: ev.writer,
        updatedAt: ev.ts,
        updatedBy: ev.writer,
        seq: 0,
        nameStamp: stampOf(ev),
        folderStamp: stampOf(ev),
        orderStamp: stampOf(ev),
        pinnedStamp: null,
        favoriteStamp: null,
        colorStamp: null,
        iconStamp: null,
        deletedStamp: null
      })
      return null
    }
    case 'note.update': {
      if (role === 'viewer') return 'not-allowed'
      const n = await getValue(view, K.note(ev.noteId))
      if (!n) return 'unknown-note'
      await view.put(K.yu(ev.noteId, ev.id), { update: ev.update, z: ev.z ? 1 : 0 })
      if (compact) await compactNote(view, ev)
      await view.put(K.note(ev.noteId), { ...n, updatedAt: ev.ts, updatedBy: ev.writer, seq: n.seq + 1 })
      return null
    }
    case 'note.meta': {
      if (role === 'viewer') return 'not-allowed'
      const n = await getValue(view, K.note(ev.noteId))
      if (!n) return 'unknown-note'
      if (ev.folderId !== undefined && ev.folderId !== null && (await isUnderDeleted(view, ev.folderId)))
        return 'unknown-parent'
      const next = { ...n }
      if (ev.name !== undefined && wins(stampOf(ev), n.nameStamp)) {
        next.name = ev.name
        next.nameStamp = stampOf(ev)
      }
      if (ev.folderId !== undefined && wins(stampOf(ev), n.folderStamp)) {
        next.folderId = ev.folderId
        next.folderStamp = stampOf(ev)
      }
      if (ev.order !== undefined && wins(stampOf(ev), n.orderStamp)) {
        next.order = ev.order
        next.orderStamp = stampOf(ev)
      }
      if (ev.pinned !== undefined && wins(stampOf(ev), n.pinnedStamp)) {
        next.pinned = ev.pinned
        next.pinnedStamp = stampOf(ev)
      }
      if (ev.favorite !== undefined && wins(stampOf(ev), n.favoriteStamp)) {
        next.favorite = ev.favorite
        next.favoriteStamp = stampOf(ev)
      }
      if (ev.color !== undefined && wins(stampOf(ev), n.colorStamp)) {
        next.color = ev.color
        next.colorStamp = stampOf(ev)
      }
      if (ev.icon !== undefined && wins(stampOf(ev), n.iconStamp)) {
        next.icon = ev.icon
        next.iconStamp = stampOf(ev)
      }
      await view.put(K.note(ev.noteId), next)
      return null
    }
    case 'note.delete':
    case 'note.restore': {
      if (role === 'viewer') return 'not-allowed'
      const n = await getValue(view, K.note(ev.noteId))
      if (!n) return 'unknown-note'
      const deleted = ev.type === 'note.delete'
      if (wins(stampOf(ev), n.deletedStamp)) {
        await view.put(K.note(ev.noteId), {
          ...n,
          deleted,
          deletedAt: deleted ? ev.ts : null,
          deletedStamp: stampOf(ev)
        })
      }
      return null
    }
    case 'note.version': {
      if (role === 'viewer') return 'not-allowed'
      const n = await getValue(view, K.note(ev.noteId))
      if (!n) return 'unknown-note'
      await view.put(K.ver(ev.noteId, ts16(ev.ts), ev.id), {
        label: ev.label,
        text: ev.text,
        writer: ev.writer,
        author: ev.author
      })
      if (ev.label === null && (ev.author === 'user' || ev.author === 'import'))
        await pruneAutoVersions(view, ev.noteId)
      return null
    }
    case 'note.excerpt': {
      if (role === 'viewer') return 'not-allowed'
      const n = await getValue(view, K.note(ev.noteId))
      if (!n) return 'unknown-note'
      if (wins(stampOf(ev), n.excerptStamp || null))
        await view.put(K.note(ev.noteId), { ...n, excerpt: ev.excerpt, excerptStamp: stampOf(ev) })
      return null
    }
    case 'attachment.add': {
      if (role === 'viewer') return 'not-allowed'
      await view.put(K.att(ev.hash), {
        hash: ev.hash,
        name: ev.name,
        mime: ev.mime,
        size: ev.size,
        stored: ev.stored,
        blob: ev.blob,
        blobsKey: ev.blobsKey,
        thumb: ev.thumb,
        w: ev.width ?? null,
        h: ev.height ?? null,
        duration: ev.duration ?? null,
        deleted: false,
        deletedAt: null,
        deletedStamp: null
      })
      return null
    }
    case 'attachment.delete':
    case 'attachment.restore': {
      if (role === 'viewer') return 'not-allowed'
      const a = await getValue(view, K.att(ev.hash))
      if (!a) return 'unknown-attachment'
      const deleted = ev.type === 'attachment.delete'
      if (wins(stampOf(ev), a.deletedStamp)) {
        await view.put(K.att(ev.hash), { ...a, deleted, deletedAt: deleted ? ev.ts : null, deletedStamp: stampOf(ev) })
      }
      return null
    }
  }
  return 'unknown-type' // unreachable
}

function updateBytes(value, cap) {
  const bytes = b4a.from(value.update, 'base64')
  return value.z ? inflateCapped(bytes, cap) : bytes
}

function mergeNoteUpdate(state, value) {
  try {
    const merged = Y.mergeUpdates([state || new Uint8Array([0, 0]), updateBytes(value, MAX_NOTE_UPDATE_INFLATED)])
    return merged.length <= MAX_NOTE_TOTAL_INFLATED ? merged : null
  } catch {
    // Legacy apply accepts malformed/oversized Yjs payloads; reads handle them.
    return null
  }
}

async function compactNote(view, ev) {
  const previous = await getValue(view, K.ys(ev.noteId))
  let merged = null
  if (previous) {
    try {
      merged = updateBytes(previous, MAX_NOTE_TOTAL_INFLATED)
    } catch {
      // An unreadable snapshot must not hide the new event.
    }
    if (merged) merged = mergeNoteUpdate(merged, ev)
  } else {
    // The batch range includes the yu record just written for this event.
    for await (const { value } of view.createReadStream(K.prefixRange('yu/' + ev.noteId + '/'))) {
      merged = mergeNoteUpdate(merged, value)
      if (!merged) break
    }
  }
  if (!merged || merged.length > MAX_NOTE_TOTAL_INFLATED) {
    // A stale snapshot would hide accepted updates from the legacy read path.
    if (previous) await view.del(K.ys(ev.noteId))
    return
  }
  const compressed = deflateSync(merged)
  const z = compressed.length < merged.length ? 1 : 0
  await view.put(K.ys(ev.noteId), { update: b4a.toString(b4a.from(z ? compressed : merged), 'base64'), z })
}

// Auto snapshots (no label, author user/import) are capped per note; the oldest
// are dropped. Deterministic: depends only on the ordered view contents.
async function pruneAutoVersions(view, noteId) {
  const autos = []
  for await (const { key, value } of view.createReadStream(K.prefixRange('ver/' + noteId + '/'))) {
    if (value.label === null && (value.author === 'user' || value.author === 'import')) autos.push(key)
  }
  autos.sort()
  for (let i = 0; i < autos.length - MAX_AUTO_VERSIONS; i++) await view.del(autos[i])
}

// Walk parents from newParentId; true if folderId is reached (a cycle).
async function wouldCycle(view, folderId, newParentId) {
  if (newParentId === null) return false
  let cur = newParentId
  const seen = new Set()
  while (cur !== null) {
    if (seen.has(cur)) return true
    seen.add(cur)
    if (cur === folderId) return true
    const f = await getValue(view, K.folder(cur))
    if (!f) return false
    cur = f.parentId
  }
  return false
}

async function countIndexers(view) {
  let n = 0
  for await (const { value } of view.createReadStream(K.prefixRange('device/'))) {
    if (value.status === 'active' && value.indexer) n++
  }
  return n
}

async function oldestPromotable(view) {
  let best = null
  for await (const { value } of view.createReadStream(K.prefixRange('device/'))) {
    if (value.status !== 'active' || value.indexer) continue
    const person = await getValue(view, K.person(value.person))
    if (!person || person.role !== 'admin') continue
    if (best === null || (person.addedAt || 0) < best.addedAt)
      best = { writer: value.writer, addedAt: person.addedAt || 0 }
  }
  return best ? best.writer : null
}

module.exports = { createApply, digestKeyOf, xorHex, wouldCycle, countIndexers }
