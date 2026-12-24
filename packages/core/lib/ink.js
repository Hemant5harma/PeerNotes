// A versioned, line-oriented Markdown representation lets history, Git backups
// and older peers carry the original editable ink without new log events.
// Each action is one indivisible Y.Text insertion, always at a line boundary.
const { PeerNotesError } = require('./errors')
const b4a = require('b4a')
const Y = require('yjs')
const { newId } = require('./ids')

const HEADER = '<!-- peernotes:ink:1 -->\nHandwritten note · Open in PeerNotes on Android.\n'
const isInk = (text) => text.startsWith(HEADER)

// A shadow document generates ordinary Yjs deltas without mutating the live
// cache before validation. Refresh it on every remote or local transaction.
// Weak keys release the shadow when the cache drops the source document.
const shadows = new WeakMap()
function inkDelta(source, line) {
  if (!source || typeof line !== 'string' || !line.length || line.length > 48000 || !/^[\x20-\x7e\n]+$/.test(line))
    throw new PeerNotesError('INVALID_INPUT', 'Invalid pen action')
  const rows = line.split('\n')
  if (rows.length > 128) throw new PeerNotesError('INVALID_INPUT', 'Too many pen actions')
  for (const row of rows) {
    let action
    try {
      action = JSON.parse(row)
    } catch {
      throw new PeerNotesError('INVALID_INPUT', 'Invalid pen action')
    }
    if (
      !action ||
      typeof action.id !== 'string' ||
      typeof action.page !== 'string' ||
      !['draw', 'paper', 'page', 'toggle', 'move', 'erase', 'remove', 'restore', 'order'].includes(action.kind)
    )
      throw new PeerNotesError('INVALID_INPUT', 'Invalid pen action')
  }
  let shadow = shadows.get(source)
  if (!shadow) {
    if (!isInk(source.getText('md').toString()))
      throw new PeerNotesError('INVALID_INPUT', 'Expected a handwritten note')
    shadow = new Y.Doc()
    Y.applyUpdate(shadow, Y.encodeStateAsUpdate(source))
    shadows.set(source, shadow)
    const receive = (update) => Y.applyUpdate(shadow, update)
    source.on('update', receive)
    source.on('destroy', () => {
      source.off('update', receive)
      shadow.destroy()
    })
  }
  const text = shadow.getText('md')
  let delta
  const capture = (update) => {
    delta = update
  }
  shadow.on('update', capture)
  try {
    text.insert(text.length, line + '\n')
    return b4a.toString(delta, 'base64')
  } finally {
    shadow.off('update', capture)
  }
}

// Only send new records across mobile IPC when the previously delivered
// prefix is still exact. Offline merges can insert before that prefix, and a
// restore can delete records. Both invalidate the cursor and force a replay.
const readers = new WeakMap()
function readInk(doc, cursor) {
  const text = doc.getText('md')
  let state = readers.get(doc)
  if (!state) {
    state = { token: null, tail: '', length: text.length }
    readers.set(doc, state)
    text.observe((event) => {
      const ops = event.delta
      if (
        state.token &&
        ops.length === 2 &&
        ops[0].retain === state.length &&
        typeof ops[1].insert === 'string' &&
        state.tail.length + ops[1].insert.length <= 256 * 1024
      ) {
        state.tail += ops[1].insert
      } else {
        state.token = null
        state.tail = ''
      }
      state.length = text.length
    })
  }
  const append = !!cursor && cursor === state.token
  const body = append ? state.tail : text.toString()
  if (!append && !isInk(body)) throw new PeerNotesError('INVALID_INPUT', 'Expected a handwritten note')
  state.token = newId()
  state.tail = ''
  return { body, append, cursor: state.token }
}
module.exports = { HEADER, isInk, inkDelta, readInk }
