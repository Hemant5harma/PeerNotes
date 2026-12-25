const crypto = require('node:crypto')
const http = require('node:http')

// The one-shot listener is active only during a user-initiated sign-in.
// No application protocol, renderer, logs or web content receive the callback.
async function listen(state, signal, openExternal) {
  signal.throwIfAborted()
  const server = http.createServer({ requestTimeout: 5000, headersTimeout: 5000 })
  server.maxConnections = 8
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const host = '127.0.0.1:' + server.address().port
  const redirectUri = 'http://' + host + '/auth/callback'
  let pending
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', close)
    clearTimeout(timer)
    server.close()
    server.closeIdleConnections()
    pending?.reject(new Error('Sign-in closed.'))
    pending = undefined
  }
  const timer = setTimeout(close, 5 * 60 * 1000)
  signal.addEventListener('abort', close, { once: true })
  if (signal.aborted) close()
  server.on('error', close)
  server.on('request', (req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'none'")
    res.setHeader('Connection', 'close')
    const reject = () => res.writeHead(400).end('Invalid sign-in request.')
    if (
      !pending ||
      req.method !== 'GET' ||
      req.headers.host !== host ||
      req.headers.origin ||
      !req.url.startsWith('/auth/callback?') ||
      req.url.includes('#')
    )
      return reject()
    const callback = new URL(req.url, redirectUri)
    const query = callback.searchParams
    if (
      query.get('state') !== state ||
      [...query.keys()].some((key) => query.getAll(key).length !== 1) ||
      !!query.get('code') === !!query.get('error')
    )
      return reject()
    const { resolve } = pending
    pending = undefined
    res.end('Return to PeerNotes to finish signing in. You can close this tab.')
    resolve(callback.href)
    close()
  })
  return {
    redirectUri,
    close,
    open(url) {
      return new Promise((resolve, reject) => {
        const target = new URL(url)
        if (
          closed ||
          pending ||
          target.origin !== 'https://auth.openai.com' ||
          target.pathname !== '/api/accounts/authorize' ||
          target.username ||
          target.password ||
          target.searchParams.get('redirect_uri') !== redirectUri ||
          target.searchParams.get('state') !== state
        ) {
          throw new Error('Invalid sign-in address.')
        }
        pending = { resolve, reject }
        Promise.resolve()
          .then(() => {
            if (!closed) return openExternal(target.href)
          })
          .catch(close)
      })
    }
  }
}

function chatGPTPlatform({ openExternal, fetch, read, write }) {
  return {
    fetch,
    read,
    write,
    listen: (state, signal) => listen(state, signal, openExternal),
    random: async () => crypto.randomBytes(32).toString('base64url'),
    sha256: async (value) => crypto.createHash('sha256').update(value).digest('base64url'),
    verify: async (data, signature, n, e) => {
      const key = crypto.createPublicKey({ key: { kty: 'RSA', n, e }, format: 'jwk' })
      return crypto.verify('RSA-SHA256', Buffer.from(data, 'ascii'), key, Buffer.from(signature, 'base64url'))
    }
  }
}

module.exports = { chatGPTPlatform }
