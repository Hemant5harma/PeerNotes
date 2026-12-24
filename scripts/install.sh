#!/usr/bin/env bash
# PeerNotes desktop installer — installs Linux and macOS builds from GitHub
# releases. Companion to scripts/install-server.sh; see docs/user/install.md.
set -euo pipefail

VERSION="${PEERNOTES_VERSION:-0.3.0-beta.3}"
RELEASE_URL="${PEERNOTES_RELEASE_URL:-https://github.com/Hemant5harma/PeerNotes/releases/download/v${VERSION}}"

OPT_BIN="/opt/PeerNotes/peernotes"
SYSTEM_BIN="/usr/local/bin/peernotes"
APP_ROOT="${HOME}/.local/share/peernotes"
APP_DIR="${APP_ROOT}/app"
APP_PREV_DIR="${APP_ROOT}/app.prev"
WRAPPER="${HOME}/.local/bin/peernotes"
DESKTOP_FILE="${HOME}/.local/share/applications/peernotes.desktop"
ICON_FILE="${HOME}/.local/share/icons/hicolor/512x512/apps/peernotes.png"

ARG_VERSION=""
ARG_FROM=""
ARG_METHOD="auto"
ARG_UNINSTALL=0
ARG_YES=0
ARG_DRY_RUN=0
OS=""
MAC_ARCH=""
CHECKSUM=""
EXPECTED=""
ACTUAL=""

DISTRO_ID=""
DISTRO_LIKE=""
DISTRO_PRETTY=""
METHOD=""
WORK_TMP=""

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# Progress goes to stderr so functions whose stdout is captured (resolve_asset)
# return only their value.
function info() { printf '%s\n' "$*" >&2; }
function warn() { printf 'WARNING: %s\n' "$*" >&2; }
function error() { printf 'ERROR: %s\n' "$*" >&2; }

function usage() {
  cat <<'EOF'
Usage: install.sh [OPTIONS]

Install or upgrade PeerNotes on Linux (x86_64) or macOS (arm64/x86_64), piped
from the website:

  curl -fsSL https://github.com/Hemant5harma/PeerNotes/releases/latest/download/install.sh | bash

or run directly:

  bash install.sh [OPTIONS]

Options:
  --version <x.y.z>        PeerNotes desktop version to install.
  --from <dir|file|url>    A local directory containing the assets, a single
                           local asset file, or a base URL to download from.
  --method <auto|deb|pacman|appimage|mac>
                           Install method (default: auto-detect the distro).
  --uninstall              Remove the PeerNotes desktop installation.
  --yes                    Do not prompt for confirmation.
  --dry-run                Verify and print the plan without installing.
  --help, -h               Show this message.

Environment:
  PEERNOTES_VERSION         Default version (overridden by --version).
  PEERNOTES_RELEASE_URL     Base URL for release assets.
EOF
}

function fail() {
  error "$1"
  exit "${2:-1}"
}

function parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --version)
        [[ $# -ge 2 ]] || fail "--version requires an argument"
        ARG_VERSION="$2"; shift 2 ;;
      --from)
        [[ $# -ge 2 ]] || fail "--from requires an argument"
        ARG_FROM="$2"; shift 2 ;;
      --method)
        [[ $# -ge 2 ]] || fail "--method requires an argument"
        case "$2" in
          auto|deb|pacman|appimage|mac) ARG_METHOD="$2" ;;
          *) fail "--method must be auto, deb, pacman, appimage or mac" 2 ;;
        esac
        shift 2 ;;
      --uninstall)
        ARG_UNINSTALL=1; shift ;;
      --yes)
        ARG_YES=1; shift ;;
      --dry-run)
        ARG_DRY_RUN=1; shift ;;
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

function confirm() {
  local prompt="$1" answer
  if [[ "$ARG_YES" -eq 1 ]]; then
    return 0
  fi
  # The script is often piped (curl | bash), so never read stdin directly.
  # With no usable tty there is nobody to ask: assume yes.
  if [[ ! -e /dev/tty ]]; then
    return 0
  fi
  if ! read -rp "$prompt [y/N] " answer < /dev/tty 2>/dev/null; then
    return 0
  fi
  case "$answer" in
    [yY]|[yY][eE][sS]) return 0 ;;
    *) return 1 ;;
  esac
}

