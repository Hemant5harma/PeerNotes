import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface ServerPaths {
  dataDir: string
  /** Path to server.json configuration file */
  config: string
  /** Path to the core storage subdirectory */
  core: string
  /** Path to the MCP authorisation token file */
  mcpToken: string
  /** Path to the device secret key file */
  secretKey: string
  /** Path to the JSON-lines activity log */
  activityLog: string
  /** Path to the control socket / named pipe */
  controlSock: string
  /** Path to the server lock file */
  lock: string
}

export function defaultDataDir(): string {
  // Blank (empty or whitespace-only) counts as unset, like the other env overrides.
  const env = process.env.PEERNOTES_DATA
  if (env !== undefined && env.trim() !== '') return env.trim()
  return path.join(os.homedir(), '.peernotes-server')
}

export function paths(dataDir: string): ServerPaths {
  return {
    dataDir,
    config: path.join(dataDir, 'server.json'),
    core: path.join(dataDir, 'core'),
    mcpToken: path.join(dataDir, 'mcp-token'),
    secretKey: path.join(dataDir, 'secret.key'),
    activityLog: path.join(dataDir, 'activity.jsonl'),
    controlSock: path.join(dataDir, 'control.sock'),
    lock: path.join(dataDir, 'server.lock')
  }
}

/**
 * Refuse to use a data directory (or its `core` subdirectory) that is
 * world-writable (spec "Server secrets encryption"). Throws with a chmod hint.
 * No-op on Windows (no POSIX modes) and for paths that do not exist yet.
 */
export function assertDataDirSafe(dataDir: string): void {
  if (process.platform === 'win32') return
  for (const dir of [dataDir, path.join(dataDir, 'core')]) {
    let mode: number
    try {
      mode = fs.statSync(dir).mode & 0o777
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw err
    }
    if ((mode & 0o002) !== 0) {
      throw new Error(
        `data directory "${dir}" is world-writable (mode ${mode.toString(8)}) — refusing to start; ` +
          `run: chmod 700 "${dir}"`
      )
    }
  }
}
