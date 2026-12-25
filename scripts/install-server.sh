#!/usr/bin/env bash
# PeerNotes server installer — see docs/self-hosting/server.md.
set -euo pipefail

VERSION="${PEERNOTES_VERSION:-0.2.8}"
NODE_DIST_URL="https://nodejs.org/dist/latest-v24.x"

OPT_DIR="/opt/peernotes"
APP_DIR="${OPT_DIR}/app"
APP_NEW_DIR="${OPT_DIR}/app.new"
APP_PREV_DIR="${OPT_DIR}/app.prev"
NODE_DIR="${OPT_DIR}/node"
NODE_NEW_DIR="${OPT_DIR}/node.new"
NODE_PREV_DIR="${OPT_DIR}/node.prev"
DATA_DIR="/var/lib/peernotes"
ENV_DIR="/etc/peernotes"
ENV_FILE="${ENV_DIR}/server.env"
WRAPPER="/usr/local/bin/peernotes-server"
SERVICE="/etc/systemd/system/peernotes-server.service"
UPDATE_SERVICE="/etc/systemd/system/peernotes-update.service"
UPDATE_TIMER="/etc/systemd/system/peernotes-update.timer"
CADDY_DIR="${OPT_DIR}/caddy"
CADDYFILE="${OPT_DIR}/Caddyfile"
CADDY_SERVICE="/etc/systemd/system/peernotes-caddy.service"
CADDY_VERSION="2.9.1"

ARG_NAME=""
ARG_LINK=""
ARG_FROM=""
ARG_VERSION=""
ARG_MCP_DOMAIN=""
ARG_USE_SYSTEM_NODE=0
ARG_NO_START=0
ARG_UNINSTALL=0
ARG_PURGE=0
ARG_YES=0

HAS_SYSTEMD=0
NODE_BIN=""
NPM_CLI=""
WORK_TMP=""

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

function info() { printf '%s\n' "$*"; }
function warn() { printf 'WARNING: %s\n' "$*" >&2; }
function error() { printf 'ERROR: %s\n' "$*" >&2; }

function usage() {
  cat <<'EOF'
Usage: install-server.sh [OPTIONS]

Install or upgrade the PeerNotes server on a Linux system.

Options:
  --name <label>            Device name for init (default: "Home server").
  --link <code>             Link the server to your account with an 8-digit code.
  --from <path|url>         Use a local bundle path or URL instead of the default release URL.
  --version <x.y.z>         PeerNotes server version to install.
  --mcp-domain <host>       Install Caddy and expose MCP on this domain via HTTPS.
  --use-system-node         Use the Node already on PATH (must be Node 24+).
  --no-start                Do not enable/start systemd services.
  --uninstall               Remove the PeerNotes server installation.
  --purge                   With --uninstall, also delete data and env files.
  --yes                     Do not prompt for confirmation.
  --help, -h                Show this message.

Environment:
  PEERNOTES_VERSION         Default version (overridden by --version).
  PEERNOTES_RELEASE_URL     Base URL for release bundles.
EOF
}

function fail() {
  error "$1"
  exit "${2:-1}"
}

function parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --name)
        [[ $# -ge 2 ]] || fail "--name requires an argument"
        ARG_NAME="$2"; shift 2 ;;
      --link)
        [[ $# -ge 2 ]] || fail "--link requires an argument"
        ARG_LINK="$2"; shift 2 ;;
      --from)
        [[ $# -ge 2 ]] || fail "--from requires an argument"
        ARG_FROM="$2"; shift 2 ;;
      --version)
        [[ $# -ge 2 ]] || fail "--version requires an argument"
        ARG_VERSION="$2"; shift 2 ;;
      --mcp-domain)
        [[ $# -ge 2 ]] || fail "--mcp-domain requires an argument"
        ARG_MCP_DOMAIN="$2"; shift 2 ;;
      --use-system-node)
        ARG_USE_SYSTEM_NODE=1; shift ;;
      --no-start)
        ARG_NO_START=1; shift ;;
      --uninstall)
        ARG_UNINSTALL=1; shift ;;
      --purge)
        ARG_PURGE=1; shift ;;
      --yes)
        ARG_YES=1; shift ;;
      --help|-h)
        usage; exit 0 ;;
      --)
        shift; break ;;
      -*)
        fail "Unknown option: $1" 2 ;;
      *)
        fail "Unexpected argument: $1" 2 ;;
    esac
  done
}

