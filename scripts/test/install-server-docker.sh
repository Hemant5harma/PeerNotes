#!/usr/bin/env bash
# Optional Docker-based installer smoke test.
# Not part of npm test because it needs Docker and downloads Linux packages.
#   bash scripts/test/install-server-docker.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# Docker Desktop on Windows needs Windows-style host paths.
ROOT_M="$(cygpath -m "$ROOT" 2>/dev/null || echo "$ROOT")"
VERSION="$(cd "$ROOT" && node -p "require('./packages/server/package.json').version")"
TAR_NAME="peernotes-server-${VERSION}.tar.gz"
BUNDLE="${ROOT_M}/release/server/${TAR_NAME}"
INSTALLER="${ROOT_M}/scripts/install-server.sh"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker not found; skipping."
  exit 0
fi

if [[ ! -f "$BUNDLE" || ! -f "$BUNDLE.sha256" ]]; then
  echo "Building release bundle..."
  (cd "$ROOT" && npm run pack:server)
fi

# Snapshot the bundle, checksum and installer into a private folder. Docker
# would otherwise see a repack in progress (npm test rebuilds release/server),
# and it creates a directory when a bind-mount source is missing.
STAGE="$(mktemp -d)"
cp "$BUNDLE" "$BUNDLE.sha256" "$STAGE/"
cp "$ROOT/scripts/install-server.sh" "$STAGE/install-server.sh"
STAGE_M="$(cygpath -m "$STAGE" 2>/dev/null || echo "$STAGE")"
BUNDLE="${STAGE_M}/${TAR_NAME}"
INSTALLER="${STAGE_M}/install-server.sh"

IMAGES=("ubuntu:24.04")
# Uncomment to test additional distros (slow):
# IMAGES+=("debian:12" "fedora:41" "archlinux")

# Override the images: DOCKER_IMAGES="debian:12 fedora:41" bash scripts/test/install-server-docker.sh
if [[ -n "${DOCKER_IMAGES:-}" ]]; then
  read -r -a IMAGES <<< "${DOCKER_IMAGES}"
fi

failed=0
CONTAINER=""

function cleanup_container() {
  if [[ -n "$CONTAINER" ]]; then
    docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
    CONTAINER=""
  fi
}
trap 'cleanup_container; rm -rf "$STAGE"' EXIT

# Run a command inside the current test container.
function in_box() {
  MSYS_NO_PATHCONV=1 docker exec "$CONTAINER" bash -c "$1"
}

for image in "${IMAGES[@]}"; do
  echo ""
  echo "=== Testing ${image} ==="

  # One long-lived container per image: install, checks, upgrade and uninstall
  # must all see the same filesystem.
  CONTAINER="peernotes-install-test-$$-${RANDOM}"
  MSYS_NO_PATHCONV=1 docker run -d --name "$CONTAINER" \
    -v "$BUNDLE:/mnt/$TAR_NAME:ro" \
    -v "$BUNDLE.sha256:/mnt/$TAR_NAME.sha256:ro" \
    -v "$INSTALLER:/mnt/install-server.sh:ro" \
    "$image" sleep infinity >/dev/null || {
      echo "FAIL: could not start ${image}"
      failed=1
      CONTAINER=""
      continue
    }

  if ! in_box "bash /mnt/install-server.sh --from /mnt/$TAR_NAME --no-start --name t --yes"; then
    echo "FAIL: install on ${image}"
    failed=1; cleanup_container; continue
  fi

  if ! in_box '
      set -e
      id peernotes >/dev/null
      mode=$(stat -c %a /etc/peernotes/server.env)
      [[ "$mode" == "640" ]] || { echo "server.env mode is $mode, expected 640"; exit 1; }
      test -f /etc/systemd/system/peernotes-server.service || { echo "unit missing"; exit 1; }
      test -x /usr/local/bin/peernotes-server || { echo "wrapper missing"; exit 1; }
      test -f /var/lib/peernotes/config.json || ls /var/lib/peernotes | grep -q . || { echo "init did not create data"; exit 1; }
      peernotes-server status >/dev/null 2>&1 || true
    '; then
    echo "FAIL: post-install checks on ${image}"
    failed=1; cleanup_container; continue
  fi

  if ! in_box "echo keep > /var/lib/peernotes/.marker && bash /mnt/install-server.sh --from /mnt/$TAR_NAME --no-start --name t --yes && test -f /var/lib/peernotes/.marker"; then
    echo "FAIL: upgrade on ${image}"
    failed=1; cleanup_container; continue
  fi

  if ! in_box '
      set -e
      bash /mnt/install-server.sh --uninstall --yes
      test -d /var/lib/peernotes || { echo "data dir missing after uninstall"; exit 1; }
      test -f /var/lib/peernotes/.marker || { echo "data lost after uninstall"; exit 1; }
      test -f /etc/peernotes/server.env || { echo "env file missing after uninstall"; exit 1; }
      test ! -d /opt/peernotes/app || { echo "app dir still present after uninstall"; exit 1; }
      test ! -f /usr/local/bin/peernotes-server || { echo "wrapper still present after uninstall"; exit 1; }
    '; then
    echo "FAIL: uninstall on ${image}"
    failed=1; cleanup_container; continue
  fi

  cleanup_container
  echo "PASS: ${image}"
done

if [[ "$failed" -ne 0 ]]; then
  exit 1
fi
echo ""
echo "All Docker installer tests passed."
