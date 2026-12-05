import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { createRequire, register } from 'node:module'
import { run as initRun } from '../src/commands/init.ts'
import { run as linkRun } from '../src/commands/link.ts'

register(new URL('../../mcp/test/ts-extension-loader.mjs', import.meta.url).toString())

const { run: runRun, acquireLock, EXIT_UNLINKED } = await import('../src/commands/run.ts')
// The shipped systemd unit must not restart the "nothing to serve" exit code.
{
  const unit = fs.readFileSync(new URL('../deploy/peernotes-server.service', import.meta.url), 'utf8')
  assert.equal(
    Number(/^RestartPreventExitStatus=(\d+)\s*$/m.exec(unit)?.[1]),
    EXIT_UNLINKED,
    'unit RestartPreventExitStatus matches EXIT_UNLINKED'
  )
}
const { startServer, registeredSpacesLoaded } = await import('../src/runtime.ts')
assert.equal(
  registeredSpacesLoaded([{ localId: 'a' }, { localId: 'missing' }], [{ localId: 'a' }]),
  false,
  'missing registered space fails health'
)
assert.equal(
  registeredSpacesLoaded([{ localId: 'a' }, { localId: 'removing' }], [{ localId: 'a' }, { localId: 'removing' }]),
  true,
  'held removal spaces count as loaded'
)

const nodeRequire = createRequire(import.meta.url)
const SpacesCore = nodeRequire('@peernotes/core').SpacesCore
const createTestnet = nodeRequire('hyperdht/testnet')

const silent = () => ({ log() {} })
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'server-runtime-test-'))
const keyHex = crypto.randomBytes(32).toString('hex')

// Every linked start binds the MCP server. Port 0 (a random free port) keeps
// these cases off the default 9876, which an installed PeerNotes may hold.
// The env object replaces process.env, so an outer PEERNOTES_MCP_PORT has no effect.
function serverEnv(extra = {}) {
  return { PEERNOTES_SECRET_KEY: keyHex, PEERNOTES_MCP_PORT: '0', ...extra }
}

function guard(p) {
  p.catch(() => {})
  return p
}

async function waitFor(fn, ms) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('waitFor timed out')
}

async function makeDesktop(tn) {
  const a = new SpacesCore({
    storageDir: fs.mkdtempSync(path.join(tmpBase, 'desktop-')),
    bootstrap: tn.bootstrap,
    platform: 'windows'
  })
  await a.open()
  await a.ensurePersonalSpace()
  return a
}

async function linkServerDir(a, tn, dataDir) {
  await initRun({ data: dataDir }, { env: { PEERNOTES_SECRET_KEY: keyHex }, logger: silent() })
  const requests = []
  a.on('event', (n, d) => {
    if (n === 'link.request') requests.push(d)
  })
  const lnk = await a.accountLinkCreate()
  const joining = guard(
    linkRun(
      { code: lnk.code, data: dataDir },
      { env: { PEERNOTES_SECRET_KEY: keyHex }, bootstrap: tn.bootstrap, logger: silent() }
    )
  )
  await waitFor(() => requests.length > 0, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests.shift().requestId, allow: true })
  const res = await joining
  assert.equal(res.code, 0, 'server linked')
}

function personalOf(core) {
  for (const s of core.spaces.values()) if (s._isPersonal) return s
  return null
}

async function writeNote(core, text) {
  const personal = personalOf(core)
  const folders = await core.foldersList({ spaceId: personal.id })
  const folderId = folders.length
    ? folders[0].folderId
    : (await core.folderCreate({ spaceId: personal.id, name: 'Notes' })).folderId
  return core.noteCreateText({ spaceId: personal.id, folderId, name: 'Relay note', text })
}

async function noteBody(core, noteId) {
  const personal = personalOf(core)
  const n = await core.noteGet({ spaceId: personal.id, noteId })
  return n ? n.body : null
}

async function erasedRunExitsUnlinked() {
  const dataDir = fs.mkdtempSync(path.join(tmpBase, 'erased-'))
  let notifyErased
  const erased = new Promise((resolve) => {
    notifyErased = resolve
  })
  let closed = false
  const result = await runRun(
    { data: dataDir },
    {
      env: {},
      logger: silent(),
      startRuntime: async () => ({
        erased,
        status: async () => ({ spaces: [], peers: 0 }),
        close: async () => {
          closed = true
        }
      }),
      signals: {
        on(name) {
          if (name === 'SIGHUP') notifyErased()
        }
      }
    }
  )
  assert.equal(result.code, EXIT_UNLINKED, 'run exits EXIT_UNLINKED after an erase')
  assert.ok(closed, 'run closes the runtime after an erase')
}

