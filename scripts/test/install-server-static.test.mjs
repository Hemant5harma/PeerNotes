// Static checks for scripts/install-server.sh.
// Runs on the dev machine (Windows with Git Bash is enough for `bash -n`).
// Skips shellcheck with a notice when it is not installed.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = path.join(ROOT, 'scripts', 'install-server.sh')
const source = fs.readFileSync(SCRIPT, 'utf8')
assert.match(source, /ExecStart=\/usr\/local\/bin\/peernotes-server update --auto/)
assert.match(source, /Type=oneshot\nUser=root\nEnvironmentFile=\/etc\/peernotes\/server.env/)
assert.match(source, /systemctl enable --now peernotes-update.timer/)
assert.match(source, /systemctl stop peernotes-update.timer peernotes-update.service/)
assert.match(source, /rm -f "\$UPDATE_SERVICE" "\$UPDATE_TIMER"/)
assert.ok(
  source.indexOf('if [[ "\\${1:-}" == update ]]') < source.indexOf('if command -v runuser'),
  'updater keeps root before ordinary commands drop privileges'
)
assert.match(source, /chown root:peernotes \/var\/lib\/peernotes-update\n {2}chmod 2750 \/var\/lib\/peernotes-update/)

function run(label, command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.error) {
    if (result.error.code === 'ENOENT') {
      return { missing: true }
    }
    console.error(`${label} spawn error: ${result.error.message}`)
    process.exit(1)
  }
  if (result.status !== 0) {
    console.error(`${label} failed with status ${result.status}`)
    if (result.stdout) console.error(result.stdout)
    if (result.stderr) console.error(result.stderr)
    process.exit(1)
  }
  return { ok: true }
}

// On Windows, `bash` on PATH is often the WSL launcher, which fails when no
// distro is installed. Prefer Git Bash there, and skip (with a notice) only when
// no working bash exists at all.
function findBash() {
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

const bashCmd = findBash()
if (bashCmd === null) {
  console.log('bash -n: no working bash found; skipping')
} else {
  run('bash -n', bashCmd, ['-n', SCRIPT])
  console.log('bash -n install-server.sh: OK')
  // Evaluate only function definitions; redirect all generated files to a
  // temporary fixture. No installation, service action or root access occurs.
  const definitions = source.replace(/main "\$@"\s*$/, '')
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'installer-units-'))
  try {
    const env = path.join(temp, 'server.env')
    const unit = path.join(temp, 'update.service')
    const timer = path.join(temp, 'update.timer')
    const program =
      definitions +
      '\nENV_FILE="$1"\nUPDATE_SERVICE="$2"\nUPDATE_TIMER="$3"\ncreate_update_defaults\ncreate_update_defaults\ngenerate_update_units\n'
    for (const [window, start, delay] of [
      ['03:00-05:00', '03:00', 7200],
      ['23:00-01:30', '23:00', 9000],
      ['"08:15-09:00"', '08:15', 2700]
    ]) {
      fs.writeFileSync(env, `PEERNOTES_UPDATE_WINDOW=${window}\nPEERNOTES_AUTO_UPDATE=0\n`)
      const result = spawnSync(bashCmd, ['-s', '--', ...[env, unit, timer].map((p) => p.replace(/\\/g, '/'))], {
        input: program,
        encoding: 'utf8'
      })
      assert.equal(result.status, 0, result.stderr)
      const envText = fs.readFileSync(env, 'utf8')
      assert.match(envText, /^PEERNOTES_AUTO_UPDATE=0$/m, 'existing choice preserved')
      assert.equal((envText.match(/^PEERNOTES_UPDATE_CHECK=1$/gm) || []).length, 1, 'defaults are idempotent')
      assert.match(envText, /^PEERNOTES_UPDATE_CHANNEL=stable$/m)
      assert.match(
        fs.readFileSync(unit, 'utf8'),
        /Type=oneshot\nUser=root\nEnvironmentFile=\/etc\/peernotes\/server.env/
      )
      const timerText = fs.readFileSync(timer, 'utf8')
      assert.ok(timerText.includes(`OnCalendar=*-*-* ${start}:00`))
      assert.ok(timerText.includes(`RandomizedDelaySec=${delay}s`))
      assert.match(timerText, /Persistent=true/)
    }
    for (const window of ['29:00-03:00', '03:00-03:00', 'bad']) {
      fs.writeFileSync(env, `PEERNOTES_UPDATE_WINDOW=${window}\n`)
      const result = spawnSync(bashCmd, ['-s', '--', ...[env, unit, timer].map((p) => p.replace(/\\/g, '/'))], {
        input: program,
        encoding: 'utf8'
      })
      assert.notEqual(result.status, 0, 'invalid window refused')
    }
    console.log('update units, quiet windows and preserved defaults: OK')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }

  // install_caddy with a stubbed download: the Caddyfile sends a loopback Host
  // (the MCP server rejects others) and the shared WORK_TMP survives the call.
  const caddyTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'installer-caddy-'))
  try {
    const p = (...parts) => path.join(caddyTemp, ...parts).replace(/\\/g, '/')
    fs.mkdirSync(path.join(caddyTemp, 'fixture'))
    fs.mkdirSync(path.join(caddyTemp, 'work'))
    fs.writeFileSync(path.join(caddyTemp, 'fixture', 'caddy'), '')
    const program =
      definitions +
      `
CADDY_DIR="${p('caddy')}"
CADDYFILE="${p('Caddyfile')}"
ARG_MCP_DOMAIN=notes.example.com
HAS_SYSTEMD=1
WORK_TMP="${p('work')}"
function info() { :; }
function detect_arch_caddy() { echo amd64; }
function download() {
  case "$2" in
    *.tar.gz) tar -czf "$2" -C "${p('fixture')}" caddy ;;
    *) echo "$(sha256sum "$tarball" | awk '{print $1}')  $filename" > "$2" ;;
  esac
}
install_caddy
[[ -n "$WORK_TMP" && -d "$WORK_TMP" ]] || { echo "WORK_TMP was removed by install_caddy" >&2; exit 1; }
`
    const result = spawnSync(bashCmd, ['-s'], { input: program, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(
      fs.readFileSync(path.join(caddyTemp, 'Caddyfile'), 'utf8'),
      'notes.example.com {\n    reverse_proxy 127.0.0.1:9876 {\n        header_up Host 127.0.0.1:9876\n    }\n}\n'
    )
    console.log('install_caddy keeps WORK_TMP and sends a loopback Host: OK')
  } finally {
    fs.rmSync(caddyTemp, { recursive: true, force: true })
  }
}

// A RETURN trap must not delete the shared work area: ensure_bundle still needs it.
assert.doesNotMatch(source, /trap [^\n]*cleanup_work_tmp[^\n]*RETURN/, 'RETURN trap removes WORK_TMP')

const shellcheck = spawnSync('shellcheck', ['-S', 'warning', SCRIPT], { encoding: 'utf8' })
if (shellcheck.error) {
  console.log('shellcheck: not installed; skipping')
} else if (shellcheck.status !== 0) {
  console.error('shellcheck failed')
  console.error(shellcheck.stdout || '')
  console.error(shellcheck.stderr || '')
  process.exit(1)
} else {
  console.log('shellcheck install-server.sh: OK')
}
