import { spawnSync } from 'node:child_process'
import path from 'node:path'

// Windows often resolves bash to the WSL launcher even without a working distro.
export function findBash() {
  const candidates = []
  if (process.platform === 'win32') {
    for (const base of [
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')
    ]) {
      if (base) candidates.push(path.join(base, 'Git', 'bin', 'bash.exe'))
    }
  }
  candidates.push('bash')
  for (const c of candidates) {
    const probe = spawnSync(c, ['-c', 'true'], { encoding: 'utf8' })
    if (!probe.error && probe.status === 0) return c
  }
  return null
}