function need_sudo() {
  if [[ "$(id -u)" -eq 0 ]]; then
    return 0
  fi
  if ! command -v sudo >/dev/null 2>&1; then
    fail "This step needs root, but sudo was not found and you are not root. Re-run as root or install sudo." 1
  fi
}

function as_root() {
  if [[ "$(id -u)" -eq 0 ]]; then
    "$@"
  else
    sudo "$@"
  fi
}

function check_arch() {
  local machine
  OS="${PEERNOTES_UNAME_S:-$(uname -s)}"
  machine="${PEERNOTES_UNAME_M:-$(uname -m)}"
  case "$OS" in
    Linux)
      [[ "$machine" == x86_64 ]] || fail "Unsupported architecture: ${machine}. PeerNotes desktop Linux builds are x86_64 only." ;;
    Darwin)
      case "$machine" in
        arm64) MAC_ARCH=arm64 ;;
        x86_64) MAC_ARCH=x64 ;;
        *) fail "Unsupported macOS architecture: ${machine}; expected arm64 or x86_64." ;;
      esac ;;
    *) fail "Unsupported operating system: ${OS}; expected Linux or Darwin." ;;
  esac
}

# ---------------------------------------------------------------------------
# Distro detection
# ---------------------------------------------------------------------------

function detect_distro() {
  DISTRO_ID=""
  DISTRO_LIKE=""
  DISTRO_PRETTY=""
  local os_release="${PEERNOTES_OS_RELEASE:-/etc/os-release}"
  if [[ -f "$os_release" ]]; then
    # Source inside a subshell: /etc/os-release often defines VERSION= itself,
    # which would clobber the version pinned above.
    local fields
    fields="$(
      (
        # shellcheck source=/dev/null
        . "$os_release"
        printf '%s\n%s\n%s\n' "${ID:-}" "${ID_LIKE:-}" "${PRETTY_NAME:-}"
      )
    )"
    DISTRO_ID="$(sed -n '1p' <<< "$fields")"
    DISTRO_LIKE="$(sed -n '2p' <<< "$fields")"
    DISTRO_PRETTY="$(sed -n '3p' <<< "$fields")"
  fi
}

function method_for_distro() {
  case "$DISTRO_ID" in
    debian|ubuntu|pop|linuxmint|elementary|zorin) echo "deb" ;;
    arch|omarchy|manjaro|endeavouros|cachyos|garuda) echo "pacman" ;;
    *)
      case " ${DISTRO_LIKE} " in
        *" debian "*|*" ubuntu "*) echo "deb" ;;
        *" arch "*) echo "pacman" ;;
        *) echo "appimage" ;;
      esac
      ;;
  esac
}

function method_from_file() {
  case "$1" in
    *.AppImage|*.appimage) echo "appimage" ;;
    *.deb) echo "deb" ;;
    *.pacman) echo "pacman" ;;
    *.zip) echo "mac" ;;
    *) echo "" ;;
  esac
}

function resolve_method() {
  if [[ "$OS" == Darwin ]]; then
    [[ "$ARG_METHOD" == auto || "$ARG_METHOD" == mac ]] || fail "macOS requires --method mac."
    METHOD=mac
    return 0
  fi
  [[ "$ARG_METHOD" != mac ]] || fail "--method mac requires macOS."
  if [[ "$ARG_METHOD" != "auto" ]]; then
    METHOD="$ARG_METHOD"
    return 0
  fi
  # A local asset file decides the method by its extension.
  if [[ -n "$ARG_FROM" && -f "$ARG_FROM" ]]; then
    METHOD="$(method_from_file "$ARG_FROM")"
    if [[ -z "$METHOD" || "$METHOD" == mac ]]; then
      fail "Unrecognized asset file: ${ARG_FROM} (expected a .AppImage, .deb or .pacman file)." 1
    fi
    return 0
  fi
  METHOD="$(method_for_distro)"
}

# ---------------------------------------------------------------------------
# Version
# ---------------------------------------------------------------------------

function url_exists() {
  if command -v curl >/dev/null 2>&1; then
    curl --connect-timeout 10 --max-time 20 -fsSLI -o /dev/null "$1" 2>/dev/null
  else
    wget -q --timeout=20 --spider "$1" 2>/dev/null
  fi
}