function need_root() {
  if [[ "$(id -u)" -ne 0 ]]; then
    fail "This installer must run as root. Re-run with sudo." 1
  fi
}

function detect_arch() {
  local machine
  machine="$(uname -m)"
  case "$machine" in
    x86_64) echo "x64" ;;
    aarch64|arm64) echo "arm64" ;;
    *) fail "Unsupported architecture: ${machine}" 1 ;;
  esac
}

function detect_arch_caddy() {
  local machine
  machine="$(uname -m)"
  case "$machine" in
    x86_64) echo "amd64" ;;
    aarch64|arm64) echo "arm64" ;;
    *) fail "Unsupported architecture: ${machine}" 1 ;;
  esac
}

function detect_pkg_mgr() {
  if [[ -f /etc/os-release ]]; then
    # shellcheck source=/dev/null
    source /etc/os-release
    case "$ID" in
      debian|ubuntu|linuxmint|pop) echo "apt" ;;
      fedora|rhel|rocky|almalinux|centos) echo "dnf" ;;
      arch|manjaro) echo "pacman" ;;
      opensuse*|suse*) echo "zypper" ;;
      alpine) echo "apk" ;;
      *) echo "" ;;
    esac
  else
    echo ""
  fi
}

function confirm() {
  local prompt="$1"
  if [[ "$ARG_YES" -eq 1 ]]; then
    return 0
  fi
  # Skip prompts when stdin is not a TTY.
  if [[ ! -t 0 ]]; then
    return 0
  fi
  local answer
  read -rp "$prompt [y/N] " answer
  case "$answer" in
    [yY]|[yY][eE][sS]) return 0 ;;
    *) return 1 ;;
  esac
}

function install_packages() {
  local mgr
  # Assigned separately so shellcheck sees the exit status; an unknown system still gets "".
  mgr="$(detect_pkg_mgr)" || mgr=""
  case "$mgr" in
    apt)
      apt-get update -qq
      apt-get install -y --no-install-recommends "$@" ;;
    dnf)
      dnf install -y "$@" ;;
    pacman)
      pacman -Sy --noconfirm "$@" ;;
    zypper)
      zypper --non-interactive install "$@" ;;
    apk)
      apk add --no-cache "$@" ;;
    *)
      return 1 ;;
  esac
}

function ensure_tool() {
  local name="$1" pkg="$2"
  if command -v "$name" >/dev/null 2>&1; then
    return 0
  fi
  if [[ -n "$pkg" ]]; then
    warn "$name not found; attempting to install $pkg"
    if install_packages "$pkg"; then
      command -v "$name" >/dev/null 2>&1 && return 0
    fi
  fi
  fail "$name is required but was not found. Install it and re-run." 1
}

function ensure_curl() {
  local mgr
  mgr="$(detect_pkg_mgr)"
  case "$mgr" in
    apt|dnf|zypper|apk)
      install_packages curl ca-certificates ;;
    pacman)
      install_packages curl ca-certificates-utils ;;
    *)
      ensure_tool "curl" "curl" ;;
  esac
}

function ensure_base_tools() {
  ensure_tool "tar" "tar"
  ensure_tool "xz" "xz-utils"
  if ! command -v sha256sum >/dev/null 2>&1; then
    ensure_tool "sha256sum" "coreutils"
  fi
  if ! command -v curl >/dev/null 2>&1 && ! command -v wget >/dev/null 2>&1; then
    ensure_curl
  fi
}

function download() {
  local url="$1" dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -o "$dest" "$url"
  else
    wget -q -O "$dest" "$url"
  fi
}

