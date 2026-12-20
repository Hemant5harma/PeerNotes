// Static checks for scripts/install-server.sh.
// Runs on the dev machine (Windows with Git Bash is enough for `bash -n`).
// Skips shellcheck with a notice when it is not installed.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'
import test from 'node:test'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = path.join(ROOT, 'scripts', 'install-server.sh')
const source = fs.readFileSync(SCRIPT, 'utf8')
const definitions = source.replace(/main "\$@"\s*$/, '')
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
    fs.mkdirSync(path.join(caddyTemp, 'fixture'))
    fs.mkdirSync(path.join(caddyTemp, 'work'))
    fs.writeFileSync(path.join(caddyTemp, 'fixture', 'caddy'), '')
    const program =
      definitions +
      `
CADDY_DIR=./caddy
CADDYFILE=./Caddyfile
ARG_MCP_DOMAIN=notes.example.com
HAS_SYSTEMD=1
WORK_TMP=./work
function info() { :; }
function detect_arch_caddy() { echo amd64; }
function download() {
  case "$2" in
    *.tar.gz) tar -czf "$2" -C fixture caddy ;;
    *) echo "$(sha256sum "$tarball" | awk '{print $1}')  $filename" > "$2" ;;
  esac
}
install_caddy
[[ -n "$WORK_TMP" && -d "$WORK_TMP" ]] || { echo "WORK_TMP was removed by install_caddy" >&2; exit 1; }
`
    const result = spawnSync(bashCmd, ['-s'], { cwd: caddyTemp, input: program, encoding: 'utf8' })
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

function runInstallUntilBundle(args, releaseUrl = '', serverTag = false) {
  return spawnSync(bashCmd, ['-s', '--', '--version', '9.9.9', '--use-system-node', ...args], {
    encoding: 'utf8',
    env: { ...process.env, PEERNOTES_VERSION: '8.8.8', PEERNOTES_RELEASE_URL: releaseUrl },
    input:
      definitions +
      `
function need_root() { :; }
function ensure_base_tools() { :; }
function validate_system_node() { :; }
function download() { printf 'request=%s\\n' "$1" >&2; }
function url_exists() { ${serverTag}; }
function verify_bundle() { :; }
function install_app() { printf '%s\\n' "\${1#"$WORK_TMP"/}"; exit 0; }
main "$@"
`
  })
}

test('server bundle requests use --version unless the release URL is overridden', { skip: !bashCmd }, () => {
  const base = 'https://github.com/Hemant5harma/PeerNotes/releases/download'
  for (const [override, expected, serverTag] of [
    ['', `${base}/v9.9.9`, false],
    ['', `${base}/server-v9.9.9`, true],
    ['https://mirror.example/', 'https://mirror.example', true]
  ]) {
    const result = runInstallUntilBundle([], override, serverTag)
    assert.equal(result.status, 0, result.error?.message ?? result.stderr)
    const url = `${expected}/peernotes-server-9.9.9.tar.gz`
    assert.deepEqual(
      result.stderr
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.startsWith('request=')),
      [`request=${url}`, `request=${url}.sha256`]
    )
  }
})

for (const args of [[], ['--from', 'https://mirror.example/bundle.tar.gz']]) {
  test(
    `remote bundle progress stays off stdout (${args.length ? '--from' : 'release URL'})`,
    { skip: !bashCmd },
    () => {
      const result = runInstallUntilBundle(args)
      assert.equal(result.status, 0, result.error?.message ?? result.stderr)
      assert.equal(result.stdout.trim(), 'peernotes-server-9.9.9.tar.gz')
      assert.match(result.stderr, /^Downloading bundle from /m)
    }
  )
}

for (const installer of ['install_private_node', 'install_caddy']) {
  for (const failure of ['download', 'checksum']) {
    test(`${installer} cleans its downloads after ${failure} failure`, { skip: !bashCmd }, (t) => {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'installer-cleanup-'))
      t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
      const result = spawnSync(bashCmd, ['-s', '--', temp.replace(/\\/g, '/'), installer, failure], {
        encoding: 'utf8',
        input:
          definitions +
          `
export TMPDIR="$1"
WORK_TMP="$(mktemp -d)"
trap cleanup_work_tmp EXIT
failure="$3"
function detect_arch() { echo x64; }
function detect_arch_caddy() { echo amd64; }
function download() {
  if [[ "$failure" == download ]]; then return 23; fi
  case "$2" in
    */SHASUMS256.txt) echo 'empty-hash  node-v24.0.0-linux-x64.tar.xz' > "$2" ;;
    *_checksums.txt) echo "empty-hash  caddy_\${CADDY_VERSION}_linux_amd64.tar.gz" > "$2" ;;
    *) : > "$2" ;;
  esac
}
"$2"
`
      })
      assert.equal(result.status, failure === 'download' ? 23 : 1, result.error?.message ?? result.stderr)
      if (failure === 'checksum') assert.match(result.stderr, /tarball checksum mismatch/)
      assert.deepEqual(fs.readdirSync(temp), [])
    })
  }
}

test('Caddy gets low-port capability and writable certificate and configuration storage', () => {
  const unit = source.match(/function generate_caddy_unit\(\) \{[\s\S]*?^EOF$/m)?.[0] ?? ''
  assert.match(unit, /^AmbientCapabilities=CAP_NET_BIND_SERVICE$/m)
  assert.match(unit, /^CapabilityBoundingSet=CAP_NET_BIND_SERVICE$/m)
  assert.match(unit, /^StateDirectory=peernotes-caddy$/m)
  assert.match(unit, /^Environment=XDG_DATA_HOME=\/var\/lib\/peernotes-caddy$/m)
  assert.match(unit, /^Environment=XDG_CONFIG_HOME=\/var\/lib\/peernotes-caddy$/m)
})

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