function resolve_version() {
  if [[ -n "$ARG_VERSION" ]]; then
    VERSION="$ARG_VERSION"
  elif [[ -z "${PEERNOTES_VERSION:-}" && -z "$ARG_FROM" && -z "${PEERNOTES_RELEASE_URL:-}" ]]; then
    # Neither --version nor PEERNOTES_VERSION: follow the releases/latest
    # redirect. The -w %{url_effective} trick needs curl; on wget-only
    # systems the pinned default below simply stays.
    local effective="" tag=""
    if command -v curl >/dev/null 2>&1; then
      effective="$(curl --connect-timeout 10 --max-time 20 -fsSLI -o /dev/null -w '%{url_effective}' \
        https://github.com/Hemant5harma/PeerNotes/releases/latest 2>/dev/null || true)"
    fi
    if [[ "$effective" == */tag/* ]]; then
      tag="${effective##*/tag/}"
      tag="${tag#desktop-}"
      tag="${tag#v}"
    fi
    if [[ "$tag" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      VERSION="$tag"
    else
      info "Note: could not resolve the latest release; continuing with the default version ${VERSION}."
    fi
  fi
  # The default release URL is derived from the version; keep them in sync.
  if [[ -z "${PEERNOTES_RELEASE_URL:-}" ]]; then
    RELEASE_URL="https://github.com/Hemant5harma/PeerNotes/releases/download/v${VERSION}"
    # Desktop-only releases have their own tag.
    local desktop_url="https://github.com/Hemant5harma/PeerNotes/releases/download/desktop-v${VERSION}"
    if [[ -z "$ARG_FROM" ]] && url_exists "${desktop_url}/SHA256SUMS"; then RELEASE_URL="$desktop_url"; fi
  fi
  info "PeerNotes version: ${VERSION}"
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
# Assets
# ---------------------------------------------------------------------------

function asset_name() {
  case "$1" in
    appimage) echo "PeerNotes-${VERSION}-x86_64.AppImage" ;;
    deb) echo "peernotes_${VERSION}_amd64.deb" ;;
    pacman) echo "peernotes-${VERSION}-x86_64.pacman" ;;
    mac) echo "PeerNotes-${VERSION}-mac-${MAC_ARCH}.zip" ;;
    *) fail "Unknown method: $1" 2 ;;
  esac
}

function normalize_release_url() {
  echo "${1%/}"
}

function file_size() {
  du -h "$1" 2>/dev/null | cut -f1
}

function download() {
  local url="$1" dest="$2"
  if ! command -v curl >/dev/null 2>&1 && ! command -v wget >/dev/null 2>&1; then
    fail "curl or wget is required to download PeerNotes. Install one and re-run." 1
  fi
  info "Downloading ${url} ..."
  if command -v curl >/dev/null 2>&1; then
    if ! curl -fsSL -o "$dest" "$url"; then
      error "Download failed (404 or network error): ${url}"
      return 1
    fi
  else
    if ! wget -q -O "$dest" "$url"; then
      error "Download failed (404 or network error): ${url}"
      return 1
    fi
  fi
  info "Downloaded $(basename "$dest") ($(file_size "$dest"))"
}

function asset_from_dir() {
  local dir="$1" name="$2"
  if [[ -f "${dir}/${name}" ]]; then
    echo "${dir}/${name}"
    return 0
  fi
  fail "No PeerNotes asset (${name}) found in ${dir}." 1
}

