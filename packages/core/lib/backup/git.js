'use strict'

// Git engine adapter. One interface, two implementations:
//   IsoGit    isomorphic-git + its Node HTTP client (token mode, https remotes)
//   SystemGit child_process `git` (SSH mode; also any URL/path the system git understands)
// Node/Electron only. Errors are normalised to GitError with a small code set and a
// fixed message: raw tool output (which may contain URLs/credentials) is never kept.

const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

class GitError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'GitError'
    this.code = code // AUTH | NETWORK | NOT_FOUND | REJECTED | TOOL_MISSING | UNKNOWN
  }
}

const MESSAGES = {
  AUTH: 'Sign-in to the Git host failed. Check your token or SSH key.',
  NETWORK: 'Could not reach the Git host.',
  NOT_FOUND: 'Repository not found, or the token has no access to it.',
  REJECTED: 'The Git host rejected the push.',
  TOOL_MISSING: 'Git is not installed or not on PATH.',
  UNKNOWN: 'Git operation failed.'
}

function gitError(code) {
  return new GitError(code, MESSAGES[code] || MESSAGES.UNKNOWN)
}

function classifyText(text) {
  const t = String(text || '')
  if (
    /authentication failed|permission denied|could not read (username|password)|invalid credentials|publickey|403|401|terminal prompts disabled/i.test(
      t
    )
  )
    return 'AUTH'
  if (/repository not found|does not appear to be a git repository|not found|404/i.test(t)) return 'NOT_FOUND'
  if (/non-fast-forward|\[rejected\]|failed to push some refs|rejected|fetch first/i.test(t)) return 'REJECTED'
  if (
    /could not resolve|unable to access|connection|timed out|network|unreachable|ECONN|ENOTFOUND|EAI_AGAIN|early eof|unexpected disconnect|hung up|hang up|socket|reset|aborted|closed/i.test(
      t
    )
  )
    return 'NETWORK'
  return 'UNKNOWN'
}

function classifyIsoError(err) {
  if (err && err.code === 'HttpError' && err.data && err.data.statusCode) {
    const s = err.data.statusCode
    if (s === 401 || s === 403) return gitError('AUTH')
    if (s === 404) return gitError('NOT_FOUND')
    return gitError('NETWORK')
  }
  if (err && (err.code === 'PushRejectedError' || err.name === 'PushRejectedError')) return gitError('REJECTED')
  if (err && err.code === 'NotFoundError' && /remote/i.test(String(err.message))) return gitError('NOT_FOUND')
  return gitError(classifyText((err && (err.code || '')) + ' ' + (err && err.message)))
}

// ----------------------------------------------------------------------------
// isomorphic-git (lazy-required so bundlers/platforms that never use it do not load it)
// ----------------------------------------------------------------------------

class IsoGit {
  // auth: { username, password } | null — supplied only at call time via onAuth.
  constructor({ dir, url, branch = 'main', auth = null }) {
    this.dir = dir
    this.url = url
    this.branch = branch
    this.auth = auth
    this.kind = 'iso'
    this._git = null
    this._http = null
  }

  _load() {
    if (!this._git) {
      this._git = require('isomorphic-git')
      this._http = require('isomorphic-git/http/node')
    }
    return this._git
  }

  _onAuth() {
    const a = this.auth
    return a ? () => ({ username: a.username, password: a.password }) : undefined
  }

