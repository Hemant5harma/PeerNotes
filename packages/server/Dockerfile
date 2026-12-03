# PeerNotes server peer — container image.
#
# Build from the REPO ROOT (the build context must contain the root
# package.json and package-lock.json and packages/core, packages/mcp,
# packages/shared and packages/server, because the packages import each other
# via RELATIVE paths — the server imports ../../mcp/src/http.ts, mcp imports
# ../../shared/src/index.ts — and @peernotes/core and @peernotes/mcp are npm
# workspace dependencies of the server, so the relative layout must be
# preserved under /app):
#
#   docker build -f packages/server/Dockerfile -t peernotes-server .
#
# The server runs its TypeScript sources directly through Node 24's native
# type stripping; there is no build step. See packages/server/.dockerignore
# for rules that keep this build context small (they take effect when applied
# at the repo root or as packages/server/Dockerfile.dockerignore).

FROM node:24-bookworm-slim

ENV NODE_ENV=production

WORKDIR /app

# --- 1. Manifests only, so the dependency layers below stay cached across
#        source edits. The repo is one npm workspace with a single root
#        lockfile. npm needs every declared workspace's package.json to exist,
#        so the workspaces the server does not use (editor, desktop, mobile)
#        are copied as manifests only; `-w packages/server` below installs
#        just the server's production tree.
COPY package.json package-lock.json /app/
COPY packages/core/package.json /app/packages/core/
COPY packages/editor/package.json /app/packages/editor/
COPY packages/mcp/package.json /app/packages/mcp/
COPY packages/shared/package.json /app/packages/shared/
COPY packages/server/package.json /app/packages/server/
COPY apps/desktop/package.json /app/apps/desktop/
COPY apps/mobile/package.json /app/apps/mobile/

# --- 2. Production dependencies, then — IN THE SAME LAYER — trim the native
#        addons' prebuilds for other platforms (rocksdb alone ships ~176 MB).
#        Deleting files in a later layer would not shrink the image: earlier
#        layers keep their bytes; only whiteouts are added. `npm ci -w
#        packages/server` installs the server's workspace dependencies
#        (@peernotes/core, @peernotes/mcp) and links them into
#        /app/node_modules/@peernotes (nodeRequire('@peernotes/core') relies
#        on that link).
RUN set -eux; \
    npm ci --omit=dev -w packages/server --include-workspace-root=false --no-audit --no-fund; \
    case "$(dpkg --print-architecture)" in \
      amd64) keep="linux-x64" ;; \
      arm64) keep="linux-arm64" ;; \
      *) echo "unsupported architecture" >&2; exit 1 ;; \
    esac; \
    find /app -type d -name prebuilds | while read -r dir; do \
      for sub in "$dir"/*; do \
        case "${sub##*/}" in "$keep") ;; *) rm -rf "$sub" ;; esac; \
      done; \
    done; \
    npm cache clean --force

# --- 3. Runtime sources. core is plain JS (index.js + lib/); the other
#        packages are TypeScript executed directly. Test suites and
#        tsconfig files are deliberately not copied. bin/ holds the CLI
#        entrypoint wrapper: it registers the extensionless-TS import loader
#        (packages/shared re-exports its sources as `./tokens` etc., which
#        plain Node cannot resolve) before importing src/cli.ts — the same
#        mechanism the repo's tests use.
COPY packages/core/index.js /app/packages/core/index.js
COPY packages/core/lib/ /app/packages/core/lib/
COPY packages/mcp/src/ /app/packages/mcp/src/
COPY packages/shared/src/ /app/packages/shared/src/
COPY packages/server/src/ /app/packages/server/src/
COPY packages/server/bin/ /app/packages/server/bin/

# --- 4. Unprivileged runtime user (fixed uid/gid 10001 so the data volume
#        keeps stable ownership across hosts).
RUN groupadd --gid 10001 peernotes \
    && useradd --uid 10001 --gid 10001 --create-home --shell /usr/sbin/nologin peernotes \
    && install -d -o peernotes -g peernotes -m 0700 /var/lib/peernotes

# Data directory (server.json, core/, mcp-token, secret.key, activity.jsonl,
# control.sock, server.lock). A named volume is seeded from this directory on
# first mount and inherits its uid 10001 / mode 0700.
VOLUME /var/lib/peernotes

# Hyperswarm peer discovery needs OUTBOUND UDP only — no inbound port is
# required for syncing. 9876 is the MCP HTTP port, reached by the Caddy
# sidecar over the internal Compose network (never published to the host; see
# deploy/docker-compose.yml).
EXPOSE 9876

ENV PEERNOTES_DATA=/var/lib/peernotes \
    PEERNOTES_MCP_HOST=0.0.0.0

# /healthz is served before the Host allow-list check (it returns a constant
# body and touches nothing), so this probe works whatever
# PEERNOTES_MCP_ALLOWED_HOSTS is set to.
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:9876/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

USER peernotes

# Commands: init | link | run | status | token | mcp  (see `--help`).
# The compose stack runs `init` and `link` via:
#   docker compose run --rm peernotes init --name "Home server"
#   docker compose run --rm peernotes link 1234 5678
ENTRYPOINT ["node", "/app/packages/server/bin/peernotes-server.mjs"]
CMD ["run"]
