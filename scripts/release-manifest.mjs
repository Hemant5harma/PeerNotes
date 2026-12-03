// Node 24, no additional dependencies. Expected x64 artifacts (exact names):
// PeerNotes-${version}-x64.exe, PeerNotes-${version}-x86_64.AppImage,
// peernotes_${version}_amd64.deb, peernotes-${version}-x86_64.pacman,
// PeerNotes-${version}.apk, peernotes-server-${version}.tar.gz.
// Other files (electron-builder metadata, blockmaps, checksums) are not signed
// artifacts. Every platform must be present before a release can be advertised.
// Usage: node scripts/release-manifest.mjs --dir <artifacts> --version <version>
//   --base-url <https://github.com/Hemant5harma/PeerNotes/releases/download/vX>
//   --out <output> [--stable-feed <stable.json>] [--beta-feed <beta.json>]
// The signature must verify against packages/core/lib/release-keys.js, or nothing
// is written: a secret that does not match would publish feeds no install trusts.
// --trusted-key <hex> replaces that list; it exists for tests only.
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import updates from '../packages/core/lib/updates.js'
import constants from '../packages/core/lib/constants.js'
import releaseKeys from '../packages/core/lib/release-keys.js'

const { parseVersion, compareVersions, signManifest, verifyManifest, sha256File } = updates
const { SCHEMA_VERSION } = constants

async function feedVersion(file) {
  if (!file) return null
  try {
    const { version } = JSON.parse(await readFile(file, 'utf8'))
    parseVersion(version)
    return version
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error(`Cannot read current feed: ${file}`, { cause: error })
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      ...Object.fromEntries(
        ['dir', 'version', 'base-url', 'out', 'stable-feed', 'beta-feed'].map((name) => [name, { type: 'string' }])
      ),
      'trusted-key': { type: 'string', multiple: true }
    }
  })
  for (const name of ['dir', 'version', 'base-url', 'out']) {
    if (!values[name]) throw new Error(`Missing required option --${name}`)
  }
  const secret = process.env.RELEASE_SIGNING_KEY
  if (!secret) throw new Error('RELEASE_SIGNING_KEY is required to sign a release')
  if (!/^[0-9a-f]{128}$/i.test(secret)) throw new Error('RELEASE_SIGNING_KEY must be a 64-byte hex secret key')
  const version = values.version
  const channel = parseVersion(version).beta === null ? 'stable' : 'beta'
  const baseUrl = values['base-url'].replace(/\/$/, '')
  const expectedBase = `https://github.com/Hemant5harma/PeerNotes/releases/download/v${version}`
  if (baseUrl !== expectedBase) throw new Error(`--base-url must be ${expectedBase}`)

  const stable = await feedVersion(values['stable-feed'])
  const beta = await feedVersion(values['beta-feed'])
  const current = channel === 'stable' ? stable : beta
  if (current && compareVersions(version, current) < 0) {
    throw new Error(`Refusing to move the ${channel} feed backwards from ${current} to ${version}`)
  }
  const names = [
    ['win-x64-nsis', `PeerNotes-${version}-x64.exe`],
    ['linux-x64-appimage', `PeerNotes-${version}-x86_64.AppImage`],
    ['linux-x64-deb', `peernotes_${version}_amd64.deb`],
    ['linux-x64-pacman', `peernotes-${version}-x86_64.pacman`],
    ['android-apk', `PeerNotes-${version}.apk`],
    ['server-tar', `peernotes-server-${version}.tar.gz`]
  ]
  const artifacts = []
  for (const [platform, file] of names) {
    const source = path.join(values.dir, file)
    const info = await stat(source).catch(() => {
      throw new Error(`Missing release artifact: ${file}`)
    })
    if (!info.isFile()) throw new Error(`Release artifact is not a file: ${file}`)
    artifacts.push({ platform, file, url: `${baseUrl}/${file}`, size: info.size, sha256: await sha256File(source) })
  }
  const manifest = {
    v: 1,
    version,
    channel,
    date: new Date().toISOString(),
    notes: `https://github.com/Hemant5harma/PeerNotes/releases/tag/v${version}`,
    minSchema: SCHEMA_VERSION,
    artifacts
  }
  const json = JSON.stringify(manifest, null, 2) + '\n'
  const signature = signManifest(manifest, secret)
  try {
    verifyManifest(json, signature, values['trusted-key'] ?? releaseKeys.RELEASE_PUBLIC_KEYS)
  } catch {
    throw new Error('RELEASE_SIGNING_KEY does not match any public key in packages/core/lib/release-keys.js')
  }
  const outputs = ['manifest.json', `${channel}.json`]
  if (channel === 'stable' && (!beta || compareVersions(version, beta) > 0)) outputs.push('beta.json')
  await mkdir(values.out, { recursive: true })
  for (const name of outputs) {
    await writeFile(path.join(values.out, name), json)
    await writeFile(path.join(values.out, `${name}.sig`), signature)
  }
  console.log(`Signed ${version}: ${artifacts.length} artifacts; wrote ${outputs.join(', ')}`)
}

main().catch((error) => {
  // Never include argument values, environment contents or crypto diagnostics.
  console.error(`Release manifest: ${error.message}`)
  process.exitCode = 1
})