async function main() {
  await erasedRunExitsUnlinked()
  const tn = await createTestnet(3)

  // 1. Unlinked refusal (and no Personal space is created)
  {
    const dataDir = fs.mkdtempSync(path.join(tmpBase, 'unlinked-'))
    await initRun({ data: dataDir }, { env: { PEERNOTES_SECRET_KEY: keyHex }, logger: silent() })
    let threw = false
    try {
      await startServer({ dataDir, env: serverEnv(), bootstrap: tn.bootstrap, logger: silent() })
    } catch (err) {
      threw = /not linked/.test(err instanceof Error ? err.message : String(err))
    }
    assert.ok(threw, 'unlinked dir refuses to run')
  }

  // 1b. Secret key given only by --secret-key-file (init → run → startServer)
  {
    const dataDir = fs.mkdtempSync(path.join(tmpBase, 'keyfile-'))
    const keyFile = path.join(tmpBase, 'keyfile-key.hex')
    fs.writeFileSync(keyFile, keyHex + '\n', 'utf8')
    await initRun({ data: dataDir, secretKeyFile: keyFile }, { env: {}, logger: silent() })
    // The explicit file is the only key source: init writes no <data>/secret.key.
    assert.ok(!fs.existsSync(path.join(dataDir, 'secret.key')), 'init with --secret-key-file writes no secret.key')

    // startServer finds the key through the passed-through file: the failure is
    // "not linked", not "no secret key found".
    let threw = ''
    try {
      await startServer({ dataDir, secretKeyFile: keyFile, env: {}, bootstrap: tn.bootstrap, logger: silent() })
    } catch (err) {
      threw = err instanceof Error ? err.message : String(err)
    }
    assert.match(threw, /not linked/, 'startServer resolves the key from secretKeyFile')

    // Negative control: without the file (and no env key) the key is not found.
    let msg = ''
    try {
      await startServer({ dataDir, env: {}, bootstrap: tn.bootstrap, logger: silent() })
    } catch (err) {
      msg = err instanceof Error ? err.message : String(err)
    }
    assert.match(msg, /no secret key found/, 'without secretKeyFile the key is not found')

    // run passes --secret-key-file through to startServer the same way.
    const msgs = []
    const logger = {
      log(_level, _event, fields) {
        msgs.push(String(fields && fields.message))
      }
    }
    const res = await runRun(
      { data: dataDir, secretKeyFile: keyFile },
      { env: {}, bootstrap: tn.bootstrap, signals: { on() {} }, logger }
    )
    assert.equal(res.code, EXIT_UNLINKED, 'run on an unlinked dir exits EXIT_UNLINKED')
    assert.ok(
      msgs.some((m) => /not linked/.test(m)),
      'run resolves the key from --secret-key-file (not "no secret key found")'
    )
  }

  // 1c. run builds its logger from the resolved config (PEERNOTES_LOG_LEVEL)
  {
    const dataDir = fs.mkdtempSync(path.join(tmpBase, 'loglevel-'))
    await initRun({ data: dataDir }, { env: { PEERNOTES_SECRET_KEY: keyHex }, logger: silent() })

    async function runCapture(env) {
      const lines = []
      const orig = console.log
      console.log = (...args) => {
        lines.push(args.join(' '))
      }
      try {
        return { res: await runRun({ data: dataDir }, { env, bootstrap: tn.bootstrap, signals: { on() {} } }), lines }
      } finally {
        console.log = orig
      }
    }
    const eventsOf = (lines) =>
      lines
        .map((l) => {
          try {
            return JSON.parse(l)
          } catch {
            return null
          }
        })
        .filter((e) => e && typeof e.event === 'string')

    // debug level: the run-start debug event passes the filter.
    const withDebug = await runCapture({ PEERNOTES_SECRET_KEY: keyHex, PEERNOTES_LOG_LEVEL: 'debug' })
    assert.equal(withDebug.res.code, EXIT_UNLINKED, 'unlinked dir exits EXIT_UNLINKED')
    assert.ok(
      eventsOf(withDebug.lines).some((e) => e.event === 'run-start' && e.level === 'debug'),
      'PEERNOTES_LOG_LEVEL=debug → the logger logs debug events'
    )

    // Default info: the same debug event is filtered out, errors still logged.
    const withDefault = await runCapture({ PEERNOTES_SECRET_KEY: keyHex })
    assert.equal(withDefault.res.code, EXIT_UNLINKED, 'unlinked dir exits EXIT_UNLINKED')
    const defEvents = eventsOf(withDefault.lines)
    assert.ok(!defEvents.some((e) => e.event === 'run-start'), 'default level filters debug events')
    assert.ok(
      defEvents.some((e) => e.event === 'fatal' && e.level === 'error'),
      'default level still logs errors'
    )
  }

  // 2. Relay end-to-end through startServer
  {
    const a = await makeDesktop(tn)
    const dataDir = fs.mkdtempSync(path.join(tmpBase, 'server-'))
    await linkServerDir(a, tn, dataDir)
    const updateState = path.join(tmpBase, 'update-state.json')
    fs.writeFileSync(
      updateState,
      JSON.stringify({ available: '0.9.0', last: { version: '0.1.0', result: 'ok', at: '2026-11-24T00:00:00Z' } })
    )
    const server = await startServer({
      dataDir,
      env: serverEnv({
        PEERNOTES_UPDATE_STATE: updateState,
        PEERNOTES_UPDATE_CHECK: '0',
        PEERNOTES_UPDATE_CHANNEL: 'beta'
      }),
      bootstrap: tn.bootstrap,
      logger: silent()
    })

    const status = await server.status()
    assert.equal(status.linked, true, 'server reports linked')
    assert.equal(status.version, nodeRequire('../package.json').version, 'installed package version')
    assert.equal(status.coreOpen, true)
    assert.equal(status.allSpacesLoaded, true)
    assert.deepEqual(status.updates, {
      channel: 'beta',
      auto: true,
      checks: false,
      window: '03:00-05:00',
      available: '0.9.0',
      last: { version: '0.1.0', result: 'ok', at: '2026-11-24T00:00:00Z' }
    })
    fs.writeFileSync(
      updateState,
      JSON.stringify({ available: null, last: { version: '0.9.0', result: 'failed', at: '2026-11-24T01:00:00Z' } })
    )
    assert.equal((await server.status()).updates.last.result, 'failed', 'status rereads updater state from disk')
    assert.ok(
      status.spaces.some((s) => s.name === 'Personal'),
      'server lists the Personal space'
    )

    const { noteId } = await writeNote(a, 'from A via server')
    await new Promise((r) => setTimeout(r, 3000)) // let S replicate before A closes

    const words = (await a.account.phraseGet()).words
    await a.close()
    assert.equal(a.opened, false, 'A closed')

    const b = new SpacesCore({
      storageDir: fs.mkdtempSync(path.join(tmpBase, 'b-')),
      bootstrap: tn.bootstrap,
      platform: 'android'
    })
    await b.open()
    await b.account.restore({ words, deviceName: 'B' })
    await waitFor(async () => (await b.account.status()).account.state === 'ready', 120000)
    await waitFor(async () => (await noteBody(b, noteId)) === 'from A via server', 60000)

    await b.close()
    await server.close()

    // 2b. Empty or missing mcp-token refuses to start (fail closed, C6).
    // init wrote a real token for the block above; break it and expect the
    // "token rotate" refusal, then put a token back and expect a normal start.
    const tokenFile = path.join(dataDir, 'mcp-token')
    assert.ok(fs.existsSync(tokenFile), 'init wrote an mcp-token file')

    fs.writeFileSync(tokenFile, '', 'utf8')
    let emptyTokenMsg = ''
    try {
      await startServer({ dataDir, env: serverEnv(), bootstrap: tn.bootstrap, logger: silent() })
    } catch (err) {
      emptyTokenMsg = err instanceof Error ? err.message : String(err)
    }
    assert.match(emptyTokenMsg, /token rotate/, 'an empty mcp-token file refuses to start')

    fs.rmSync(tokenFile, { force: true })
    let missingTokenMsg = ''
    try {
      await startServer({ dataDir, env: serverEnv(), bootstrap: tn.bootstrap, logger: silent() })
    } catch (err) {
      missingTokenMsg = err instanceof Error ? err.message : String(err)
    }
    assert.match(missingTokenMsg, /token rotate/, 'a missing mcp-token file refuses to start')

    fs.writeFileSync(tokenFile, crypto.randomBytes(32).toString('hex'), 'utf8')
    const afterRestore = await startServer({ dataDir, env: serverEnv(), bootstrap: tn.bootstrap, logger: silent() })
    assert.equal((await afterRestore.status()).linked, true, 'start succeeds again once a token file is back')
    await afterRestore.close()
  }

  // 3. Clean close and restart
  {
    const a = await makeDesktop(tn)
    const dataDir = fs.mkdtempSync(path.join(tmpBase, 'restart-'))
    await linkServerDir(a, tn, dataDir)
    await a.close()

    const s1 = await startServer({ dataDir, env: serverEnv(), bootstrap: tn.bootstrap, logger: silent() })
    await s1.close()
    const s2 = await startServer({ dataDir, env: serverEnv(), bootstrap: tn.bootstrap, logger: silent() })
    assert.equal((await s2.status()).linked, true, 'restart after clean close works')
    await s2.close()

    // 3b. C6: MCP port in use -> startServer rejects and closes the core it opened
    // (data dir lock released), so a second start succeeds once the port is free.
    const blocker = net.createServer()
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve))
    const busyPort = blocker.address().port
    const busyEnv = { PEERNOTES_SECRET_KEY: keyHex, PEERNOTES_MCP_PORT: String(busyPort) }
    let startErr = null
    try {
      await startServer({ dataDir, env: busyEnv, bootstrap: tn.bootstrap, logger: silent() })
    } catch (err) {
      startErr = err
    }
    assert.ok(startErr, 'startServer rejects when the MCP port is in use')
    assert.equal(startErr.code, 'EADDRINUSE', 'the EADDRINUSE error is surfaced')
    await new Promise((resolve) => blocker.close(resolve))
    const s3 = await startServer({ dataDir, env: busyEnv, bootstrap: tn.bootstrap, logger: silent() })
    assert.equal((await s3.status()).linked, true, 'a second start succeeds after freeing the port (core was closed)')
    await s3.close()
  }

  // 4. Lock: stale replaced, live pid refused
  {
    const lockFile = path.join(fs.mkdtempSync(path.join(tmpBase, 'lock-')), 'server.lock')

    const fresh = acquireLock(lockFile, process.pid)
    assert.equal(fresh.ok, true, 'fresh lock acquired')
    assert.ok(fs.existsSync(lockFile), 'lock file written')

    // Stale (dead pid) lock is replaced.
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 2_000_000_000, startedAt: Date.now() }))
    const stale = acquireLock(lockFile, process.pid)
    assert.equal(stale.ok, true, 'stale lock replaced')

    // A live, different pid is refused.
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'])
    await new Promise((r) => child.once('spawn', r))
    fs.writeFileSync(lockFile, JSON.stringify({ pid: child.pid, startedAt: Date.now() }))
    const held = acquireLock(lockFile, process.pid)
    assert.equal(held.ok, false, 'live lock refused')
    assert.match(held.reason, /already running/)
    child.kill()
  }

  // 5. SIGTERM (via injected signal handler) exits cleanly and releases the lock
  {
    const a = await makeDesktop(tn)
    const dataDir = fs.mkdtempSync(path.join(tmpBase, 'sigterm-'))
    await linkServerDir(a, tn, dataDir)
    await a.close()

    const handlers = {}
    const signals = {
      on: (name, fn) => {
        handlers[name] = fn
      }
    }
    const runPromise = runRun(
      { data: dataDir },
      { env: serverEnv(), bootstrap: tn.bootstrap, signals, logger: silent() }
    )
    await waitFor(() => typeof handlers.SIGTERM === 'function', 15000)
    assert.ok(fs.existsSync(path.join(dataDir, 'server.lock')), 'lock held while running')

    handlers.SIGTERM()
    const res = await runPromise
    assert.equal(res.code, 0, 'SIGTERM exits 0')
    assert.ok(!fs.existsSync(path.join(dataDir, 'server.lock')), 'lock released after SIGTERM')
  }

  // 5b. uncaughtException / unhandledRejection: log `fatal` (redacted), close, exit 1, handlers removed
  for (const eventName of ['uncaughtException', 'unhandledRejection']) {
    const a = await makeDesktop(tn)
    const dataDir = fs.mkdtempSync(path.join(tmpBase, 'fatal-'))
    await linkServerDir(a, tn, dataDir)
    await a.close()

    const handlers = {}
    const fatalEvents = {
      on: (name, fn) => {
        handlers[name] = fn
      },
      off: (name, fn) => {
        if (handlers[name] === fn) delete handlers[name]
      }
    }
    const signals = { on() {} }
    const events = []
    const logger = {
      log(level, event, fields) {
        events.push({ level, event, fields })
      }
    }
    const runPromise = runRun(
      { data: dataDir },
      { env: serverEnv(), bootstrap: tn.bootstrap, signals, fatalEvents, logger }
    )
    await waitFor(() => events.some((e) => e.event === 'ready'), 15000)
    assert.equal(typeof handlers.uncaughtException, 'function', 'uncaughtException handler installed')
    assert.equal(typeof handlers.unhandledRejection, 'function', 'unhandledRejection handler installed')

    handlers[eventName](new Error('boom ' + 'ab'.repeat(20)))
    const res = await runPromise
    assert.equal(res.code, 1, `${eventName} exits 1`)
    const fatal = events.find((e) => e.event === 'fatal')
    assert.ok(fatal && fatal.level === 'error', `${eventName} logs a fatal event`)
    assert.match(fatal.fields.message, /^boom/)
    assert.ok(!fs.existsSync(path.join(dataDir, 'server.lock')), `${eventName}: lock released`)
    assert.equal(Object.keys(handlers).length, 0, `${eventName}: handlers removed after exit`)
  }

  // 5c. Handlers are also removed on a normal SIGTERM shutdown
  {
    const a = await makeDesktop(tn)
    const dataDir = fs.mkdtempSync(path.join(tmpBase, 'fatal-clean-'))
    await linkServerDir(a, tn, dataDir)
    await a.close()
    const handlers = {}
    const sigs = {}
    const fatalEvents = {
      on: (name, fn) => {
        handlers[name] = fn
      },
      off: (name, fn) => {
        if (handlers[name] === fn) delete handlers[name]
      }
    }
    const runPromise = runRun(
      { data: dataDir },
      {
        env: serverEnv(),
        bootstrap: tn.bootstrap,
        signals: {
          on: (n, fn) => {
            sigs[n] = fn
          }
        },
        fatalEvents,
        logger: silent()
      }
    )
    await waitFor(() => typeof sigs.SIGTERM === 'function', 15000)
    assert.equal(Object.keys(handlers).length, 2, 'two fatal handlers while running')
    sigs.SIGTERM()
    assert.equal((await runPromise).code, 0)
    assert.equal(Object.keys(handlers).length, 0, 'fatal handlers removed on shutdown')
  }

  // 6. World-writable data dir is refused by run and startServer (POSIX only)
  if (process.platform === 'win32') {
    console.log('SKIP: world-writable data dir refusal (POSIX file modes are not enforced on Windows)')
  } else {
    for (const sub of ['', 'core']) {
      const dataDir = fs.mkdtempSync(path.join(tmpBase, 'worldw-'))
      const target = sub ? path.join(dataDir, sub) : dataDir
      if (sub) fs.mkdirSync(target, { mode: 0o700 })
      fs.chmodSync(target, 0o777)
      const msgs = []
      const logger = {
        log(_level, _event, fields) {
          msgs.push(String(fields && fields.message))
        }
      }
      const res = await runRun(
        { data: dataDir },
        { env: serverEnv(), bootstrap: tn.bootstrap, signals: { on() {} }, logger }
      )
      assert.equal(res.code, 1, `run exits 1 for world-writable ${sub || 'data dir'}`)
      assert.ok(
        msgs.some((m) => /world-writable.*refusing to start/.test(m)),
        'run logs the refusal'
      )
      assert.ok(!fs.existsSync(path.join(dataDir, 'server.lock')), 'lock never taken')
      if (!sub) assert.ok(!fs.existsSync(path.join(dataDir, 'core')), 'core never opened/created')

      let msg = ''
      try {
        await startServer({ dataDir, env: serverEnv(), bootstrap: tn.bootstrap, logger: silent() })
      } catch (err) {
        msg = err instanceof Error ? err.message : String(err)
      }
      assert.match(msg, /world-writable.*refusing to start/, 'startServer refuses')
      if (!sub) assert.ok(!fs.existsSync(path.join(dataDir, 'core')), 'startServer never opened the core')
    }
  }

  console.log('runtime tests passed')
  await tn.destroy()
}

await main().catch((err) => {
  console.error(err)
  process.exit(1)
})
