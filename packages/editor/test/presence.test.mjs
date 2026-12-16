// Presence / live cursor awareness tests.
//
// Two Y.Doc instances are wired through the same onPresence/apply path that
// the desktop and mobile hosts use, proving that awareness state (user, cursor)
// travels from A to B and is withdrawn on destroy.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { createPresence, colorForPerson } from '../src/presence.ts'
import { presenceLabels, LABEL_ACTIVE_MS, LABEL_ON_CLASS } from '../src/presence-labels.ts'
import { EditorState } from '@codemirror/state'
import { yCollab, yRemoteSelections } from 'y-codemirror.next'

function makeCursor(ytext) {
  return {
    anchor: Y.createRelativePositionFromTypeIndex(ytext, 0),
    head: Y.createRelativePositionFromTypeIndex(ytext, 0)
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// --- colour stability --------------------------------------------------------
{
  const a = colorForPerson('person-abc')
  const b = colorForPerson('person-abc')
  const c = colorForPerson('person-xyz')
  assert.equal(a.color, b.color)
  assert.equal(a.colorLight, b.colorLight)
  assert.notEqual(a.color, c.color)
  assert.ok(a.color.startsWith('hsl('))
  assert.ok(a.colorLight.startsWith('hsla('))
  console.log('colour determinism OK')
}

// --- awareness travels and is withdrawn on destroy --------------------------
{
  const docA = new Y.Doc()
  const docB = new Y.Doc()
  const ytextA = docA.getText('md')
  const ytextB = docB.getText('md')
  ytextA.insert(0, 'hello')
  ytextB.insert(0, 'hello')

  const emittedB64 = []
  let lastB64 = null

  const presenceA = createPresence(docA, {
    onPresence: (update) => {
      lastB64 = update
      emittedB64.push(update)
    }
  })
  const presenceB = createPresence(docB)
  presenceA.setUser('Alice', 'person-alice')
  presenceA.setFocused(true)
  // Give the local-state scheduler a tick.
  await sleep(5)
  presenceA.awareness.setLocalStateField('cursor', makeCursor(ytextA))
  await sleep(150)

  assert.ok(lastB64, 'an update was emitted after the cursor was set')

  presenceB.apply(lastB64)
  const stateB = presenceB.awareness.getStates().get(docA.clientID)
  assert.ok(stateB, 'B knows about client A')
  assert.equal(stateB.user.name, 'Alice')
  assert.ok(stateB.user.color.startsWith('hsl('))
  assert.ok(stateB.cursor, 'cursor field arrived')

  presenceA.destroy()
  await sleep(10)
  // The final removal update may have been emitted after the previous one.
  const removal = emittedB64[emittedB64.length - 1]
  presenceB.apply(removal)
  assert.ok(!presenceB.awareness.getStates().has(docA.clientID), 'A was removed on B after destroy')

  presenceB.destroy()
  docA.destroy()
  docB.destroy()
  console.log('awareness travel / destroy OK')
}

// --- throttle coalesces rapid updates ----------------------------------------
{
  const docA = new Y.Doc()
  const docB = new Y.Doc()
  const ytextA = docA.getText('md')
  ytextA.insert(0, 'hi')

  const emitted = []
  const presenceA = createPresence(docA, {
    throttleMs: 80,
    onPresence: (update) => emitted.push(update)
  })
  const presenceB = createPresence(docB)
  presenceA.setFocused(true)
  presenceA.setUser('Bob', 'person-bob')

  // Fire many local awareness changes in quick succession.
  for (let i = 0; i < 20; i++) {
    presenceA.awareness.setLocalStateField('cursor', makeCursor(ytextA))
  }

  await sleep(250)

  // We expect at most two emissions: one at the end of the first throttle
  // window, then possibly one for the heartbeat (heartbeat is 15s, so none).
  assert.ok(emitted.length >= 1 && emitted.length <= 3, `rapid updates coalesced (${emitted.length} emissions)`)

  // B still converges on the final state.
  presenceB.apply(emitted[emitted.length - 1])
  const stateB = presenceB.awareness.getStates().get(docA.clientID)
  assert.equal(stateB.user.name, 'Bob')

  presenceA.destroy()
  presenceB.destroy()
  docA.destroy()
  docB.destroy()
  console.log('throttle OK')
}

// --- setEnabled(false) ignores remote updates until re-enabled --------------
{
  const docA = new Y.Doc()
  const docB = new Y.Doc()
  const ytextA = docA.getText('md')
  ytextA.insert(0, 'x')

  const emitted = []
  const presenceA = createPresence(docA, { onPresence: (u) => emitted.push(u) })
  const presenceB = createPresence(docB)
  presenceA.setUser('Carol', 'person-carol')
  presenceA.setFocused(true)
  await sleep(5)
  presenceA.awareness.setLocalStateField('cursor', makeCursor(ytextA))
  await sleep(120)
  const update = emitted[emitted.length - 1]

  // B starts disabled: A's update is ignored.
  presenceB.setEnabled(false)
  presenceB.apply(update)
  assert.ok(!presenceB.awareness.getStates().has(docA.clientID), 'B ignores remote updates while disabled')

  // Re-enable B and apply the same update: A now appears.
  presenceB.setEnabled(true)
  presenceB.apply(update)
  const stateB = presenceB.awareness.getStates().get(docA.clientID)
  assert.equal(stateB.user.name, 'Carol')

  presenceA.destroy()
  presenceB.destroy()
  docA.destroy()
  docB.destroy()
  console.log('setEnabled off/on OK')
}

console.log('PASS presence')

// Receiving awareness must never schedule an echo of our own state.
{
  const a = new Y.Doc()
  const b = new Y.Doc()
  let packet
  const echoes = []
  const pa = createPresence(a, {
    throttleMs: 1,
    onPresence: (u) => {
      packet = u
    }
  })
  const pb = createPresence(b, { throttleMs: 1, onPresence: (u) => echoes.push(u) })
  pa.setUser('Sam', 'same-person')
  await sleep(10)
  pb.apply(packet)
  await sleep(10)
  assert.equal(echoes.length, 0, 'remote origin is the second awareness event argument')
  pa.destroy()
  pb.destroy()
  a.destroy()
  b.destroy()
}

// A typist with no DOM focus event still refreshes with increasing clocks.
{
  const a = new Y.Doc()
  const b = new Y.Doc()
  const packets = []
  const pa = createPresence(a, { throttleMs: 1, heartbeatMs: 15, onPresence: (u) => packets.push(u) })
  const pb = createPresence(b)
  pa.setUser('Sam (PC)', 'same-person')
  pa.awareness.setLocalStateField('cursor', makeCursor(a.getText('md')))
  await sleep(10)
  pb.apply(packets.at(-1))
  const clock = pb.awareness.meta.get(a.clientID).clock
  await sleep(45)
  pb.apply(packets.at(-1))
  assert.ok(pb.awareness.meta.get(a.clientID).clock > clock, 'heartbeat advances the awareness clock')
  pa.setEnabled(false)
  pb.apply(packets.at(-1))
  assert.equal(pb.awareness.getStates().has(a.clientID), false, 'disable sends a removal immediately')
  pa.setEnabled(true)
  await sleep(10)
  pb.apply(packets.at(-1))
  assert.equal(pb.awareness.getStates().get(a.clientID).user.name, 'Sam (PC)', 're-enable retains the user')
  pa.destroy()
  pb.destroy()
  a.destroy()
  b.destroy()
}

// Drive yCollab's real selection plugin against a real CodeMirror state.
// Awareness arrives before the referenced Yjs item; the next doc transaction
// must resolve and draw the cursor, even for another device of the same person.
{
  const a = new Y.Doc()
  const b = new Y.Doc()
  const ta = a.getText('md')
  const tb = b.getText('md')
  ta.insert(0, 'unseen item')
  let packet
  const pa = createPresence(a, {
    throttleMs: 1,
    onPresence: (u) => {
      packet = u
    }
  })
  const pb = createPresence(b)
  pa.setUser('Sam', 'same-person')
  pb.setUser('Sam', 'same-person')
  pa.awareness.setLocalStateField('cursor', makeCursor(ta))
  let state = EditorState.create({ doc: '', extensions: [yCollab(tb, pb.awareness)] })
  let plugin
  const view = {
    get state() {
      return state
    },
    hasFocus: false,
    dispatch(spec) {
      state = state.update(spec).state
      plugin?.update({ view, state })
    }
  }
  plugin = yRemoteSelections.create(view)
  const carets = () => {
    const found = []
    plugin.decorations.between(0, state.doc.length, (from, to, value) => {
      if (value.spec.widget) found.push({ from, name: value.spec.widget.name })
    })
    return found
  }
  await sleep(10)
  pb.apply(packet)
  assert.deepEqual(carets(), [], 'unknown relative item is initially unresolved')
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  view.dispatch({ changes: { from: 0, insert: tb.toString() } })
  assert.deepEqual(
    carets(),
    [{ from: 0, name: 'Sam' }],
    'same-person cursor renders on document arrival without another presence packet'
  )
  plugin.destroy()
  pa.destroy()
  pb.destroy()
  a.destroy()
  b.destroy()
}

function connectPresence(context, options = {}) {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const a = new Y.Doc()
  const b = new Y.Doc()
  const text = a.getText('md')
  text.insert(0, 'hello')
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  let connected = true
  const packets = []
  const receiver = createPresence(b, options)
  const sender = createPresence(a, {
    throttleMs: 5,
    heartbeatMs: 20,
    onPresence(update) {
      packets.push(update)
      if (connected) receiver.apply(update)
    }
  })
  context.after(() => {
    sender.destroy()
    receiver.destroy()
    a.destroy()
    b.destroy()
  })
  sender.setUser('Alice', 'alice')
  sender.setFocused(true)
  const cursor = {
    anchor: Y.createRelativePositionFromTypeIndex(text, 1),
    head: Y.createRelativePositionFromTypeIndex(text, 3)
  }
  sender.awareness.setLocalStateField('cursor', cursor)
  return {
    sender,
    receiver,
    cursor,
    tick: (ms) => context.mock.timers.tick(ms),
    packets,
    remoteState: () => receiver.awareness.getStates().get(a.clientID),
    disconnect: () => {
      connected = false
    }
  }
}

test('blur clears a collaborator selection immediately and stops refreshing it', (context) => {
  const { sender, cursor, tick, packets, remoteState } = connectPresence(context)
  tick(5)
  assert.equal(remoteState().user.name, 'Alice')
  assert.deepEqual(remoteState().user, { name: 'Alice', ...colorForPerson('alice') })
  assert.ok(Y.compareRelativePositions(remoteState().cursor.anchor, cursor.anchor))
  assert.ok(Y.compareRelativePositions(remoteState().cursor.head, cursor.head))

  sender.setFocused(false)
  assert.equal(remoteState().cursor, null)
  const count = packets.length
  tick(65)
  assert.equal(packets.length, count)

  sender.setFocused(true)
  sender.awareness.setLocalStateField('cursor', cursor)
  tick(5)
  assert.ok(remoteState().cursor)
  sender.destroy()
  assert.equal(remoteState(), undefined)
})

test('a disconnected cursor expires while fresh heartbeats keep it visible', (context) => {
  const { remoteState, disconnect, tick } = connectPresence(context, { cursorTimeoutMs: 90 })
  tick(5)
  for (let i = 0; i < 5; i++) {
    tick(15)
    tick(5)
    assert.ok(remoteState().cursor)
  }
  disconnect()
  tick(90)
  assert.equal(remoteState()?.cursor ?? null, null)
})

test('typing refreshes label activity even when relative cursor positions stay the same', (context) => {
  const { sender, receiver, tick, remoteState } = connectPresence(context)
  const classes = new Set()
  const info = {
    textContent: 'Alice',
    classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) }
  }
  const bounds = () => ({ top: 0 })
  const caret = {
    querySelector: () => info,
    getBoundingClientRect: bounds,
    style: { backgroundColor: colorForPerson('alice').color }
  }
  globalThis.getComputedStyle = () => ({ fontSize: '16px' })
  const view = {
    dom: { querySelectorAll: () => [caret] },
    scrollDOM: { getBoundingClientRect: bounds },
    requestMeasure({ read, write }) {
      write(read(view))
    }
  }
  const labels = presenceLabels(receiver.awareness).create(view)
  context.after(() => {
    labels.destroy()
    delete globalThis.getComputedStyle
  })

  tick(5)
  const before = remoteState()
  assert.equal(classes.has(LABEL_ON_CLASS), false, 'moving a cursor does not show its label')
  sender.markTyping()
  tick(5)
  const active = remoteState()
  assert.deepEqual(active.cursor, before.cursor)
  assert.notEqual(active.typing, before.typing)
  assert.equal(classes.has(LABEL_ON_CLASS), true)
  tick(10)
  tick(5)
  assert.equal(remoteState().typing, active.typing, 'heartbeats do not refresh label activity')
  tick(LABEL_ACTIVE_MS)
  assert.ok(remoteState().cursor)
  assert.equal(classes.has(LABEL_ON_CLASS), false)
})

console.log('PASS presence regressions')