function url_exists() {
  if command -v curl >/dev/null 2>&1; then
    curl --connect-timeout 10 --max-time 20 -fsSLI -o /dev/null "$1" 2>/dev/null
  else
    wget -q --timeout=20 --spider "$1" 2>/dev/null
  fi
}

function has_systemd() {
  if command -v systemctl >/dev/null 2>&1; then
    echo 1
  else
    echo 0
  fi
}

function systemctl_reload() {
  if [[ "$HAS_SYSTEMD" -eq 1 ]]; then
    systemctl daemon-reload || true
  fi
}

# ---------------------------------------------------------------------------
# Work-area cleanup
# ---------------------------------------------------------------------------

function cleanup_work_tmp() {
  if [[ -n "$WORK_TMP" && -d "$WORK_TMP" ]]; then
    rm -rf "$WORK_TMP"
    WORK_TMP=""
  fi
}

# ---------------------------------------------------------------------------
# Node runtime
# ---------------------------------------------------------------------------

function node_major_version() {
  local out
  out="$("$1" --version 2>/dev/null)"
  if [[ "$out" =~ ^v([0-9]+) ]]; then
    echo "${BASH_REMATCH[1]}"
  else
    echo "0"
  fi
}

function validate_system_node() {
  local node_path
  node_path="$(command -v node)"
  if [[ -z "$node_path" ]]; then
    fail "--use-system-node was passed but node is not on PATH" 1
  fi
  local major
  major="$(node_major_version "$node_path")"
  if [[ "$major" -lt 24 ]]; then
    fail "--use-system-node requires Node 24 or newer; found ${node_path} ${major}.x" 1
  fi
  NODE_BIN="$node_path"
  NPM_CLI="$(command -v npm)"
}

function install_private_node() {
  local arch node_arch filename expected actual tmpdir
  arch="$(detect_arch)"
  case "$arch" in
    x64) node_arch="linux-x64" ;;
    arm64) node_arch="linux-arm64" ;;
    *) fail "Unsupported architecture: $arch" 1 ;;
  esac

  tmpdir="$(mktemp -d "${WORK_TMP}/node.XXXXXXXXXX")"

  info "Downloading Node 24 release index..."
  download "${NODE_DIST_URL}/SHASUMS256.txt" "${tmpdir}/SHASUMS256.txt"

  filename="$(grep -E "node-v[0-9]+\.[0-9]+\.[0-9]+-${node_arch}\.tar\.xz" "${tmpdir}/SHASUMS256.txt" | awk '{print $2}' | head -n1)"
  if [[ -z "$filename" ]]; then
    fail "Could not find Node ${node_arch} tarball in ${NODE_DIST_URL}/SHASUMS256.txt" 1
  fi

  expected="$(grep "${filename}" "${tmpdir}/SHASUMS256.txt" | awk '{print $1}')"

  info "Downloading ${filename}..."
  download "${NODE_DIST_URL}/${filename}" "${tmpdir}/${filename}"

  actual="$(sha256sum "${tmpdir}/${filename}" | awk '{print $1}')"
  if [[ "$expected" != "$actual" ]]; then
    fail "Node tarball checksum mismatch (expected ${expected}, got ${actual})" 1
  fi

  rm -rf "$NODE_NEW_DIR"
  mkdir -p "$NODE_NEW_DIR"
  tar -xJf "${tmpdir}/${filename}" -C "$NODE_NEW_DIR" --strip-components=1

  NODE_BIN="${NODE_DIR}/bin/node"
  NPM_CLI="${NODE_DIR}/bin/npm"

  if [[ -d "$NODE_DIR" ]]; then
    if [[ -d "$NODE_PREV_DIR" ]]; then
      rm -rf "$NODE_PREV_DIR"
    fi
    mv "$NODE_DIR" "$NODE_PREV_DIR"
  fi
  mv "$NODE_NEW_DIR" "$NODE_DIR"

  rm -rf "$NODE_PREV_DIR"
}

# ---------------------------------------------------------------------------
# Server bundle
# ---------------------------------------------------------------------------

