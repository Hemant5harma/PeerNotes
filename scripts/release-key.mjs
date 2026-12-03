import { createRequire } from 'node:module'

// Resolve the crypto dependency from core; this script needs no new dependency.
const require = createRequire(new URL('../packages/core/package.json', import.meta.url))
const crypto = require('hypercore-crypto')
const { publicKey, secretKey } = crypto.keyPair()

try {
  console.log('PUBLIC (hex): ' + publicKey.toString('hex'))
  console.log('RELEASE_SIGNING_KEY (SECRET): ' + secretKey.toString('hex'))
} finally {
  secretKey.fill(0)
}
