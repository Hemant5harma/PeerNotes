'use strict'

// GitHub helpers: URL parsing, "is this repo private?" check, create-private-repo.
// The token is only ever sent in an Authorization header and never logged.

const { GitError } = require('./git')

const API = 'https://api.github.com'

// Accepts https://github.com/o/r(.git), git@github.com:o/r(.git), ssh://git@github.com/o/r(.git).
function parseGithubUrl(url) {
  if (typeof url !== 'string') return null
  let m = url.match(/^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i)
  if (!m) m = url.match(/^(?:ssh:\/\/)?git@github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i)
  return m ? { owner: m[1], repo: m[2] } : null
}

// True when an http(s) URL carries credentials (user[:pass]@). Such URLs are refused.
function hasEmbeddedCredentials(url) {
  return typeof url === 'string' && /^https?:\/\/[^/@\s]*@/i.test(url)
}

function headers(token) {
  const h = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'PeerNotes-Backup',
    'X-GitHub-Api-Version': '2022-11-28'
  }
  if (token) h.Authorization = 'Bearer ' + token
  return h
}

function timeoutSignal(ms) {
  return typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined
}

// Resolves 'private' | 'public' | 'unknown'. Throws GitError('NETWORK') if GitHub cannot be reached
// and GitError('AUTH') when the token is rejected. With no token a 404 is 'unknown' (private or missing).
async function checkRepoVisibility({ url, token, fetchImpl = globalThis.fetch }) {
  const gh = parseGithubUrl(url)
  if (!gh) return 'unknown'
  let res
  try {
    res = await fetchImpl(API + '/repos/' + encodeURIComponent(gh.owner) + '/' + encodeURIComponent(gh.repo), {
      headers: headers(token),
      signal: timeoutSignal(15000)
    })
  } catch {
    throw new GitError('NETWORK', 'Could not reach GitHub.')
  }
  if (res.status === 401 || res.status === 403) throw new GitError('AUTH', 'GitHub rejected the token.')
  if (res.status === 404) {
    if (token) throw new GitError('NOT_FOUND', 'Repository not found, or the token has no access to it.')
    return 'unknown'
  }
  if (!res.ok) throw new GitError('NETWORK', 'GitHub returned an unexpected response.')
  const body = await res.json()
  if (body && body.private === true) return 'private'
  if (body && body.private === false) return 'public'
  return 'unknown'
}

// Creates a private repo for the signed-in user. Returns the clone URL (no credentials).
async function createPrivateRepo({ name, token, fetchImpl = globalThis.fetch }) {
  let res
  try {
    res = await fetchImpl(API + '/user/repos', {
      method: 'POST',
      headers: { ...headers(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, private: true, description: 'PeerNotes backup', auto_init: false }),
      signal: timeoutSignal(20000)
    })
  } catch {
    throw new GitError('NETWORK', 'Could not reach GitHub.')
  }
  if (res.status === 401 || res.status === 403) throw new GitError('AUTH', 'GitHub rejected the token.')
  if (res.status === 422) throw new GitError('REJECTED', 'A repository with that name already exists.')
  if (!res.ok) throw new GitError('UNKNOWN', 'GitHub could not create the repository.')
  const body = await res.json()
  if (!body || body.private !== true || typeof body.clone_url !== 'string')
    throw new GitError('UNKNOWN', 'GitHub returned an unexpected response.')
  return body.clone_url
}

module.exports = { parseGithubUrl, hasEmbeddedCredentials, checkRepoVisibility, createPrivateRepo }
