// Public keys that release updates must be signed with (Ed25519, hex). The apps
// and the server trust an update signed by any key in this list. Private keys
// are never committed: the secret is stored only as RELEASE_SIGNING_KEY in CI.
// To rotate, see docs/developers/releasing.md.
const RELEASE_PUBLIC_KEYS = ['3f4ac21a582d5f6db3721e2e5766793dc4a98d05ead543ad058ff49c86a6d53e']

module.exports = { RELEASE_PUBLIC_KEYS }
