import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { run as initRun } from '../src/commands/init.ts'
import { run as linkRun, exitCodeForOpenError } from '../src/commands/link.ts'

const nodeRequire = createRequire(import.meta.url)
const SpacesCore = nodeRequire('@peernotes/core').SpacesCore
const createTestnet = nodeRequire('hyperdht/testnet')

const silent = () => ({ log() {} })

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

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'server-link-test-'))
const keyHex = crypto.randomBytes(32).toString('hex')

async function newDataDir() {
  return fs.mkdtempSync(path.join(tmpBase, 'server-'))
}

// Create a desktop core A with a Personal space and one shared space.
async function makeDesktop(tn) {
  const a = new SpacesCore({
    storageDir: fs.mkdtempSync(path.join(tmpBase, 'desktop-')),
    bootstrap: tn.bootstrap,
    platform: 'windows'
  })
  await a.open()
  await a.ensurePersonalSpace()
  await a.createSharedSpace('Shared')
  return a
}

async function main() {
  const tn = await createTestnet(3)
  const a = await makeDesktop(tn)
  try {
    const requests = []
    a.on('event', (n, d) => {
      if (n === 'link.request') requests.push(d)
    })

    // --- Scenario: approved link lists Personal + shared spaces ---
    {
      const dataDir = await newDataDir()
      await initRun({ data: dataDir }, { env: { PEERNOTES_SECRET_KEY: keyHex }, logger: silent() })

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

      assert.equal(res.code, 0, 'approved link exits 0')
      const names = res.spaces ?? []
      assert.ok(
        names.some((n) => n === 'Shared'),
        'server lists the shared space'
      )
      assert.ok(names.length >= 2, 'server lists Personal + shared spaces (got ' + names.join(', ') + ')')
    }

    // --- Scenario: denied link exits 3 and the dir stays fresh for a retry ---
    {
      const dataDir = await newDataDir()
      await initRun({ data: dataDir }, { env: { PEERNOTES_SECRET_KEY: keyHex }, logger: silent() })

      const lnk = await a.accountLinkCreate()
      const denied = guard(
        linkRun(
          { code: lnk.code, data: dataDir },
          { env: { PEERNOTES_SECRET_KEY: keyHex }, bootstrap: tn.bootstrap, logger: silent() }
        )
      )
      await waitFor(() => requests.length > 0, 60000)
      await a.linkRespond({ linkId: lnk.linkId, requestId: requests.shift().requestId, allow: false })
      const deniedRes = await denied
      assert.equal(deniedRes.code, 3, 'denied link exits 3')

      // Retry with a fresh code on the SAME (still-fresh) data dir.
      const lnk2 = await a.accountLinkCreate()
      const retry = guard(
        linkRun(
          { code: lnk2.code, data: dataDir },
          { env: { PEERNOTES_SECRET_KEY: keyHex }, bootstrap: tn.bootstrap, logger: silent() }
        )
      )
      await waitFor(() => requests.length > 0, 60000)
      await a.linkRespond({ linkId: lnk2.linkId, requestId: requests.shift().requestId, allow: true })
      const retryRes = await retry
      assert.equal(retryRes.code, 0, 'retry after denial exits 0')
    }

    // --- Scenario: not-fresh (already linked) exits 5 ---
    {
      // Reuse the dir from the first (approved) scenario by linking it again.
      const dataDir = await newDataDir()
      await initRun({ data: dataDir }, { env: { PEERNOTES_SECRET_KEY: keyHex }, logger: silent() })
      const lnk = await a.accountLinkCreate()
      const joined = guard(
        linkRun(
          { code: lnk.code, data: dataDir },
          { env: { PEERNOTES_SECRET_KEY: keyHex }, bootstrap: tn.bootstrap, logger: silent() }
        )
      )
      await waitFor(() => requests.length > 0, 60000)
      await a.linkRespond({ linkId: lnk.linkId, requestId: requests.shift().requestId, allow: true })
      await joined

      const lnk2 = await a.accountLinkCreate()
      const again = await linkRun(
        { code: lnk2.code, data: dataDir },
        { env: { PEERNOTES_SECRET_KEY: keyHex }, bootstrap: tn.bootstrap, logger: silent() }
      )
      assert.equal(again.code, 5, 'linking an already-linked dir exits 5 (not fresh)')
    }

    // --- Scenario: malformed code exits 2 ---
    {
      const dataDir = await newDataDir()
      await initRun({ data: dataDir }, { env: { PEERNOTES_SECRET_KEY: keyHex }, logger: silent() })
      const res = await linkRun(
        { code: 'not-a-code', data: dataDir },
        { env: { PEERNOTES_SECRET_KEY: keyHex }, bootstrap: tn.bootstrap, logger: silent() }
      )
      assert.equal(res.code, 2, 'malformed code exits 2')
    }

    // --- C5: exit-code mapping for core.open failures (pure) ---
    {
      assert.equal(exitCodeForOpenError({ code: 'KEYSTORE_UNAVAILABLE' }), 2, 'unreadable keystore is bad input')
      assert.equal(exitCodeForOpenError({ code: 'NOT_FRESH' }), 5)
      assert.equal(exitCodeForOpenError({ code: 'JOIN_DENIED' }), 3)
      assert.equal(exitCodeForOpenError(new Error('lock held')), 1, 'unknown open failure is a plain failure')
      assert.equal(exitCodeForOpenError(undefined), 1)
    }

    // --- C5: Ctrl-C (AbortSignal) stops link at every stage ---
    {
      const env = { PEERNOTES_SECRET_KEY: keyHex }

      // before anything starts
      const pre = new AbortController()
      pre.abort()
      const dir0 = await newDataDir()
      await initRun({ data: dir0 }, { env, logger: silent() })
      const r0 = await linkRun(
        { code: '12345678', data: dir0 },
        { env, bootstrap: tn.bootstrap, logger: silent(), signal: pre.signal }
      )
      assert.equal(r0.code, 130, 'pre-aborted link exits 130')

      // while waiting for approval (no one approves)
      const dir1 = await newDataDir()
      await initRun({ data: dir1 }, { env, logger: silent() })
      const lnk1 = await a.accountLinkCreate()
      const ac1 = new AbortController()
      const t1 = Date.now()
      const waiting = guard(
        linkRun({ code: lnk1.code, data: dir1 }, { env, bootstrap: tn.bootstrap, logger: silent(), signal: ac1.signal })
      )
      await waitFor(() => requests.length > 0, 60000) // the request reached the other device: link is waiting for approval
      requests.shift()
      ac1.abort()
      const r1 = await waiting
      assert.equal(r1.code, 130, 'abort while waiting for approval exits 130')
      assert.ok(Date.now() - t1 < 30000, 'abort is prompt')

      // after approval, during the "spaces settle" polling loop
      const dir2 = await newDataDir()
      await initRun({ data: dir2 }, { env, logger: silent() })
      const lnk2 = await a.accountLinkCreate()
      const ac2 = new AbortController()
      const polling = guard(
        linkRun({ code: lnk2.code, data: dir2 }, { env, bootstrap: tn.bootstrap, logger: silent(), signal: ac2.signal })
      )
      await waitFor(() => requests.length > 0, 60000)
      await a.linkRespond({ linkId: lnk2.linkId, requestId: requests.shift().requestId, allow: true })
      await new Promise((r) => setTimeout(r, 1500))
      const t2 = Date.now()
      ac2.abort()
      const r2 = await polling
      assert.equal(r2.code, 130, 'abort during the settle loop exits 130')
      assert.ok(Date.now() - t2 < 5000, 'abort during the settle loop does not wait for the 10 s stability window')
    }

    console.log('link tests passed')
  } finally {
    await a.close()
    await tn.destroy()
  }
}

await main()
