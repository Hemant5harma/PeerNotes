// Global import overrides for bare-pack (--imports). Maps Node-only builtins
// that the core's JS deps reference to local Bare-safe stubs. Resolved to
// file URLs at build time so they are portable across machines.

const path = require('path')
const { pathToFileURL } = require('url')

module.exports = {
  worker_threads: pathToFileURL(path.join(__dirname, 'stubs', 'worker_threads.js')).href,
  'node:crypto': pathToFileURL(path.join(__dirname, 'stubs', 'node_crypto.js')).href
}
