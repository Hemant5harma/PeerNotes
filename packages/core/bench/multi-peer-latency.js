const fs = require('fs')
const os = require('os')
const path = require('path')
const { fork } = require('child_process')
const { randomBytes, createHash } = require('crypto')

const BATCH_MS = 200
const POLL_MS = 50
const DURABLE_POLL_MS = 250
const GRACE_MS = 30000
const OVERALL_MS = 10 * 60 * 1000
const INITIAL_TEXT = 'start\n'
const LIMITATION = "Loopback testnet; no simulated network delay; all peers share one machine's CPU."

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function removeStorage(storageDir) {
  if (!storageDir) return
  const target = path.resolve(storageDir)
  if (path.dirname(target) !== path.resolve(os.tmpdir()) || !/^peernotes-latency-p\d+-/.test(path.basename(target))) {
    console.error(`Refusing to remove unexpected temporary path: ${target}`)
    return
  }
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  } catch (err) {
    console.error(`Could not remove temporary storage ${storageDir}: ${err.message}`)
  }
}

function parseOptions(args) {
  const options = { peers: 10, duration: 20, fileKb: 1024, scenarios: ['A', 'B', 'C'], liveSync: true }
  const seen = new Set()
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    if (!['--peers', '--duration', '--file-kb', '--scenarios', '--no-live'].includes(flag))
      throw new Error(`Unknown option: ${flag}`)
    if (seen.has(flag)) throw new Error(`Repeated option: ${flag}`)
    seen.add(flag)
    if (flag === '--no-live') {
      options.liveSync = false
      continue
    }
    const value = args[++i]
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}`)
    if (flag === '--scenarios') {
      const selected = value.split(',')
      if (selected.some((s) => !['A', 'B', 'C'].includes(s)) || new Set(selected).size !== selected.length) {
        throw new Error('--scenarios must be a comma-separated subset of A,B,C without duplicates')
      }
      options.scenarios = ['A', 'B', 'C'].filter((s) => selected.includes(s))
    } else {
      const key = { '--peers': 'peers', '--duration': 'duration', '--file-kb': 'fileKb' }[flag]
      options[key] = Number(value)
    }
  }
  if (!Number.isInteger(options.peers) || options.peers < 2 || options.peers > 20)
    throw new Error('--peers must be an integer from 2 to 20')
  if (!Number.isFinite(options.duration) || options.duration <= 0 || options.duration * 1000 > 0x7fffffff)
    throw new Error('--duration must be a positive, finite number of seconds (at most 2147483)')
  if (!Number.isSafeInteger(options.fileKb) || options.fileKb < 1 || options.fileKb * 1024 > 0x7fffffff)
    throw new Error('--file-kb must be an integer from 1 to 2097151')
  return options
}

function metrics(sent, expected, latencies) {
  const sorted = latencies.slice().sort((a, b) => a - b)
  const quantile = (p) => (sorted.length ? sorted[Math.ceil(sorted.length * p) - 1] : null)
  return {
    sent,
    deliveriesExpected: expected,
    delivered: sorted.length,
    missing: expected - sorted.length,
    p50: quantile(0.5),
    p95: quantile(0.95),
    p99: quantile(0.99),
    max: sorted.length ? sorted[sorted.length - 1] : null
  }
}

function typingMeasurement(edits, peerCount, path) {
  const samples = edits.map((edit) => ({
    id: edit.id,
    sender: edit.sender,
    token: edit.token,
    sendTs: edit.sendTs,
    deliveries: [...edit[path]].map(([receiver, arriveTs]) => ({
      receiver,
      arriveTs,
      latencyMs: arriveTs - edit.sendTs
    }))
  }))
  const latencies = samples.flatMap((edit) => edit.deliveries.map((d) => d.latencyMs))
  return { editsSent: samples.length, ...metrics(samples.length, samples.length * (peerCount - 1), latencies), samples }
}

function typingResult(name, edits, peerCount, startAt, duration) {
  const selected = edits.filter((edit) => edit.scenario === name)
  const live = typingMeasurement(selected, peerCount, 'arrivals')
  const durable = typingMeasurement(selected, peerCount, 'durableArrivals')
  const windowP50 = (predicate) =>
    metrics(
      0,
      0,
      live.samples.filter(predicate).flatMap((edit) => edit.deliveries.map((d) => d.latencyMs))
    ).p50
  const trend = {
    firstWindowP50: windowP50((edit) => edit.sendTs < startAt + 4000),
    lastWindowP50: windowP50((edit) => edit.sendTs >= startAt + duration * 1000 - 4000)
  }
  if (name === 'all-typing') {
    live.perReceiver = Array.from({ length: peerCount }, (_, receiver) => ({
      receiver,
      ...metrics(
        live.samples.filter((edit) => edit.sender !== receiver).length,
        live.samples.filter((edit) => edit.sender !== receiver).length,
        live.samples.flatMap((edit) => edit.deliveries.filter((d) => d.receiver === receiver).map((d) => d.latencyMs))
      )
    }))
  }
  return { name, live, durable, trend }
}

function printResults(result, filename) {
  const rows = []
  for (const scenario of result.scenarios) {
    if (scenario.name === 'attachment') {
      rows.push(['attachment-record', scenario.record], ['attachment-bytes', scenario.bytes])
    } else rows.push([`${scenario.name}-live`, scenario.live], [`${scenario.name}-durable`, scenario.durable])
  }
  const columns = ['Scenario', 'Sent', 'Expected', 'Delivered', 'Missing', 'p50 ms', 'p95 ms', 'p99 ms', 'max ms']
  const values = rows.map(([name, m]) =>
    [name, m.sent, m.deliveriesExpected, m.delivered, m.missing, m.p50, m.p95, m.p99, m.max].map((v) =>
      v === null ? '-' : String(v)
    )
  )
  const widths = columns.map((c, i) => Math.max(c.length, ...values.map((row) => row[i].length)))
  const format = (row) => row.map((v, i) => (i === 0 ? v.padEnd(widths[i]) : v.padStart(widths[i]))).join('  ')
  console.log('\n' + format(columns))
  console.log(widths.map((width) => '-'.repeat(width)).join('  '))
  for (const row of values) console.log(format(row))
  console.log(
    'Sent counts edits for typing and one file for each attachment row; percentiles use delivered samples only.'
  )
  const concurrent = result.scenarios.find((s) => s.name === 'all-typing')
  if (concurrent) {
    console.log('\nall-typing-live per-receiver p95:')
    for (const receiver of concurrent.live.perReceiver) {
      console.log(
        `  peer ${receiver.receiver}: ${receiver.p95 === null ? '-' : receiver.p95 + ' ms'} (${receiver.delivered}/${receiver.deliveriesExpected} delivered)`
      )
    }
  }
  for (const scenario of result.scenarios.filter((s) => s.trend)) {
    console.log(
      `${scenario.name} live trend p50 (first / last 4 s): ${scenario.trend.firstWindowP50} / ${scenario.trend.lastWindowP50} ms`
    )
  }
  console.log(
    `\nConvergence: ${result.convergence.checked ? (result.convergence.passed ? 'PASS' : 'FAIL') : 'not checked (no typing scenario)'}`
  )
  if (result.convergence.checked) {
    console.log(
      `  ${result.convergence.tokenCount} tokens; identical text: ${result.convergence.identical}; missing tokens per peer: ${result.convergence.peers.map((p) => p.missingTokens.length).join(', ')}`
    )
  }
  console.log(`JSON: ${filename}`)
}

async function runCoordinator(options) {
  const peers = []
  const edits = new Map()
  const earlyArrivals = new Map()
  const editsByToken = new Map()
  const earlyTokens = { arrivals: new Map(), durableArrivals: new Map() }
  const scenarioStarts = new Map()
  const pending = new Map()
  let requestId = 0
  let testnet = null
  let stopping = false
  let fatalError = null
  let rejectFailure
  const failure = new Promise((resolve, reject) => {
    rejectFailure = reject
  })
  // Attach the rejection handler before starting resources or receiving IPC.
  failure.catch(() => {})
  const startedAt = new Date().toISOString()

  function fail(err) {
    if (fatalError) return
    fatalError = err
    console.error(err.stack || err.message)
    for (const request of pending.values()) request.reject(err)
    pending.clear()
    rejectFailure(err)
  }

  function check() {
    if (fatalError) throw fatalError
  }

  function call(peer, command, data = {}) {
    check()
    return new Promise((resolve, reject) => {
      const id = ++requestId
      pending.set(id, { resolve, reject, peer: peer.id })
      peer.child.send({ id, command, data }, (err) => {
        if (err) fail(err)
      })
    })
  }

  function onMessage(peer, message) {
    if (message.type === 'error') return fail(new Error(`Peer ${peer.id}: ${message.error}`))
    if (message.type === 'storage') peer.storageDir = message.storageDir
    if (message.type === 'reply') {
      const request = pending.get(message.id)
      if (!request || request.peer !== peer.id) return
      pending.delete(message.id)
      request.resolve(message.result)
    }
    if (message.type === 'edit') {
      if (edits.has(message.update)) return fail(new Error('Duplicate local update'))
      const arrivals = earlyArrivals.get(message.update) || new Map()
      for (const [receiver, ts] of earlyTokens.arrivals.get(message.token) || []) {
        if (!arrivals.has(receiver) || ts < arrivals.get(receiver)) arrivals.set(receiver, ts)
      }
      arrivals.delete(peer.id)
      const durableArrivals = earlyTokens.durableArrivals.get(message.token) || new Map()
      durableArrivals.delete(peer.id)
      const edit = { ...message, sender: peer.id, arrivals, durableArrivals }
      edits.set(message.update, edit)
      editsByToken.set(message.token, edit)
      earlyTokens.arrivals.delete(message.token)
      earlyTokens.durableArrivals.delete(message.token)
      earlyArrivals.delete(message.update)
    }
    if (message.type === 'arrival') {
      const edit = edits.get(message.update)
      if (!edit || edit.sender !== peer.id) {
        const arrivals = edit ? edit.arrivals : earlyArrivals.get(message.update) || new Map()
        if (!arrivals.has(peer.id)) arrivals.set(peer.id, message.arriveTs)
        if (!edit) earlyArrivals.set(message.update, arrivals)
      }
    }
    if (message.type === 'arrival' || message.type === 'durable') {
      const path = message.type === 'arrival' ? 'arrivals' : 'durableArrivals'
      for (const token of message.tokens) {
        const edit = editsByToken.get(token)
        if (edit && edit.sender === peer.id) continue
        const arrivals = edit ? edit[path] : earlyTokens[path].get(token) || new Map()
        if (!arrivals.has(peer.id)) arrivals.set(peer.id, message.arriveTs)
        if (!edit) earlyTokens[path].set(token, arrivals)
      }
    }
  }

  async function settleTyping() {
    const deadline = Date.now() + GRACE_MS
    let convergence
    do {
      check()
      const bodies = await Promise.all(peers.map((peer) => call(peer, 'body')))
      const tokens = [...edits.values()].map((edit) => edit.token)
      const identical = bodies.every((body) => body === bodies[0])
      const states = bodies.map((body, receiver) => ({
        receiver,
        length: body.length,
        sha256: createHash('sha256').update(body).digest('hex'),
        missingTokens: tokens.filter((token) => !body.includes(token))
      }))
      const passed = identical && states.every((state) => state.missingTokens.length === 0)
      convergence = { checked: true, passed, identical, tokenCount: tokens.length, peers: states }
      const delivered = [...edits.values()].every(
        (edit) => edit.arrivals.size === options.peers - 1 && edit.durableArrivals.size === options.peers - 1
      )
      if (passed && delivered) return convergence
      await delay(250)
    } while (Date.now() < deadline)
    return convergence
  }

  async function measure() {
    console.log('PeerNotes multi-peer sync latency benchmark')
    console.log(LIMITATION)
    console.log(`live sync: ${options.liveSync ? 'on' : 'off'}`)
    console.log(
      `${options.peers} peer processes; ${options.duration}s per typing scenario; batch ${BATCH_MS} ms; attachment ${options.fileKb} KiB; scenarios ${options.scenarios.join(',')}`
    )
    console.log(
      'Durable visibility is polled at most every 250 ms; attachment visibility every 50 ms; missing deliveries do not fail the run unless note convergence fails.\n'
    )
    testnet = await require('hyperdht/testnet')(3)
    check()
    for (let id = 0; id < options.peers; id++) {
      const child = fork(__filename, ['--peer', String(id)], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
      const peer = { id, child, storageDir: null, exited: null }
      peers.push(peer)
      peer.exited = new Promise((resolve) => {
        child.once('exit', (code, signal) => {
          resolve()
          if (!stopping || code !== 0)
            fail(new Error(`Peer ${id} exited unexpectedly (code=${code}, signal=${signal})`))
        })
      })
      child.on('error', fail)
      child.on('message', (message) => onMessage(peer, message))
    }
    await Promise.all(
      peers.map((peer) => call(peer, 'init', { bootstrap: testnet.bootstrap, liveSync: options.liveSync }))
    )
    const note = await call(peers[0], 'create')
    for (const peer of peers.slice(1)) {
      const invite = await call(peers[0], 'invite')
      await call(peer, 'join', { ...note, invite })
      console.log(`Peer ${peer.id} joined and is writable with the initial note`)
    }

    let convergence = { checked: false }
    let attachment = null
    for (let i = 0; i < options.scenarios.length; i++) {
      const scenario = options.scenarios[i]
      if (i > 0) await delay(3000)
      check()
      if (scenario === 'C') {
        console.log('Running attachment...')
        const prepared = await call(peers[0], 'prepare-attachment', { fileKb: options.fileKb })
        await Promise.all(peers.slice(1).map((peer) => call(peer, 'watch-attachment', prepared)))
        const sent = await call(peers[0], 'put-attachment')
        const receivers = await Promise.all(peers.slice(1).map((peer) => call(peer, 'attachment-result')))
        attachment = {
          name: 'attachment',
          attachmentsSent: 1,
          size: prepared.size,
          hash: sent.hash,
          sendTs: sent.sendTs,
          record: metrics(
            1,
            options.peers - 1,
            receivers.filter((r) => r.recordTs !== null).map((r) => r.recordTs - sent.sendTs)
          ),
          bytes: metrics(
            1,
            options.peers - 1,
            receivers.filter((r) => r.bytesTs !== null).map((r) => r.bytesTs - sent.sendTs)
          ),
          receivers
        }
      } else {
        const name = scenario === 'A' ? 'one-typist' : 'all-typing'
        console.log(`Running ${name}...`)
        const typists = scenario === 'A' ? peers.slice(0, 1) : peers
        const startAt = Date.now() + 500
        scenarioStarts.set(name, startAt)
        await Promise.all(peers.map((peer) => call(peer, 'observe-typing')))
        await Promise.all(
          typists.map((peer) => call(peer, 'type', { scenario: name, startAt, duration: options.duration }))
        )
        convergence = await settleTyping()
        await Promise.all(peers.map((peer) => call(peer, 'stop-observing')))
        console.log(`${name}: typing finished, convergence ${convergence.passed ? 'PASS' : 'FAIL'}`)
      }
    }
    check()
    const scenarios = []
    if (options.scenarios.includes('A'))
      scenarios.push(
        typingResult(
          'one-typist',
          [...edits.values()],
          options.peers,
          scenarioStarts.get('one-typist'),
          options.duration
        )
      )
    if (options.scenarios.includes('B'))
      scenarios.push(
        typingResult(
          'all-typing',
          [...edits.values()],
          options.peers,
          scenarioStarts.get('all-typing'),
          options.duration
        )
      )
    if (attachment) scenarios.push(attachment)
    const result = {
      startedAt,
      finishedAt: new Date().toISOString(),
      limitation: LIMITATION,
      options,
      batchMs: BATCH_MS,
      attachmentPollMs: POLL_MS,
      durablePollMs: DURABLE_POLL_MS,
      graceMs: GRACE_MS,
      percentileMethod: 'nearest-rank, delivered samples only',
      scenarios,
      convergence
    }
    const resultsDir = path.join(__dirname, 'results')
    fs.mkdirSync(resultsDir, { recursive: true })
    const filename = path.join(resultsDir, `latency-${options.peers}peers-${startedAt.replace(/[:.]/g, '-')}.json`)
    fs.writeFileSync(filename, JSON.stringify(result, null, 2) + '\n')
    printResults(result, filename)
    return !convergence.checked || convergence.passed ? 0 : 1
  }

  const timer = setTimeout(() => fail(new Error('Overall benchmark timeout (10 minutes)')), OVERALL_MS)
  const onSignal = () => fail(new Error('Benchmark interrupted'))
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  let code
  try {
    code = await Promise.race([measure(), failure])
  } finally {
    stopping = true
    clearTimeout(timer)
    const cleanupTimer = setTimeout(() => {
      console.error('Benchmark cleanup timeout')
      for (const peer of peers) peer.child.kill('SIGKILL')
      process.exit(1)
    }, 20000)
    try {
      await Promise.all(
        peers.map(async (peer) => {
          if (peer.child.exitCode !== null || peer.child.signalCode !== null) return
          const killTimer = setTimeout(() => peer.child.kill('SIGKILL'), 10000)
          try {
            if (peer.child.connected) peer.child.send({ command: 'shutdown' }, () => {})
            else peer.child.kill()
            await peer.exited
          } finally {
            clearTimeout(killTimer)
          }
        })
      )
      for (const peer of peers) removeStorage(peer.storageDir)
      if (testnet) await testnet.destroy()
    } finally {
      clearTimeout(cleanupTimer)
      process.removeListener('SIGINT', onSignal)
      process.removeListener('SIGTERM', onSignal)
    }
  }
  check()
  return code
}

function randomInsertPosition(text) {
  let position = Math.floor(Math.random() * (text.length + 1))
  // Keep markers intact: later edits must not split tokens used to check convergence.
  for (const match of text.matchAll(/\[p\d+-e\d+\]/g)) {
    if (position > match.index && position < match.index + match[0].length) {
      position = Math.random() < 0.5 ? match.index : match.index + match[0].length
      break
    }
  }
  return position
}

function runPeer(peerId) {
  const Y = require('yjs')
  const SpacesCore = require('../lib/core')
  let core = null
  let storageDir = null
  let doc = null
  let note = null
  let lastUpdate = null
  let editNumber = 0
  let closing = false
  let failed = false
  let attachmentData = null
  let attachmentTask = null
  let observing = false
  let durableTimer = null
  let durableInterval = null
  let durableRead = null
  let durableBody = null
  let lastDurableRead = 0
  const liveTokens = new Set()
  const durableTokens = new Set()

  function send(message) {
    if (process.connected)
      process.send(message, (err) => {
        if (err && !closing) fail(err)
      })
  }

  async function shutdown() {
    if (closing) return
    closing = true
    stopObserving()
    const timer = setTimeout(() => process.exit(1), 8000)
    try {
      if (durableRead) await durableRead
      if (core && note) await core.notesClose(note)
      if (core) await core.close()
    } catch (err) {
      process.exitCode = 1
      send({ type: 'error', error: `close: ${err.stack || err.message}` })
    } finally {
      if (doc) doc.destroy()
      removeStorage(storageDir)
      clearTimeout(timer)
      if (process.connected) process.disconnect()
      process.exit(process.exitCode || 0)
    }
  }

  function fail(err) {
    if (failed || closing) return
    failed = true
    process.exitCode = 1
    send({ type: 'error', error: err.stack || String(err) })
    void shutdown()
  }

  async function waitFor(fn, label) {
    const deadline = Date.now() + 90000
    while (!closing && Date.now() < deadline) {
      const value = await fn()
      if (value) return value
      await delay(POLL_MS)
    }
    throw new Error(`Timed out waiting for ${label}`)
  }

  function loadDoc(update) {
    doc = new Y.Doc()
    Y.applyUpdate(doc, Buffer.from(update, 'base64'), 'remote')
    doc.on('update', (update, origin) => {
      if (origin !== 'remote') lastUpdate = Buffer.from(update).toString('base64')
    })
  }

  function newlySeenTokens(body, seen) {
    const tokens = []
    for (const [token] of body.matchAll(/\[p\d+-e\d+\]/g)) {
      if (seen.has(token)) continue
      seen.add(token)
      if (!token.startsWith(`[p${peerId}-`)) tokens.push(token)
    }
    return tokens
  }

  async function readDurable() {
    if (durableRead) return durableRead
    if (Date.now() - lastDurableRead < DURABLE_POLL_MS) return durableBody
    lastDurableRead = Date.now()
    durableRead = (async () => {
      const got = await core.noteGet(note)
      const arriveTs = Date.now()
      durableBody = got.body
      const tokens = newlySeenTokens(got.body, durableTokens)
      if (tokens.length) send({ type: 'durable', tokens, arriveTs })
      return durableBody
    })()
    try {
      return await durableRead
    } finally {
      durableRead = null
    }
  }

  function scheduleDurable() {
    if (!observing || closing || durableTimer || durableRead) return
    durableTimer = setTimeout(
      () => {
        durableTimer = null
        readDurable().catch(fail)
      },
      Math.max(0, DURABLE_POLL_MS - (Date.now() - lastDurableRead))
    )
  }

  function stopObserving() {
    observing = false
    clearTimeout(durableTimer)
    clearInterval(durableInterval)
    durableTimer = null
    durableInterval = null
  }

  async function type(data) {
    const writes = []
    const endAt = data.startAt + data.duration * 1000
    let nextAt = data.startAt
    while (!closing) {
      await delay(Math.max(0, nextAt - Date.now()))
      if (closing || Date.now() >= endAt) break
      const token = `[p${peerId}-e${++editNumber}]`
      const text = doc.getText('md')
      lastUpdate = null
      text.insert(randomInsertPosition(text.toString()), token)
      const update = lastUpdate
      if (!update) throw new Error('Local edit did not produce an incremental Yjs update')
      const sendTs = Date.now()
      const write = core.noteUpdate({ ...note, update })
      send({ type: 'edit', id: `${peerId}-${editNumber}`, scenario: data.scenario, token, update, sendTs })
      writes.push(write)
      write.catch(fail)
      nextAt = Date.now() + BATCH_MS
    }
    await Promise.all(writes)
    return { editsSent: writes.length }
  }

  async function watchAttachment({ hash, size }) {
    const result = { receiver: peerId, recordTs: null, bytesTs: null, actualBytes: null }
    const deadline = Date.now() + GRACE_MS
    while (!closing && Date.now() < deadline) {
      if (result.recordTs === null) {
        const records = await core.attachmentsList({ spaceId: note.spaceId })
        if (!records.some((record) => record.hash === hash)) {
          await delay(POLL_MS)
          continue
        }
        result.recordTs = Date.now()
      }
      try {
        const got = await core.attachmentGet({
          spaceId: note.spaceId,
          hash,
          timeoutMs: Math.max(1, Math.min(1000, deadline - Date.now()))
        })
        const arriveTs = Date.now()
        const actualBytes = Buffer.from(got.data, 'base64').length
        if (actualBytes !== size) throw new Error(`Attachment length ${actualBytes}, expected ${size}`)
        result.bytesTs = arriveTs
        result.actualBytes = actualBytes
        return result
      } catch (err) {
        if (err.code !== 'NOT_FOUND') throw err
      }
      await delay(POLL_MS)
    }
    return result
  }

  async function dispatch(command, data) {
    switch (command) {
      case 'init': {
        storageDir = fs.mkdtempSync(path.join(os.tmpdir(), `peernotes-latency-p${peerId}-`))
        send({ type: 'storage', storageDir })
        core = new SpacesCore({ storageDir, bootstrap: data.bootstrap, liveSync: data.liveSync })
        core.on('error', fail)
        core.on('event', (name, event) => {
          if (!note || event.spaceId !== note.spaceId) return
          if (name === 'space.changed') scheduleDurable()
          if (name !== 'note.remoteUpdate' || event.noteId !== note.noteId) return
          const arriveTs = Date.now()
          if (doc) Y.applyUpdate(doc, Buffer.from(event.update, 'base64'), 'remote')
          const tokens = doc ? newlySeenTokens(doc.getText('md').toString(), liveTokens) : []
          send({ type: 'arrival', update: event.update, tokens, arriveTs })
        })
        await core.open()
        return true
      }
      case 'create': {
        const shared = await core.createSharedSpace('Latency benchmark')
        const initial = new Y.Doc()
        initial.getText('md').insert(0, INITIAL_TEXT)
        const update = Buffer.from(Y.encodeStateAsUpdate(initial)).toString('base64')
        initial.destroy()
        const { folderId } = await core.folderCreate({ spaceId: shared.id, name: 'Latency', order: 'a0' })
        const { noteId } = await core.noteCreate({
          spaceId: shared.id,
          folderId,
          name: 'Benchmark',
          order: 'a0',
          update
        })
        note = { spaceId: shared.id, noteId }
        await core.notesOpen(note)
        loadDoc((await core.noteGet(note)).ydoc)
        return note
      }
      case 'invite':
        return (await core.createInvite({ spaceId: note.spaceId, role: 'editor' })).invite
      case 'join': {
        note = { spaceId: data.spaceId, noteId: data.noteId }
        await core.joinSpace({ invite: data.invite })
        const state = await waitFor(async () => {
          const space = core.spaces.get(note.spaceId)
          if (!space || !space.writable) return false
          try {
            const got = await core.noteGet(note)
            return got.body === INITIAL_TEXT && got.ydoc ? got : false
          } catch (err) {
            if (err.code !== 'NOT_FOUND') throw err
            return false
          }
        }, 'writable space and initial note')
        await core.notesOpen(note)
        loadDoc(state.ydoc)
        return true
      }
      case 'type':
        return type(data)
      case 'observe-typing':
        observing = true
        durableInterval = setInterval(scheduleDurable, DURABLE_POLL_MS)
        scheduleDurable()
        return true
      case 'stop-observing':
        stopObserving()
        if (durableRead) await durableRead
        return true
      case 'body':
        return readDurable()
      case 'prepare-attachment': {
        const bytes = randomBytes(data.fileKb * 1024)
        attachmentData = bytes.toString('base64')
        return { hash: require('hypercore-crypto').hash(bytes).toString('hex'), size: bytes.length }
      }
      case 'watch-attachment':
        attachmentTask = watchAttachment(data)
        attachmentTask.catch(fail)
        return true
      case 'put-attachment': {
        const sendTs = Date.now()
        const put = await core.attachmentPut({
          spaceId: note.spaceId,
          name: 'latency.bin',
          mime: 'application/octet-stream',
          data: attachmentData
        })
        attachmentData = null
        return { hash: put.hash, sendTs }
      }
      case 'attachment-result':
        return attachmentTask
      default:
        throw new Error(`Unknown peer command: ${command}`)
    }
  }

  process.on('message', (message) => {
    if (message.command === 'shutdown') return void shutdown()
    if (closing) return
    dispatch(message.command, message.data).then((result) => send({ type: 'reply', id: message.id, result }), fail)
  })
  process.once('disconnect', () => {
    void shutdown()
  })
  process.once('SIGTERM', () => {
    void shutdown()
  })
  process.once('SIGINT', () => {
    void shutdown()
  })
  process.on('uncaughtException', fail)
  process.on('unhandledRejection', fail)
  process.once('exit', () => removeStorage(storageDir))
}

if (process.argv[2] === '--peer') {
  runPeer(Number(process.argv[3]))
} else if (process.argv.includes('--help')) {
  console.log(
    'Usage: node bench/multi-peer-latency.js [--peers 10] [--duration 20] [--file-kb 1024] [--scenarios A,B,C] [--no-live] [--help]'
  )
} else {
  Promise.resolve()
    .then(() => runCoordinator(parseOptions(process.argv.slice(2))))
    .then(
      (code) => {
        process.exitCode = code
      },
      (err) => {
        console.error(`Benchmark failed: ${err.message}`)
        process.exit(1)
      }
    )
}