function resolve_asset() {
  local name path
  name="$(asset_name "$METHOD")"
  if [[ -n "$ARG_FROM" ]]; then
    if [[ "$ARG_FROM" == http://* || "$ARG_FROM" == https://* ]]; then
      path="${WORK_TMP}/${name}"
      download "$(normalize_release_url "$ARG_FROM")/${name}" "$path" || return 1
      echo "$path"
      return 0
    fi
    if [[ -f "$ARG_FROM" ]]; then
      info "Using local asset: ${ARG_FROM} ($(file_size "$ARG_FROM"))"
      echo "$ARG_FROM"
      return 0
    fi
    if [[ -d "$ARG_FROM" ]]; then
      path="$(asset_from_dir "$ARG_FROM" "$name")" || return 1
      info "Using local asset: ${path} ($(file_size "$path"))"
      echo "$path"
      return 0
    fi
    fail "--from path not found: ${ARG_FROM}" 1
  fi
  path="${WORK_TMP}/${name}"
  download "$(normalize_release_url "$RELEASE_URL")/${name}" "$path" || return 1
  echo "$path"
}

# Verify before any installer or archive extractor can run. Local sources are
# never removed or modified; downloads live only in WORK_TMP (cleaned on exit).
function verify_asset() {
  local asset="$1" sums name line matches=0 remote=0 base
  name="$(basename "$asset")"
  if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL="$(sha256sum "$asset")"
  elif command -v shasum >/dev/null 2>&1; then
    ACTUAL="$(shasum -a 256 "$asset")"
  else
    fail "sha256sum or shasum is required for verification."
  fi
  ACTUAL="${ACTUAL%% *}"
  sums="$(dirname "$asset")/SHA256SUMS"
  if [[ -z "$ARG_FROM" || "$ARG_FROM" == http://* || "$ARG_FROM" == https://* ]]; then
    remote=1
    base="${ARG_FROM:-$RELEASE_URL}"
    sums="${WORK_TMP}/SHA256SUMS"
    if ! download "$(normalize_release_url "$base")/SHA256SUMS" "$sums"; then
      rm -f "$sums"
    fi
  fi
  CHECKSUM=missing
  EXPECTED=missing
  if [[ -f "$sums" ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
      line="${line%$'\r'}"
      if [[ "${line:64}" == "  ${name}" && "${line:0:64}" =~ ^[[:xdigit:]]{64}$ ]]; then
        EXPECTED="${line:0:64}"
        matches=$((matches + 1))
      fi
    done < "$sums"
    if [[ "$matches" -eq 1 ]]; then
      if [[ "$(printf '%s' "$EXPECTED" | tr 'A-F' 'a-f')" == "$ACTUAL" ]]; then
        CHECKSUM=ok
      else
        CHECKSUM=mismatch
      fi
    fi
  elif [[ "$remote" -eq 0 ]]; then
    CHECKSUM=unverified
    warn "No SHA256SUMS beside the local asset; it is unverified. Use --yes to continue."
  fi
}

function install_mac() {
  local extracted="${WORK_TMP}/mac" destination="${HOME}/Applications/PeerNotes.app"
  mkdir -p "$extracted"
  ditto -x -k "$1" "$extracted"
  [[ -d "${extracted}/PeerNotes.app" ]] || fail "The zip contains no PeerNotes.app."
  mkdir -p "${HOME}/Applications"
  rm -rf "$destination"
  mv "${extracted}/PeerNotes.app" "$destination"
  xattr -dr com.apple.quarantine "$destination"
  codesign --force --deep --sign - "$destination"
}

# ---------------------------------------------------------------------------
# System installs (deb / pacman)
# ---------------------------------------------------------------------------

function link_system_binary() {
  if [[ ! -f "$OPT_BIN" ]]; then
    warn "Expected ${OPT_BIN} not found after install; skipped the PATH symlink."
    return 0
  fi
  need_sudo
  as_root ln -sf "$OPT_BIN" "$SYSTEM_BIN"
  info "Created symlink ${SYSTEM_BIN} -> ${OPT_BIN} (the packages put nothing on PATH themselves)."
}

function install_deb() {
  local deb="$1" abs
  if ! command -v dpkg >/dev/null 2>&1; then
    fail "dpkg not found; the deb method needs a Debian-based system. Try --method appimage." 1
  fi
  abs="$(cd "$(dirname "$deb")" && pwd)/$(basename "$deb")"
  need_sudo
  if command -v apt-get >/dev/null 2>&1; then
    info "Installing ${deb} with apt-get..."
    as_root apt-get install -y "$abs"
  else
    # apt needs ./ or an absolute path; dpkg does not resolve dependencies.
    warn "apt-get not found; falling back to dpkg -i."
    as_root dpkg -i "$abs"
    if command -v apt-get >/dev/null 2>&1; then
      as_root apt-get -f install
    else
      warn "apt-get unavailable; run 'apt-get -f install' manually if dependencies are reported missing."
    fi
  fi
  link_system_binary
}

function install_pacman() {
  local pkg="$1" abs
  if ! command -v pacman >/dev/null 2>&1; then
    fail "pacman not found; the pacman method needs an Arch-based system. Try --method appimage." 1
  fi
  abs="$(cd "$(dirname "$pkg")" && pwd)/$(basename "$pkg")"
  need_sudo
  info "Installing ${pkg} with pacman..."
  as_root pacman -U --noconfirm "$abs"
  link_system_binary
}

# ---------------------------------------------------------------------------
# Per-user AppImage install
# ---------------------------------------------------------------------------

function copy_appimage_icon() {
  local root="$1" candidate dir size best="" best_size=0
  for candidate in "${root}"/usr/share/icons/hicolor/*/apps/*.png; do
    [[ -f "$candidate" ]] || continue
    dir="$(basename "$(dirname "$(dirname "$candidate")")")"
    size="${dir%%x*}"
    if [[ "$size" =~ ^[0-9]+$ ]] && (( size > best_size )); then
      best_size="$size"
      best="$candidate"
    fi
  done
  if [[ -n "$best" ]]; then
    mkdir -p "$(dirname "$ICON_FILE")"
    cp -f "$best" "$ICON_FILE"
    info "Icon installed at ${ICON_FILE}"
  fi
}

function install_appimage() {
  local asset="$1" src bin_name
  info "Installing the PeerNotes AppImage for the current user (no root needed)..."

  # --appimage-extract needs the exec bit; work on a copy so a user-supplied
  # --from file is never modified.
  src="${WORK_TMP}/$(basename "$asset")"
  if [[ "$asset" != "$src" ]]; then
    cp -f "$asset" "$src"
  fi
  chmod +x "$src"

  # Do not rely on FUSE: extract the squashfs instead of mounting it.
  info "Extracting the AppImage (no FUSE required)..."
  if ! (cd "$WORK_TMP" && "$src" --appimage-extract >/dev/null); then
    fail "AppImage extraction failed." 1
  fi
  if [[ ! -d "${WORK_TMP}/squashfs-root" ]]; then
    fail "Extraction produced no ${WORK_TMP}/squashfs-root directory." 1
  fi

  # electron-builder names the executable 'peernotes'; AppRun is the fallback.
  if [[ -f "${WORK_TMP}/squashfs-root/peernotes" ]]; then
    bin_name="peernotes"
  elif [[ -f "${WORK_TMP}/squashfs-root/AppRun" ]]; then
    bin_name="AppRun"
    warn "Expected binary 'peernotes' not found in the AppImage; falling back to AppRun."
  else
    fail "Extracted AppImage has neither a 'peernotes' binary nor AppRun." 1
  fi

  # Replace the previous install atomically.
  mkdir -p "$APP_ROOT"
  rm -rf "$APP_PREV_DIR"
  if [[ -d "$APP_DIR" ]]; then
    mv "$APP_DIR" "$APP_PREV_DIR"
  fi
  mv "${WORK_TMP}/squashfs-root" "$APP_DIR"
  rm -rf "$APP_PREV_DIR" 2>/dev/null || warn "Could not remove ${APP_PREV_DIR}; remove it manually."

  mkdir -p "$(dirname "$WRAPPER")"
  cat > "$WRAPPER" <<EOF
#!/bin/sh
exec "\$HOME/.local/share/peernotes/app/${bin_name}" --no-sandbox --ozone-platform-hint=auto "\$@"
EOF
  chmod 0755 "$WRAPPER"
  info "Wrapper installed at ${WRAPPER}"

  copy_appimage_icon "$APP_DIR"

  mkdir -p "$(dirname "$DESKTOP_FILE")"
  cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=PeerNotes
Exec="${WRAPPER}" %U
Icon=peernotes
Categories=Office;
MimeType=x-scheme-handler/peernotes;
StartupWMClass=PeerNotes
Terminal=false
EOF
  info "Desktop entry installed at ${DESKTOP_FILE}"

  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$(dirname "$DESKTOP_FILE")" >/dev/null 2>&1 || true
  fi
  if command -v xdg-mime >/dev/null 2>&1; then
    xdg-mime default peernotes.desktop x-scheme-handler/peernotes >/dev/null 2>&1 || true
  fi

  case ":${PATH}:" in
    *":${HOME}/.local/bin:"*) ;;
    *) warn "${HOME}/.local/bin is not on your PATH; add it to run 'peernotes' from a terminal." ;;
  esac
}

# ---------------------------------------------------------------------------
# Hyprland / Omarchy tips
# ---------------------------------------------------------------------------

function print_hyprland_tips() {
  if [[ "${XDG_CURRENT_DESKTOP:-}" == *Hyprland* || "$DISTRO_ID" == "omarchy" ]]; then
    info ""
    info "Hyprland tips (printed only; nothing was written to your config):"
    info "  Start hidden at login — add to ~/.config/hypr/autostart.conf:"
    info "    exec-once = peernotes --hidden"
    info "  Quick-note global key — add to your Hyprland config:"
    info "    bind = SUPER ALT, N, exec, peernotes --quick-note"
  fi
}

# ---------------------------------------------------------------------------
# Uninstall
# ---------------------------------------------------------------------------

function uninstall() {
  info "Removing the PeerNotes desktop installation..."

  if [[ "$OS" == Darwin ]]; then
    rm -rf "${HOME}/Applications/PeerNotes.app"
    info "Your notes and data in ${HOME}/Library/Application Support/PeerNotes were NOT touched."
    return 0
  fi

  if command -v dpkg >/dev/null 2>&1 && dpkg -s peernotes-desktop >/dev/null 2>&1; then
    info "Removing the deb package peernotes-desktop..."
    need_sudo
    as_root apt-get remove -y peernotes-desktop
  fi

  if command -v pacman >/dev/null 2>&1 && pacman -Qi peernotes-desktop >/dev/null 2>&1; then
    info "Removing the pacman package peernotes-desktop..."
    need_sudo
    as_root pacman -R --noconfirm peernotes-desktop
  fi

  # Only remove the symlink we created (not a user's own file).
  if [[ -L "$SYSTEM_BIN" ]] && [[ "$(readlink "$SYSTEM_BIN")" == "$OPT_BIN" ]]; then
    info "Removing the ${SYSTEM_BIN} symlink..."
    need_sudo
    as_root rm -f "$SYSTEM_BIN"
  fi

  info "Removing the per-user AppImage files..."
  rm -f "$WRAPPER"
  rm -f "$DESKTOP_FILE"
  rm -f "$ICON_FILE"
  rm -rf "$APP_DIR" "$APP_PREV_DIR"
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
  fi

  info "Your notes and data in ${HOME}/.config/PeerNotes were NOT touched."
  info "PeerNotes desktop uninstalled."
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

function main() {
  parse_args "$@"
  check_arch

  if [[ "$ARG_UNINSTALL" -eq 1 ]]; then
    if [[ "$ARG_DRY_RUN" -eq 1 ]]; then
      info "Dry run: would uninstall PeerNotes; notes and data would be kept."
      return 0
    fi
    if ! confirm "Remove the PeerNotes desktop installation?"; then
      info "Aborted. Nothing was changed."
      exit 0
    fi
    uninstall
    exit 0
  fi

  if [[ "$OS" == Linux ]]; then detect_distro; fi
  resolve_version
  resolve_method

  info "Detected distro: ${DISTRO_PRETTY:-${DISTRO_ID:-unknown}}"
  info "Install method: ${METHOD}"

  WORK_TMP="$(mktemp -d)"
  trap cleanup_work_tmp EXIT

  local asset
  asset="$(resolve_asset)" || fail "Could not resolve the PeerNotes asset."
  verify_asset "$asset"
  if [[ "$ARG_DRY_RUN" -eq 1 ]]; then
    printf 'method=%s\nasset=%s\nchecksum=%s\n' "$METHOD" "$(basename "$asset")" "$CHECKSUM"
  fi
  case "$CHECKSUM" in
    mismatch|missing)
      error "Checksum ${CHECKSUM}: expected=${EXPECTED} actual=${ACTUAL}"
      fail "Verification failed; nothing was installed." ;;
    unverified)
      [[ "$ARG_YES" -eq 1 ]] || fail "Unverified local assets require --yes; nothing was installed." ;;
  esac
  [[ "$ARG_DRY_RUN" -eq 0 ]] || return 0

  case "$METHOD" in
    deb) install_deb "$asset" ;;
    pacman) install_pacman "$asset" ;;
    appimage) install_appimage "$asset" ;;
    mac) install_mac "$asset" ;;
    *) fail "Unknown method: ${METHOD}" 2 ;;
  esac

  print_hyprland_tips

  info ""
  if [[ "$METHOD" == mac ]]; then
    info "PeerNotes ${VERSION} installed. Open ~/Applications/PeerNotes.app."
  else
    info "PeerNotes ${VERSION} installed. Start it from your app menu or run: peernotes"
  fi
  info "To uninstall: curl -fsSL https://github.com/Hemant5harma/PeerNotes/releases/latest/download/install.sh | bash -s -- --uninstall"
  info "(Uninstalling keeps your notes and data.)"
}

main "$@"
