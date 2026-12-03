// `peernotes-server init [--name "Home server"] [--data DIR] [--force]`.
// Creates the data directory (0700) with
// server.json, secret.key, mcp-token and a SpacesCore device identity
// (platform 'server', encrypted with the secrets codec), then closes the
// core. Idempotent: an already-initialised directory is left untouched.
//
// The CLI layer (src/cli.ts) parses argv into InitArgs; this function does the
// work so tests can drive it without a child process.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { loadConfig } from '../config.ts'
import { createLogger } from '../log.ts'
import type { Logger } from '../log.ts'
import { assertDataDirSafe, defaultDataDir, paths } from '../paths.ts'
import { createSecretsCodec, resolveSecretKey } from '../secrets-codec.ts'
import type { SecretsCodec } from '../secrets-codec.ts'

const nodeRequire = createRequire(import.meta.url)

// @peernotes/core is CommonJS without type declarations; the shape used here
// is exercised end-to-end by test/init.test.mjs through a real SpacesCore.
interface SpacesCoreConstructor {
  new (opts: { storageDir: string; platform?: string; secretsCodec?: SecretsCodec | null; bootstrap?: string[] }): {
    open(): Promise<void>
    close(): Promise<void>
  }
}
const SpacesCore = (nodeRequire('@peernotes/core') as { SpacesCore: SpacesCoreConstructor }).SpacesCore

export interface InitArgs {
  /** Device name (--name); defaults to the config default "Home server". */
  name?: string
  /** Data directory (--data); defaults to PEERNOTES_DATA or ~/.peernotes-server. */
  data?: string
  /** --force: re-initialise a data directory that has server.json but no identity. */
  force?: boolean
  /** --secret-key-file: key file override (hex or raw 32 bytes). */
  secretKeyFile?: string
}

export interface InitContext {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
  logger?: Logger
}

export interface InitResult {
  /** Process exit code (0 on success, both for first init and re-runs). */
  code: number
  /** True when this run created the directory; false when it already existed. */
  created: boolean
  dataDir: string
}

const IS_WINDOWS = process.platform === 'win32'

// All files mode 0600. writeFileSync mode only applies to newly
// created files, so chmod afterwards to also fix pre-existing ones.
function writeFileRestricted(file: string, text: string): void {
  fs.writeFileSync(file, text, { mode: 0o600 })
  if (!IS_WINDOWS) fs.chmodSync(file, 0o600)
}

export async function run(args: InitArgs = {}, ctx: InitContext = {}): Promise<InitResult> {
  const env = ctx.env ?? process.env
  const logger = ctx.logger ?? createLogger({ level: 'info' })
  const dataDir =
    args.data ?? (env.PEERNOTES_DATA !== undefined && env.PEERNOTES_DATA !== '' ? env.PEERNOTES_DATA : defaultDataDir())
  const p = paths(dataDir)

  const name = args.name === undefined ? undefined : args.name.trim()
  if (name === '') throw new Error('device name must not be empty')

  logger.log('info', 'init-start', { dataDir })

  // 1. Data directory: create with mode 0700, refuse world-writable ones
  //    (spec "Server secrets encryption"; skipped on Windows).
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  assertDataDirSafe(dataDir)

  // 2. Idempotency: an initialised directory is never modified.
  if (fs.existsSync(p.config)) {
    if (!args.force) {
      // Print the current state, change nothing, exit 0. loadConfig validates
      // the existing file (spec scenario "Invalid config" → non-zero).
      const config = loadConfig({ dataDir, env: {} })
      logger.log('info', 'init-exists', { dataDir, deviceName: config.deviceName, initialised: true })
      return { code: 0, created: false, dataDir }
    }
    // --force is refused once the core holds an identity (it may hold spaces;
    // full detection is wired in a later task).
    if (fs.existsSync(path.join(p.core, 'secrets', 'identity.json'))) {
      throw new Error(
        `--force refused: "${dataDir}" already holds a device identity (it may hold spaces) — ` +
          'move or delete the data directory to start over'
      )
    }
    logger.log('warn', 'init-force', { dataDir })
  }
  if (!IS_WINDOWS && (fs.statSync(dataDir).mode & 0o777) !== 0o700) {
    fs.chmodSync(dataDir, 0o700)
  }

  // 3. Secret key: env → key file → <dataDir>/secret.key. Generate
  //    the key file only when no other source provides the key.
  let key = resolveSecretKey({ env, secretKeyFile: args.secretKeyFile, dataDir })
  if (key === null) {
    key = crypto.randomBytes(32) // 32 = crypto_secretbox_KEYBYTES
    writeFileRestricted(p.secretKey, key.toString('hex'))
  }

  // 4. Create the identity: open SpacesCore once (platform 'server', identity
  //    encrypted at rest), then close. bootstrap: [] keeps init off the
  //    network — identity creation is purely local. ensurePersonalSpace() is
  //    intentionally NOT called (the server must never create its own
  //    Personal space).
  const codec = createSecretsCodec(key)
  const core = new SpacesCore({ storageDir: p.core, platform: 'server', secretsCodec: codec, bootstrap: [] })
  try {
    await core.open()
  } catch (err) {
    // identity-store never overwrites an identity it cannot decrypt.
    if ((err as { code?: string }).code === 'KEYSTORE_UNAVAILABLE') {
      throw new Error('cannot decrypt identity — wrong secret key (nothing was changed)')
    }
    throw err
  } finally {
    await core.close()
  }
  if (!IS_WINDOWS) {
    // Directories 0700. core's mkdirp uses the umask default.
    for (const dir of [p.core, path.join(p.core, 'secrets')]) {
      if (fs.existsSync(dir)) fs.chmodSync(dir, 0o700)
    }
  }

  // 5. MCP token: 32 random bytes, hex (mode 0600, never logged or printed).
  writeFileRestricted(p.mcpToken, crypto.randomBytes(32).toString('hex'))

  // 6. server.json LAST: it marks the directory initialised, so a crash before
  //    this point is repaired by re-running init. env: {} — environment
  //    overrides apply at load time, they are not persisted into the file.
  const config = loadConfig({ dataDir, env: {} })
  if (name !== undefined) config.deviceName = name
  writeFileRestricted(p.config, JSON.stringify(config, null, 2) + '\n')

  logger.log('info', 'init-created', { dataDir, deviceName: config.deviceName })
  return { code: 0, created: true, dataDir }
}