  async _wrap(fn) {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof GitError) throw err
      throw classifyIsoError(err)
    }
  }

  async available() {
    return true
  }

  async init() {
    const git = this._load()
    fs.mkdirSync(this.dir, { recursive: true })
    if (!fs.existsSync(path.join(this.dir, '.git'))) {
      await git.init({ fs, dir: this.dir, defaultBranch: this.branch })
    }
    await git.setConfig({ fs, dir: this.dir, path: 'remote.origin.url', value: this.url })
    await git.setConfig({
      fs,
      dir: this.dir,
      path: 'remote.origin.fetch',
      value: '+refs/heads/*:refs/remotes/origin/*'
    })
    await git.setConfig({ fs, dir: this.dir, path: 'core.autocrlf', value: 'false' })
  }

  async remoteHead() {
    const git = this._load()
    return this._wrap(async () => {
      const refs = await git.listServerRefs({
        http: this._http,
        url: this.url,
        onAuth: this._onAuth(),
        prefix: 'refs/heads/'
      })
      const hit = refs.find((r) => r.ref === 'refs/heads/' + this.branch)
      return hit ? hit.oid : null
    })
  }

  async fetch() {
    const git = this._load()
    return this._wrap(() =>
      git.fetch({
        fs,
        http: this._http,
        dir: this.dir,
        url: this.url,
        remote: 'origin',
        ref: this.branch,
        singleBranch: true,
        tags: false,
        onAuth: this._onAuth()
      })
    )
  }

  async trackingHead() {
    const git = this._load()
    try {
      return await git.resolveRef({ fs, dir: this.dir, ref: 'refs/remotes/origin/' + this.branch })
    } catch {
      return null
    }
  }

  async localHead() {
    const git = this._load()
    try {
      return await git.resolveRef({ fs, dir: this.dir, ref: 'refs/heads/' + this.branch })
    } catch {
      return null
    }
  }

  async isAncestor(ancestor, descendant) {
    const git = this._load()
    if (ancestor === descendant) return true
    try {
      return await git.isDescendent({ fs, dir: this.dir, oid: descendant, ancestor, depth: -1 })
    } catch {
      return false
    }
  }

  // Point the local branch at oid and make the working tree match it.
  async resetTo(oid) {
    const git = this._load()
    await git.writeRef({ fs, dir: this.dir, ref: 'refs/heads/' + this.branch, value: oid, force: true })
    await git.writeRef({
      fs,
      dir: this.dir,
      ref: 'HEAD',
      value: 'refs/heads/' + this.branch,
      symbolic: true,
      force: true
    })
    await git.checkout({ fs, dir: this.dir, ref: this.branch, force: true, noUpdateHead: true })
  }

  async readFileAt(oid, filepath) {
    const git = this._load()
    try {
      const { blob } = await git.readBlob({ fs, dir: this.dir, oid, filepath })
      return Buffer.from(blob)
    } catch {
      return null
    }
  }

  async listTracked() {
    const git = this._load()
    return git.listFiles({ fs, dir: this.dir })
  }

  async stage({ add = [], remove = [] }) {
    const git = this._load()
    // removes first: on case-insensitive filesystems a rename like a.md -> A.md must not undo the add
    for (const p of remove) await git.remove({ fs, dir: this.dir, filepath: p })
    for (const p of add) await git.add({ fs, dir: this.dir, filepath: p })
  }

  async commit({ message, author }) {
    const git = this._load()
    return git.commit({
      fs,
      dir: this.dir,
      message,
      ref: this.branch,
      author: { name: author.name, email: author.email }
    })
  }

  async push() {
    const git = this._load()
    return this._wrap(async () => {
      const res = await git.push({
        fs,
        http: this._http,
        dir: this.dir,
        url: this.url,
        remote: 'origin',
        ref: this.branch,
        remoteRef: this.branch,
        force: false,
        onAuth: this._onAuth()
      })
      if (res && res.ok === false) throw gitError('REJECTED')
      return res
    })
  }

  // Clone into this.dir (must be empty / non-existent). branch may be null for the default branch.
  async clone({ depth = 1 } = {}) {
    const git = this._load()
    fs.mkdirSync(this.dir, { recursive: true })
    return this._wrap(() =>
      git.clone({
        fs,
        http: this._http,
        dir: this.dir,
        url: this.url,
        ref: this.branch || undefined,
        singleBranch: true,
        depth,
        tags: false,
        onAuth: this._onAuth()
      })
    )
  }
}

// ----------------------------------------------------------------------------
// system git
// ----------------------------------------------------------------------------

function runGit(args, { cwd, input, env, gitBin = 'git' } = {}) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(gitBin, args, {
        cwd,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes',
          LC_ALL: 'C',
          ...(env || {})
        },
        windowsHide: true
      })
    } catch (err) {
      reject(err.code === 'ENOENT' ? gitError('TOOL_MISSING') : gitError('UNKNOWN'))
      return
    }
    const out = []
    const errOut = []
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => errOut.push(d))
    child.on('error', (err) => reject(err.code === 'ENOENT' ? gitError('TOOL_MISSING') : gitError('UNKNOWN')))
    child.on('close', (code) => {
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(errOut).toString('utf8') })
    })
    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}

class SystemGit {
  constructor({ dir, url, branch = 'main', gitBin = 'git' }) {
    this.dir = dir
    this.url = url
    this.branch = branch
    this.gitBin = gitBin
    this.kind = 'system'
  }