function bundle_filename() {
  echo "peernotes-server-${VERSION}.tar.gz"
}

function normalize_release_url() {
  local url="$1"
  echo "${url%/}"
}

function verify_bundle() {
  local bundle="$1" sums="$2"
  local expected actual
  expected="$(grep "$(basename "$bundle")" "$sums" | awk '{print $1}')"
  if [[ -z "$expected" ]]; then
    fail "Bundle checksum not found in $(basename "$sums")" 1
  fi
  actual="$(sha256sum "$bundle" | awk '{print $1}')"
  if [[ "$expected" != "$actual" ]]; then
    fail "Bundle checksum mismatch (expected ${expected}, got ${actual})" 1
  fi
}

function ensure_bundle() {
  local bundle bundle_sha
  if [[ -n "$ARG_FROM" ]]; then
    if [[ "$ARG_FROM" == http://* || "$ARG_FROM" == https://* ]]; then
      bundle="${WORK_TMP}/$(bundle_filename)"
      bundle_sha="${WORK_TMP}/$(bundle_filename).sha256"
      info "Downloading bundle from ${ARG_FROM}..." >&2
      download "$ARG_FROM" "$bundle"
      download "${ARG_FROM}.sha256" "$bundle_sha"
      verify_bundle "$bundle" "$bundle_sha"
      echo "$bundle"
    else
      bundle="$ARG_FROM"
      bundle_sha="${ARG_FROM}.sha256"
      if [[ ! -f "$bundle" ]]; then
        fail "Bundle not found: $bundle" 1
      fi
      if [[ ! -f "$bundle_sha" ]]; then
        fail "Checksum file not found: $bundle_sha" 1
      fi
      verify_bundle "$bundle" "$bundle_sha"
      echo "$bundle"
    fi
  else
    local base url
    base="$(normalize_release_url "$RELEASE_URL")"
    url="${base}/$(bundle_filename)"
    bundle="${WORK_TMP}/$(bundle_filename)"
    bundle_sha="${WORK_TMP}/$(bundle_filename).sha256"
    info "Downloading bundle from ${url}..." >&2
    download "$url" "$bundle"
    download "${url}.sha256" "$bundle_sha"
    verify_bundle "$bundle" "$bundle_sha"
    echo "$bundle"
  fi
}

function npm_ci_workspace() {
  local root_dir="$1"
  info "Installing production dependencies in ${root_dir}..."
  (
    cd "$root_dir"
    "$NODE_BIN" "$NPM_CLI" ci --omit=dev -w packages/server --include-workspace-root=false
  )
}

function install_app() {
  local bundle="$1"
  local is_upgrade=0
  if [[ -d "$APP_DIR" ]]; then
    is_upgrade=1
  fi

  rm -rf "$APP_NEW_DIR" "$APP_PREV_DIR"
  mkdir -p "$APP_NEW_DIR"
  tar -xzf "$bundle" -C "$APP_NEW_DIR"

  # One workspace install from the root lockfile; the server's workspace
  # dependencies (core, mcp) are linked into the root node_modules.
  if ! npm_ci_workspace "$APP_NEW_DIR"; then
    rm -rf "$APP_NEW_DIR"
    fail "npm ci failed" 1
  fi

  local was_active=0
  if [[ "$is_upgrade" -eq 1 && "$HAS_SYSTEMD" -eq 1 && "$ARG_NO_START" -eq 0 ]]; then
    if systemctl is-active --quiet peernotes-server 2>/dev/null; then
      was_active=1
      systemctl stop peernotes-server || true
    fi
  fi

  if [[ -d "$APP_DIR" ]]; then
    mv "$APP_DIR" "$APP_PREV_DIR"
  fi
  mv "$APP_NEW_DIR" "$APP_DIR"

  if [[ "$is_upgrade" -eq 1 && "$was_active" -eq 1 && "$ARG_NO_START" -eq 0 ]]; then
    if systemctl start peernotes-server; then
      sleep 2
      if systemctl is-active --quiet peernotes-server 2>/dev/null; then
        rm -rf "$APP_PREV_DIR"
      else
        warn "peernotes-server service did not restart cleanly; previous app kept at ${APP_PREV_DIR}"
      fi
    else
      warn "peernotes-server service failed to start; previous app kept at ${APP_PREV_DIR}"
    fi
  else
    rm -rf "$APP_PREV_DIR"
  fi
}

# ---------------------------------------------------------------------------
# User / directories / env
# ---------------------------------------------------------------------------

function create_user() {
  if ! id -u peernotes >/dev/null 2>&1; then
    # The nologin path differs between distros (Debian: /usr/sbin, Fedora: /sbin).
    local nologin=/usr/sbin/nologin
    if [[ ! -x "$nologin" ]]; then
      if [[ -x /sbin/nologin ]]; then nologin=/sbin/nologin
      elif [[ -x /usr/bin/nologin ]]; then nologin=/usr/bin/nologin
      else nologin=/bin/false
      fi
    fi
    if command -v useradd >/dev/null 2>&1; then
      useradd --system --home-dir "$DATA_DIR" --shell "$nologin" peernotes
    elif command -v adduser >/dev/null 2>&1; then
      adduser -S -h "$DATA_DIR" -s "$nologin" peernotes
    else
      fail "No useradd command found" 1
    fi
  fi
}

function create_dirs() {
  mkdir -p "$DATA_DIR"
  chown peernotes:peernotes "$DATA_DIR"
  chmod 0700 "$DATA_DIR"

  mkdir -p "$ENV_DIR"
  chown root:peernotes "$ENV_DIR"
  chmod 0750 "$ENV_DIR"

  # Outside the restored data tree. The service can read the root updater's
  # results but cannot rewrite its failed-version history.
  mkdir -p /var/lib/peernotes-update
  chown root:peernotes /var/lib/peernotes-update
  chmod 2750 /var/lib/peernotes-update
}

function generate_secret_key() {
  # 32 random bytes as 64 hex chars; does not depend on openssl.
  od -An -tx1 -N32 /dev/urandom | tr -d ' \n'
}

function create_env_file() {
  if [[ -f "$ENV_FILE" ]]; then
    chmod 0640 "$ENV_FILE" || true
    chown root:peernotes "$ENV_FILE" || true
    create_update_defaults
    return 0
  fi

  local secret
  secret="$(generate_secret_key)"
  (
    umask 077
    {
      printf '# PeerNotes server environment\n'
      printf 'PEERNOTES_SECRET_KEY=%s\n' "$secret"
    } > "$ENV_FILE"
  )
  chown root:peernotes "$ENV_FILE"
  chmod 0640 "$ENV_FILE"
  create_update_defaults
}

function create_update_defaults() {
  local setting key
  for setting in PEERNOTES_UPDATE_CHANNEL=stable PEERNOTES_AUTO_UPDATE=1 PEERNOTES_UPDATE_WINDOW=03:00-05:00 PEERNOTES_UPDATE_CHECK=1; do
    key="${setting%%=*}"
    if ! grep -qE "^${key}=" "$ENV_FILE"; then
      printf '%s\n' "$setting" >> "$ENV_FILE"
    fi
  done
}

function set_env_var() {
  local key="$1" value="$2"
  if [[ ! -f "$ENV_FILE" ]]; then
    return 0
  fi
  if grep -qE "^${key}=" "$ENV_FILE" 2>/dev/null; then
    local tmp
    tmp="$(mktemp)"
    sed "s|^${key}=.*|${key}=${value}|" "$ENV_FILE" > "$tmp"
    mv "$tmp" "$ENV_FILE"
    chmod 0640 "$ENV_FILE"
    chown root:peernotes "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
}

# ---------------------------------------------------------------------------
# systemd unit and wrapper
# ---------------------------------------------------------------------------

function generate_unit() {
  local template="${APP_DIR}/packages/server/deploy/peernotes-server.service"
  if [[ ! -f "$template" ]]; then
    fail "systemd unit template not found at ${template}" 1
  fi

  # Minimal images (and some distros without systemd) lack this directory.
  mkdir -p "$(dirname "$SERVICE")"
  sed \
    -e "s|^ExecStart=.*|ExecStart=${NODE_BIN} /opt/peernotes/app/packages/server/bin/peernotes-server.mjs run|" \
    -e "s|^WorkingDirectory=.*|WorkingDirectory=/opt/peernotes/app|" \
    "$template" > "$SERVICE"
  chmod 0644 "$SERVICE"
}

function generate_update_units() {
  local window sh sm eh em start end length delay
  # Read only the setting, without evaluating the environment as shell code.
  window="$(sed -n 's/^PEERNOTES_UPDATE_WINDOW=//p' "$ENV_FILE" | tail -n 1)"
  window="${window%\"}"; window="${window#\"}"
  window="${window%\'}"; window="${window#\'}"
  if [[ ! "$window" =~ ^([0-2][0-9]):([0-5][0-9])-([0-2][0-9]):([0-5][0-9])$ ]]; then
    fail "Invalid PEERNOTES_UPDATE_WINDOW; use HH:MM-HH:MM" 1
  fi
  sh="${BASH_REMATCH[1]}"; sm="${BASH_REMATCH[2]}"
  eh="${BASH_REMATCH[3]}"; em="${BASH_REMATCH[4]}"
  (( 10#$sh < 24 && 10#$eh < 24 )) || fail "Invalid update window hour" 1
  start=$((10#$sh * 60 + 10#$sm))
  end=$((10#$eh * 60 + 10#$em))
  length=$(((end - start + 1440) % 1440))
  (( length > 0 )) || fail "Update window must have a nonzero length" 1
  delay=$((length * 60))
  cat > "$UPDATE_SERVICE" <<EOF
[Unit]
Description=PeerNotes verified server update
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=root
EnvironmentFile=/etc/peernotes/server.env
ExecStart=/usr/local/bin/peernotes-server update --auto
TimeoutStartSec=30min
UMask=0007
EOF
  cat > "$UPDATE_TIMER" <<EOF
[Unit]
Description=PeerNotes update quiet window

[Timer]
OnCalendar=*-*-* ${sh}:${sm}:00
RandomizedDelaySec=${delay}s
AccuracySec=1s
Persistent=true
Unit=peernotes-update.service

[Install]
WantedBy=timers.target
EOF
  chmod 0644 "$UPDATE_SERVICE" "$UPDATE_TIMER"
}

function create_wrapper() {
  local node_path="$NODE_BIN"
  cat > "$WRAPPER" <<EOF
#!/usr/bin/env bash
set -euo pipefail

if [[ "\$(id -u)" -ne 0 ]]; then
  echo "peernotes-server: run this command as root (e.g. sudo peernotes-server ...)" >&2
  exit 1
fi

set -a
if [[ -r /etc/peernotes/server.env ]]; then
  # shellcheck source=/etc/peernotes/server.env
  . /etc/peernotes/server.env
fi
set +a

export PEERNOTES_DATA=/var/lib/peernotes

# Updates must keep root privileges to stop/start systemd and swap /opt.
if [[ "\${1:-}" == update ]]; then
  exec ${node_path} /opt/peernotes/app/packages/server/bin/peernotes-server.mjs "\$@"
fi

if command -v runuser >/dev/null 2>&1; then
  exec runuser -u peernotes -- env PEERNOTES_DATA=/var/lib/peernotes ${node_path} /opt/peernotes/app/packages/server/bin/peernotes-server.mjs "\$@"
else
  exec sudo -u peernotes env PEERNOTES_DATA=/var/lib/peernotes ${node_path} /opt/peernotes/app/packages/server/bin/peernotes-server.mjs "\$@"
fi
EOF
  chmod 0755 "$WRAPPER"
}

# ---------------------------------------------------------------------------
# Service lifecycle
# ---------------------------------------------------------------------------

function run_init() {
  local name="${ARG_NAME:-Home server}"
  if [[ -f "${DATA_DIR}/server.json" ]]; then
    PEERNOTES_DATA="$DATA_DIR" "$WRAPPER" init >/dev/null
  else
    PEERNOTES_DATA="$DATA_DIR" "$WRAPPER" init --name "$name"
  fi
}

function run_link() {
  PEERNOTES_DATA="$DATA_DIR" "$WRAPPER" link "$ARG_LINK"
}

function enable_and_start_server() {
  if [[ "$HAS_SYSTEMD" -eq 0 ]]; then
    return 0
  fi
  systemctl enable peernotes-server
  if [[ "$ARG_NO_START" -eq 0 ]]; then
    systemctl start peernotes-server
  fi
}

# ---------------------------------------------------------------------------
# MCP / Caddy
# ---------------------------------------------------------------------------

function install_caddy() {
  local arch filename tmpdir tarball sums expected actual
  arch="$(detect_arch_caddy)"
  filename="caddy_${CADDY_VERSION}_linux_${arch}.tar.gz"

  tmpdir="$(mktemp -d "${WORK_TMP}/caddy.XXXXXXXXXX")"

  tarball="${tmpdir}/${filename}"
  sums="${tmpdir}/caddy_${CADDY_VERSION}_checksums.txt"

  info "Downloading Caddy ${CADDY_VERSION} for linux/${arch}..."
  download "https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/${filename}" "$tarball"
  download "https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/caddy_${CADDY_VERSION}_checksums.txt" "$sums"

  expected="$(grep "${filename}" "$sums" | awk '{print $1}')"
  if [[ -z "$expected" ]]; then
    fail "Caddy checksum not found in release checksums" 1
  fi
  actual="$(sha256sum "$tarball" | awk '{print $1}')"
  if [[ "$expected" != "$actual" ]]; then
    fail "Caddy tarball checksum mismatch" 1
  fi

  mkdir -p "$CADDY_DIR"
  tar -xzf "$tarball" -C "$CADDY_DIR" caddy
  chmod 0755 "${CADDY_DIR}/caddy"

  cat > "$CADDYFILE" <<EOF
${ARG_MCP_DOMAIN} {
    reverse_proxy 127.0.0.1:9876 {
        header_up Host 127.0.0.1:9876
    }
}
EOF
  chmod 0644 "$CADDYFILE"

  if [[ "$HAS_SYSTEMD" -eq 0 ]]; then
    info "Caddy installed. Run it manually with:"
    info "  sudo ${CADDY_DIR}/caddy run --config ${CADDYFILE}"
  fi
}

function generate_caddy_unit() {
  cat > "$CADDY_SERVICE" <<EOF
[Unit]
Description=PeerNotes Caddy HTTPS proxy
Documentation=https://github.com/Hemant5harma/PeerNotes/blob/main/docs/self-hosting/server.md
After=network-online.target peernotes-server.service
Wants=network-online.target

[Service]
Type=simple
ExecStart=${CADDY_DIR}/caddy run --config ${CADDYFILE}
Restart=always
RestartSec=5s
StateDirectory=peernotes-caddy
StateDirectoryMode=0700
Environment=XDG_CONFIG_HOME=/var/lib/peernotes-caddy
Environment=XDG_DATA_HOME=/var/lib/peernotes-caddy
WorkingDirectory=/opt/peernotes

NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
EOF
  chmod 0644 "$CADDY_SERVICE"
}

function configure_mcp_domain() {
  install_caddy
  set_env_var "PEERNOTES_MCP_HOST" "127.0.0.1"
  set_env_var "PEERNOTES_MCP_ALLOWED_HOSTS" "${ARG_MCP_DOMAIN},127.0.0.1"
  if [[ "$HAS_SYSTEMD" -eq 1 ]]; then
    generate_caddy_unit
    systemctl daemon-reload
    systemctl enable peernotes-caddy
    if [[ "$ARG_NO_START" -eq 0 ]]; then
      systemctl start peernotes-caddy
    fi
  fi
  warn "Point DNS for ${ARG_MCP_DOMAIN} at this host and open TCP ports 80 and 443."
}

# ---------------------------------------------------------------------------
# Uninstall
# ---------------------------------------------------------------------------

function uninstall() {
  HAS_SYSTEMD="$(has_systemd)"
  if [[ "$HAS_SYSTEMD" -eq 1 ]]; then
    systemctl stop peernotes-update.timer peernotes-update.service peernotes-server peernotes-caddy 2>/dev/null || true
    systemctl disable peernotes-update.timer peernotes-server peernotes-caddy 2>/dev/null || true
  fi

  rm -f "$SERVICE"
  rm -f "$UPDATE_SERVICE" "$UPDATE_TIMER"
  rm -f "$CADDY_SERVICE"
  rm -f "$WRAPPER"
  rm -rf "$APP_DIR" "$APP_NEW_DIR" "$APP_PREV_DIR"
  rm -rf "$NODE_DIR" "$NODE_NEW_DIR" "$NODE_PREV_DIR"
  rm -rf "$CADDY_DIR" "$CADDYFILE"

  if [[ "$ARG_PURGE" -eq 1 ]]; then
    rm -rf "$DATA_DIR"
    rm -rf "$ENV_DIR"
  fi

  systemctl_reload
  info "Uninstalled PeerNotes server."
  if [[ "$ARG_PURGE" -eq 0 ]]; then
    info "Data kept at ${DATA_DIR} and ${ENV_FILE}."
  fi
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

function print_next_steps() {
  info ""
  info "Server status: peernotes-server status"
  info "Logs:          journalctl -u peernotes-server -f"
}

function do_install() {
  VERSION="${ARG_VERSION:-$VERSION}"
  RELEASE_URL="${PEERNOTES_RELEASE_URL:-https://github.com/Hemant5harma/PeerNotes/releases/download/v${VERSION}}"
  HAS_SYSTEMD="$(has_systemd)"
  WORK_TMP="$(mktemp -d)"
  trap cleanup_work_tmp EXIT

  ensure_base_tools
  # Server-only releases have their own tag.
  local server_url="https://github.com/Hemant5harma/PeerNotes/releases/download/server-v${VERSION}"
  if [[ -z "$ARG_FROM" && -z "${PEERNOTES_RELEASE_URL:-}" ]] && url_exists "${server_url}/$(bundle_filename)"; then
    RELEASE_URL="$server_url"
  fi

  if [[ "$ARG_USE_SYSTEM_NODE" -eq 1 ]]; then
    validate_system_node
  else
    install_private_node
  fi

  local bundle
  bundle="$(ensure_bundle)"
  install_app "$bundle"

  create_user
  create_dirs
  create_env_file

  if [[ -n "$ARG_MCP_DOMAIN" ]]; then
    configure_mcp_domain
  fi
  cleanup_work_tmp

  generate_unit
  create_wrapper
  generate_update_units
  systemctl_reload

  if [[ "$HAS_SYSTEMD" -eq 1 && "$ARG_NO_START" -eq 0 ]]; then
    systemctl enable --now peernotes-update.timer
  fi

  run_init

  if [[ -n "$ARG_LINK" ]]; then
    run_link
    enable_and_start_server
    info ""
    info "Linked and started. Watch the logs with: journalctl -u peernotes-server -f"
  else
    if [[ "$HAS_SYSTEMD" -eq 0 ]]; then
      info ""
      info "No systemd detected. To run the server manually:"
      info "  sudo peernotes-server run"
    else
      info ""
      info "Not linked yet. Run the following command to finish enrolment:"
      info "  sudo peernotes-server link <code> && sudo systemctl enable --now peernotes-server"
    fi
  fi

  print_next_steps
}

function main() {
  parse_args "$@"
  need_root

  if [[ "$ARG_UNINSTALL" -eq 1 ]]; then
    if ! confirm "Remove the PeerNotes server installation?"; then
      exit 0
    fi
    uninstall
    exit 0
  fi

  do_install
  cleanup_work_tmp
}

main "$@"
