'use strict'

// Helpers for the Git backup tests: a local bare repo, a tiny Git smart-HTTP server
// (so isomorphic-git can be exercised with token auth, no network), and core fixtures.

const http = require('http')
const zlib = require('zlib')
const fs = require('fs')
const path = require('path')
const { spawn, spawnSync } = require('child_process')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')

function git(cwd, args, input) {
  const r = spawnSync('git', args, {
    cwd,
    input,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
  })
  if (r.status !== 0) throw new Error('git ' + args.join(' ') + ' failed: ' + r.stderr)
  return r.stdout
}

function initBare(dir) {
  fs.mkdirSync(dir, { recursive: true })
  git(dir, ['init', '--bare', '-q', '-b', 'main'])
  return dir
}

function pkt(s) {
  return Buffer.from(('0000' + (s.length + 4).toString(16)).slice(-4) + s)
}

// Smart HTTP in front of a bare repo. opts: { token } requires Basic auth with that password.
function gitHttpServer(bareDir, opts = {}) {
  const state = { down: false, requests: 0 }
  const server = http.createServer((req, res) => {
    state.requests++
    if (state.down) {
      res.writeHead(503)
      res.end()
      return
    }
    if (opts.token) {
      const h = req.headers.authorization || ''
      const pass = h.startsWith('Basic ')
        ? Buffer.from(h.slice(6), 'base64').toString().split(':').slice(1).join(':')
        : null
      if (pass !== opts.token) {
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="git"' })
        res.end()
        return
      }
    }
    const u = new URL(req.url, 'http://x')
    const env = { ...process.env, GIT_PROTOCOL: req.headers['git-protocol'] || '' }
    const isV2 = /version=2/.test(env.GIT_PROTOCOL)
    if (req.method === 'GET' && u.pathname.endsWith('/info/refs')) {
      const service = u.searchParams.get('service')
      if (service !== 'git-upload-pack' && service !== 'git-receive-pack') {
        res.writeHead(403)
        res.end()
        return
      }
      const child = spawn('git', [service.slice(4), '--stateless-rpc', '--advertise-refs', bareDir], { env })
      res.writeHead(200, { 'Content-Type': 'application/x-' + service + '-advertisement', 'Cache-Control': 'no-cache' })
      if (!isV2) {
        res.write(pkt('# service=' + service + '\n'))
        res.write('0000')
      }
      child.stdout.pipe(res)
      child.stderr.resume()
      return
    }
    const m = req.method === 'POST' && u.pathname.match(/\/(git-upload-pack|git-receive-pack)$/)
    if (m) {
      const service = m[1]
      const child = spawn('git', [service.slice(4), '--stateless-rpc', bareDir], { env })
      res.writeHead(200, { 'Content-Type': 'application/x-' + service + '-result', 'Cache-Control': 'no-cache' })
      child.stdout.pipe(res)
      child.stderr.resume()
      const body = req.headers['content-encoding'] === 'gzip' ? req.pipe(zlib.createGunzip()) : req
      body.pipe(child.stdin)
      return
    }
    res.writeHead(404)
    res.end()
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      resolve({
        url: 'http://127.0.0.1:' + port + '/repo.git',
        state,
        setDown(v) {
          state.down = v
        },
        close: () =>
          new Promise((r) => {
            server.closeAllConnections && server.closeAllConnections()
            server.close(() => r())
          })
      })
    })
  })
}

async function openCore(t, extra = {}) {
  const dir = await tmp(t)
  const core = new SpacesCore({ storageDir: dir, bootstrap: [], ...extra })
  await core.open()
  t.teardown(() => core.close())
  const personal = await core.ensurePersonalSpace({ seed: false })
  return { core, dir, personalId: personal.id }
}

function listTree(root) {
  const out = []
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '.git') continue
      const r = rel ? rel + '/' + e.name : e.name
      if (e.isDirectory()) walk(path.join(dir, e.name), r)
      else out.push(r)
    }
  }
  walk(root, '')
  return out.sort()
}

// Plain list of paths in a bare repo's branch tip.
function remoteFiles(bareDir, branch = 'main') {
  const out = git(bareDir, ['ls-tree', '-r', '-z', '--name-only', branch])
  return out.split('\0').filter(Boolean).sort()
}

function remoteBlobs(bareDir, branch = 'main') {
  const out = git(bareDir, ['ls-tree', '-r', '-z', branch])
  const map = {}
  for (const rec of out.split('\0').filter(Boolean)) {
    const tab = rec.indexOf('\t')
    map[rec.slice(tab + 1)] = rec.slice(0, tab).split(' ')[2]
  }
  return map
}

function commitCount(bareDir, branch = 'main') {
  return Number(git(bareDir, ['rev-list', '--count', branch]).trim())
}

async function waitFor(fn, ms = 30000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('waitFor timeout')
}

module.exports = {
  git,
  initBare,
  gitHttpServer,
  openCore,
  listTree,
  remoteFiles,
  remoteBlobs,
  commitCount,
  waitFor,
  tmp
}