  async _run(args, opts = {}) {
    return runGit(
      [
        '-c',
        'core.quotepath=off',
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.longpaths=true',
        '-c',
        'gc.auto=0',
        ...args
      ],
      { cwd: this.dir, gitBin: this.gitBin, ...opts }
    )
  }

  async _ok(args, opts) {
    const r = await this._run(args, opts)
    if (r.code !== 0) throw gitError(classifyText(r.stderr))
    return r
  }

  async available() {
    try {
      const r = await runGit(['--version'], { gitBin: this.gitBin })
      return r.code === 0
    } catch {
      return false
    }
  }

  async init() {
    fs.mkdirSync(this.dir, { recursive: true })
    if (!fs.existsSync(path.join(this.dir, '.git'))) {
      await this._ok(['init', '-q', '-b', this.branch])
    }
    const has = await this._run(['remote', 'get-url', 'origin'])
    if (has.code === 0) await this._ok(['remote', 'set-url', '--', 'origin', this.url])
    else await this._ok(['remote', 'add', '--', 'origin', this.url])
  }

  async remoteHead() {
    const r = await this._ok(['ls-remote', '--heads', 'origin', 'refs/heads/' + this.branch])
    const line = r.stdout
      .toString('utf8')
      .split('\n')
      .find((l) => l.trim())
    return line ? line.split(/\s+/)[0] : null
  }

  async fetch() {
    await this._ok(['fetch', '-q', 'origin', '+refs/heads/' + this.branch + ':refs/remotes/origin/' + this.branch])
  }

  async _rev(ref) {
    const r = await this._run(['rev-parse', '--verify', '-q', ref])
    return r.code === 0 ? r.stdout.toString('utf8').trim() : null
  }

  trackingHead() {
    return this._rev('refs/remotes/origin/' + this.branch)
  }
  localHead() {
    return this._rev('refs/heads/' + this.branch)
  }

  async isAncestor(ancestor, descendant) {
    if (ancestor === descendant) return true
    const r = await this._run(['merge-base', '--is-ancestor', ancestor, descendant])
    return r.code === 0
  }

  async resetTo(oid) {
    await this._ok(['update-ref', 'refs/heads/' + this.branch, oid])
    await this._ok(['symbolic-ref', 'HEAD', 'refs/heads/' + this.branch])
    await this._ok(['reset', '-q', '--hard', oid])
  }

  async readFileAt(oid, filepath) {
    const r = await this._run(['show', oid + ':' + filepath])
    return r.code === 0 ? r.stdout : null
  }

  async listTracked() {
    const r = await this._ok(['ls-files', '-z'])
    return r.stdout.toString('utf8').split('\0').filter(Boolean)
  }

  async stage({ add = [], remove = [] }) {
    const nul = (list) => Buffer.from(list.join('\0') + '\0', 'utf8')
    if (remove.length)
      await this._ok(['rm', '-q', '--cached', '--ignore-unmatch', '--pathspec-from-file=-', '--pathspec-file-nul'], {
        input: nul(remove)
      })
    if (add.length) await this._ok(['add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: nul(add) })
  }

  async commit({ message, author }) {
    await this._ok(
      [
        '-c',
        'user.name=' + author.name,
        '-c',
        'user.email=' + author.email,
        'commit',
        '-q',
        '--allow-empty',
        '-F',
        '-'
      ],
      { input: Buffer.from(message, 'utf8') }
    )
    return this._rev('HEAD')
  }

  async push() {
    await this._ok(['push', '-q', 'origin', 'refs/heads/' + this.branch + ':refs/heads/' + this.branch])
  }

  async clone({ depth = 1 } = {}) {
    fs.mkdirSync(path.dirname(this.dir), { recursive: true })
    const args = ['clone', '-q']
    if (depth) args.push('--depth', String(depth), '--no-local')
    if (this.branch) args.push('--branch', this.branch)
    args.push('--', this.url, this.dir)
    const r = await runGit(args, { gitBin: this.gitBin, cwd: path.dirname(this.dir) })
    if (r.code !== 0) throw gitError(classifyText(r.stderr))
  }
}

// auth: { kind: 'token', token } | { kind: 'ssh' }; url must not embed credentials.
function createGit({ dir, url, branch, auth, gitBin }) {
  if (auth && auth.kind === 'token') {
    return new IsoGit({ dir, url, branch, auth: { username: 'x-access-token', password: auth.token } })
  }
  return new SystemGit({ dir, url, branch, gitBin })
}

module.exports = { GitError, IsoGit, SystemGit, createGit, runGit, classifyText }
