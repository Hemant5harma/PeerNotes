const K = require('./keys')
const { MAX_DEVICES_PER_PERSON } = require('./constants')

const MEMBER_TYPES = new Set(['member.add', 'member.update', 'member.remove', 'device.add'])

const ERROR_CODES = {
  'not-admin': 'NOT_ADMIN',
  'not-a-member': 'REMOVED',
  'owner-protected': 'OWNER_PROTECTED',
  'cannot-remove-owner': 'OWNER_PROTECTED',
  'owner-only': 'OWNER_ONLY',
  'last-admin': 'LAST_ADMIN',
  'already-known': 'ALREADY_MEMBER',
  'device-cap': 'DEVICE_CAP',
  'unknown-member': 'NOT_FOUND',
  'unknown-person': 'NOT_FOUND',
  'not-active': 'NOT_FOUND'
}

async function get(view, key) {
  const node = await view.get(key)
  return node ? node.value : null
}

// Pure view reads only: the RPC pre-check and deterministic apply share this code.
async function checkMemberOp(view, actorPersonId, op) {
  const meta = await get(view, K.META)
  const actor = await get(view, K.person(actorPersonId))
  if (!actor || actor.status !== 'active') return 'not-a-member'
  const admin = actor.role === 'admin'
  const self = op.person === actorPersonId
  const target = await get(view, K.person(op.person))
  if (op.type === 'member.add') {
    if (!admin) return 'not-admin'
    return target && target.status !== 'removed' ? 'already-known' : null
  }
  if (op.type === 'device.add') {
    if (!admin && !self) return 'not-admin'
    if (await get(view, K.device(op.target))) return 'already-known'
    if (!target || target.status !== 'active') return 'unknown-person'
    let count = 0
    for await (const { value } of view.createReadStream(K.prefixRange('device/'))) {
      if (value.person === op.person && value.status === 'active') count++
    }
    return count >= MAX_DEVICES_PER_PERSON ? 'device-cap' : null
  }
  if (op.type === 'member.update') {
    if (op.role === undefined && !self) return 'not-admin'
    if (!admin && !(self && target && (op.role === undefined || op.role === target.role))) return 'not-admin'
    if (!target) return 'unknown-member'
    const nextRole = op.role === undefined ? target.role : op.role
    if (self && op.role === undefined) return null
    if (op.person === meta.person && target.role === 'admin' && nextRole !== 'admin') return 'owner-protected'
    if (target.role === 'admin' && !self && !(await mayManageAdmins(view, meta, actorPersonId))) return 'owner-only'
    if (target.status === 'active' && target.role === 'admin' && nextRole !== 'admin' && (await countAdmins(view)) <= 1)
      return 'last-admin'
    return null
  }
  if (op.type === 'member.remove') {
    if (!admin && !self) return 'not-admin'
    if (op.person === meta.person && meta.kind === 'personal') return 'cannot-remove-owner'
    if (!target || target.status !== 'active') return 'not-active'
    if (!self) {
      if (op.person === meta.person && target.role === 'admin') return 'owner-protected'
      if (target.role === 'admin' && !(await mayManageAdmins(view, meta, actorPersonId))) return 'owner-only'
    }
    if (target.role === 'admin' && (await countAdmins(view)) <= 1) return 'last-admin'
    return null
  }
  return null
}

async function mayManageAdmins(view, meta, actor) {
  if (actor === meta.person) return true
  const owner = await get(view, K.person(meta.person))
  return !(owner && owner.status === 'active' && owner.role === 'admin')
}

async function countAdmins(view) {
  let count = 0
  for await (const { value } of view.createReadStream(K.prefixRange('person/'))) {
    if (value.status === 'active' && value.role === 'admin') count++
  }
  return count
}

module.exports = { checkMemberOp, MEMBER_TYPES, ERROR_CODES }
