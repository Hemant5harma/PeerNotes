// Single-instance lock for the server data directory (pid + start time).
// Shared by `run` and `logout`; kept apart from run.ts so `logout` does not load the runtime.
import fs from 'node:fs'

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function acquireLock(lockFile: string, pid: number): { ok: true } | { ok: false; reason: string } {
  if (fs.existsSync(lockFile)) {
    let held = false
    try {
      const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'))
      if (isPidAlive(lock.pid) && lock.pid !== pid) held = true
    } catch {
      held = false
    }
    if (held) return { ok: false, reason: 'another instance is already running' }
    try {
      fs.rmSync(lockFile, { force: true })
    } catch {
      /* overwritten just below */
    }
  }
  fs.writeFileSync(lockFile, JSON.stringify({ pid, startedAt: Date.now() }))
  return { ok: true }
}
