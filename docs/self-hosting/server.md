# PeerNotes Server — your own always-on peer (optional)

The server is the
`peernotes-server` CLI in `packages/server`. It runs the same sync engine as
the desktop app (`packages/core`), headless, on hardware you control.

PeerNotes syncs peer-to-peer: a change reaches another device only while both
are online at the same time. The server closes that gap. It is a small,
always-on device of your account that replicates every space around the clock
and hands changes to whichever device comes online next.

## What it is — and what it is not

The server joins your account as a full device, like a phone or laptop. It
gives you:

- **24/7 sync.** Edit on the laptop, close the lid, open the phone: the phone
  gets the edit from the server — no device has to be online at the same time
  as another.
- **Restore anytime.** A new device can restore from the 24-word recovery
  phrase while every other personal device is off (docs/developers/accounts.md).
- **Images that stay available.** The server downloads every attachment from
  every device, so an image loads even when the device that added it is
  offline.
- **AI access that stays up.** It hosts the MCP endpoint, so an AI assistant
  can work on your notes even when your laptop and phone are off
  (docs/user/mcp.md).

**It is a trusted device that can read your notes.** Linking gives it the
account seed and the key to every space — that is unavoidable: it is how it
relays data, serves images and answers AI requests. Protect it like a laptop
you leave logged in: keep the OS updated, put it behind a firewall, don't run
other people's code on it.

It is **not**:

- **a blind relay** — a server that stores your notes but cannot read them
  does not exist today (the sync engine has no blind-peering support; a
  possible later change);
- **a hosted service** — there is no PeerNotes cloud, no PeerNotes account,
  nothing operated by us. The server is optional and entirely yours:
  PeerNotes works fine without it.

## Requirements

- A machine that stays on: a VPS, home server or Raspberry Pi (ARM or x86).
- **Node 24 or newer**, or **Docker**.
- **Outbound UDP** — the peer-to-peer network (Hyperswarm) finds and connects
  devices over UDP. Most providers allow it by default; a few block it.
- **No inbound port.** The server only makes outgoing connections. Do not
  forward or publish a port to it (Docker's compose file publishes only the
  HTTPS proxy, not the server).
- Disk: a few hundred MB, plus your attachments.
- A desktop device of your account, online once, to approve the link.

## Quick install (one line)

The installer works on systemd-based Linux distros on x64 or arm64. It installs
a private Node 24 runtime, the server bundle, the `peernotes` user, the data
directory and a hardened systemd unit, then runs `init` for you.

```sh
curl -fsSL https://github.com/Hemant5harma/PeerNotes/releases/download/v0.2.5/install-server.sh | \
  sudo bash -s -- --name "Home server"
```

Not every release includes the server. For a newer version, use the
`install-server.sh` link from the newest release that has one on the
[releases page](https://github.com/Hemant5harma/PeerNotes/releases).

To install from a checkout instead, build the bundle and point the installer at it:

```sh
npm run pack:server
sudo bash scripts/install-server.sh \
  --from release/server/peernotes-server-0.2.5.tar.gz \
  --name "Home server"
```

If you do not pass `--link <code>`, the installer finishes in the "installed, not
linked" state and prints the exact next command:

```sh
sudo peernotes-server link <code> && sudo systemctl enable --now peernotes-server
```

Keep the desktop app open, get the code from **Settings → Your account &
devices → Add a device**, then run that command.

### Public HTTPS with `--mcp-domain`

To let AI clients reach the MCP endpoint from anywhere, give the installer your
domain. It downloads Caddy, writes a Caddyfile, and sets the host allow-list:

```sh
curl -fsSL https://github.com/Hemant5harma/PeerNotes/releases/download/v0.2.5/install-server.sh | \
  sudo bash -s -- --name "Home server" --mcp-domain notes.example.com
```

Point DNS for `notes.example.com` at the host and open TCP ports 80 and 443.

### `peernotes-server mcp connect`

Once the server is linked, get ready-to-paste client lines:

```sh
sudo peernotes-server mcp connect
```

It prints:

- a `claude mcp add --transport http …` one-liner for Claude Code,
- the `mcpServers` JSON block for Claude Desktop and Cursor,
- and, for loopback-only setups, an `ssh -L` tunnel command.

Pass `--json` for machine-readable output. The token warning goes to stderr.

### Upgrade and uninstall

Re-running the installer upgrades the app in place, keeps the data directory and
`server.env`, refreshes the private Node runtime, and restarts the service:

```sh
curl -fsSL https://github.com/Hemant5harma/PeerNotes/releases/download/v0.2.5/install-server.sh | \
  sudo bash -s -- --name "Home server"
```

Uninstall keeps the data directory and env file:

```sh
sudo bash scripts/install-server.sh --uninstall
```

Add `--purge` to also remove `/var/lib/peernotes` and `/etc/peernotes/server.env`.

### Download, inspect, then run

If you prefer not to pipe directly to bash:

```sh
curl -fsSL -o install-server.sh https://github.com/Hemant5harma/PeerNotes/releases/download/v0.2.5/install-server.sh
less install-server.sh
sudo bash ./install-server.sh --name "Home server"
```

## Commands and configuration

This page writes `peernotes-server`; from a repo checkout that is
`node packages/server/bin/peernotes-server.mjs`. `--data DIR` defaults to
`PEERNOTES_DATA`, then `~/.peernotes-server` (in Docker: `/var/lib/peernotes`).

```
peernotes-server init [--name NAME] [--data DIR] [--force] [--secret-key-file FILE]
    Create the data directory and device identity (idempotent; re-runs print
    the current state and change nothing).
peernotes-server link <code> [--data DIR] [--name NAME]
    Join your account with an 8-digit code; you approve on the desktop.
peernotes-server run [--data DIR]
    Run headless: sync relay, attachment seeding, MCP, control socket.
peernotes-server status [--json] [--data DIR]
    Show sync state, peers, seeding progress and MCP state of the running
    server ("not running" if it is down).
peernotes-server token show|rotate [--data DIR]
    Print the MCP bearer token, or replace it (a running server picks up the
    new token immediately).
peernotes-server mcp list [--data DIR]
    Print the per-space MCP permissions the running server is enforcing.
```

Environment variables:

| Variable                      | Meaning                                                              | Default                                                |
| ----------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------ |
| `PEERNOTES_DATA`              | Data directory                                                       | `~/.peernotes-server` (`/var/lib/peernotes` in Docker) |
| `PEERNOTES_SECRET_KEY`        | 64-hex-character key that encrypts the device identity at rest       | see below                                              |
| `PEERNOTES_MCP_HOST`          | MCP bind address                                                     | `127.0.0.1` (loopback only)                            |
| `PEERNOTES_MCP_PORT`          | MCP port                                                             | `9876`                                                 |
| `PEERNOTES_MCP_ALLOWED_HOSTS` | Comma-separated Host allow-list; required when not bound to loopback | empty                                                  |
| `PEERNOTES_LOG_LEVEL`         | `debug` / `info` / `warn` / `error`                                  | `info`                                                 |

The secret key is taken, in order, from `PEERNOTES_SECRET_KEY`,
`--secret-key-file`, or `<data>/secret.key` (generated by `init`).

Non-secret settings live in `<data>/server.json`, validated on load — a
mistyped or unknown field is an error naming the field:

```json
{
  "version": 1,
  "deviceName": "Home server",
  "mcp": {
    "enabled": true,
    "host": "127.0.0.1",
    "port": 9876,
    "allowedHosts": [],
    "rateLimitPerMinute": 120
  },
  "attachments": "all",
  "logLevel": "info"
}
```

`"attachments": "all"` is the image seeding above; `"none"` turns it off.
`"mcp": { "enabled": false }` disables the AI endpoint entirely. Per-space MCP
permissions are **not** in this file — they are set from the desktop
(below) so they sync to the server automatically.

The data directory holds everything the server knows:

```
<data>/
  server.json     configuration (above)
  core/           the sync engine's storage: your replicated notes
  secret.key      key that encrypts the device identity (0600)
  mcp-token       the MCP bearer token (0600)
  activity.jsonl  what the AI assistant did (tool, outcome, duration)
  control.sock    local control socket used by status/token/mcp list
  server.lock     single-instance lock
```

All files are created 0600, directories 0700; a world-writable data
directory is refused.

## Docker quick start

The repo ships the image recipe and a compose file that includes Caddy for
HTTPS: `packages/server/Dockerfile`,
`packages/server/deploy/{docker-compose.yml,Caddyfile}`.

1. **Build** (context is the repo root, from a checkout):

   ```sh
   docker build -f packages/server/Dockerfile -t peernotes-server .
   ```

2. **Configure.** In `packages/server/deploy`, create the env file the
   compose project reads (`docker-compose.yml` references it) with your domain
   and a 64-hex-character secret key:

   ```sh
   cd packages/server/deploy
   printf 'PEERNOTES_SECRET_KEY=%s\n' "$(openssl rand -hex 32)" >> .env
   printf 'PEERNOTES_MCP_ALLOWED_HOSTS=notes.example.com\n' >> .env
   ```

   Point DNS for `notes.example.com` at the host, and open 80/443.

3. **Init** the data volume:

   ```sh
   docker compose run --rm peernotes init --name "Home server"
   ```

4. **Link** to your account (desktop app open — see
   [Linking](#linking-to-your-account)):

   ```sh
   docker compose run --rm peernotes link 1234 5678
   ```

5. **Run**:

   ```sh
   docker compose up -d
   ```

6. **Healthcheck.** The image has a built-in healthcheck (it polls
   `/healthz`), so `docker compose ps` shows `healthy`. Through Caddy:

   ```sh
   curl https://notes.example.com/healthz
   # {"ok":true}
   ```

7. **Status:**

   ```sh
   docker compose exec peernotes status --json
   ```

Data lives in the service's volume, mounted at `/var/lib/peernotes` inside
the container. Only Caddy's ports are published; the server's port 9876 is
reachable only on the compose network.

## Advanced: manual Node + systemd install

1. Install Node 24 or newer.
2. Clone this repository and install dependencies (no build step; the CLI
   runs TypeScript directly):

   ```sh
   cd PeerNotes
   (cd packages/core && npm ci --omit=dev)
   (cd packages/mcp && npm ci --omit=dev)
   (cd packages/server && npm ci --omit=dev)
   ```

3. **Init and link** (default data dir `~/.peernotes-server`; keep the
   desktop app open for the link step):

   ```sh
   node packages/server/bin/peernotes-server.mjs init --name "Home server"
   node packages/server/bin/peernotes-server.mjs link 1234 5678
   ```

4. **Try it** in the foreground (Ctrl+C stops it):

   ```sh
   node packages/server/bin/peernotes-server.mjs run
   ```

5. **systemd.** The repo ships a hardened unit
   (`packages/server/deploy/peernotes-server.service`): it runs as a
   dedicated `peernotes` user with data in `/var/lib/peernotes`
   (`StateDirectory=peernotes`), `Restart=always` (except exit 78, below), and sandboxing
   (`NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome=true`,
   `PrivateTmp=true`). Point its `ExecStart` at your checkout, then:

   ```sh
   sudo useradd --system --home /var/lib/peernotes --shell /usr/sbin/nologin peernotes
   sudo mkdir -p /var/lib/peernotes && sudo chown peernotes:peernotes /var/lib/peernotes
   sudo -u peernotes env PEERNOTES_DATA=/var/lib/peernotes node "$PWD/packages/server/bin/peernotes-server.mjs" init --name "Home server"
   sudo -u peernotes env PEERNOTES_DATA=/var/lib/peernotes node "$PWD/packages/server/bin/peernotes-server.mjs" link 1234 5678
   sudo cp packages/server/deploy/peernotes-server.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now peernotes-server
   ```

6. **Watch the logs** (JSON lines on stdout):

   ```sh
   journalctl -u peernotes-server -f
   ```

## Linking to your account

The server enrols with the same code + approval flow as any new device — the
**recovery phrase is never typed on the server**, and because `link` requires
a fresh data directory, the server cannot be enrolled from the phrase at all.

1. On your desktop: **Settings → Your account & devices → Add a device**. You get an
   8-digit code (and a QR — the server has no camera, just use the code).
   Keep the desktop app open.
2. On the server:

   ```sh
   peernotes-server link 1234 5678
   ```

   It prints `Waiting for approval on your other device…`.

3. The desktop asks **"Add this device to your account?"** — choose
   **Allow**. It warns "It will get all your notes"; that is literal.
4. The command prints the spaces it received and exits 0. Then start the
   server (`peernotes-server run`, or the systemd unit / `docker compose up`).

`link` exit codes: 0 ok · 2 bad code or not initialised · 3 denied · 4 timeout
· 5 not fresh. A denied or timed-out link leaves the data directory fresh, so
you can simply retry with a new code.

The server counts toward the account's **5-indexer cap** and is an
admin-capable account device like any other (docs/developers/accounts.md).

## HTTPS with Caddy

The server's MCP endpoint binds `127.0.0.1` by default — nothing can reach it
from the network. To let an AI client connect from anywhere, put Caddy in
front as a reverse proxy; the server process itself never does TLS.

- **Docker:** the shipped compose file already runs Caddy on 80/443 and
  proxies `notes.example.com/mcp*` and `/healthz` to the server. The container
  binds `0.0.0.0` (unpublished) and `PEERNOTES_MCP_ALLOWED_HOSTS` must contain
  your domain — the server refuses to bind non-loopback without an allow-list.
- **Node, Caddy on the same machine:** keep the loopback bind and have Caddy
  send a loopback Host header (the server only accepts loopback Hosts when
  bound to loopback):

  ```
  notes.example.com {
      reverse_proxy 127.0.0.1:9876 {
          header_up Host 127.0.0.1:9876
      }
  }
  ```

- **Caddy on another machine:** bind the server to the network and allow-list
  your domain — `PEERNOTES_MCP_HOST=0.0.0.0` and
  `PEERNOTES_MCP_ALLOWED_HOSTS=notes.example.com` (or `mcp.host` /
  `mcp.allowedHosts` in `server.json`) — then firewall port 9876 so only
  Caddy can reach it.

Every request needs the bearer token below, whatever the Host check says.

## Connecting an AI client

With the server running behind HTTPS:

1. **Get the token** (generated at `init`; it is a secret):

   ```sh
   peernotes-server token show
   # Docker:
   docker compose exec peernotes token show
   ```

2. **Point your client** at `https://notes.example.com/mcp` with the header
   `Authorization: Bearer <token>` — same shape for Claude Desktop, Claude
   Code and Cursor (see docs/user/mcp.md for the config file locations):

   ```json
   {
     "mcpServers": {
       "peernotes-server": {
         "type": "http",
         "url": "https://notes.example.com/mcp",
         "headers": { "Authorization": "Bearer <token>" }
       }
     }
   }
   ```

The server uses the same [nine note tools](../user/mcp.md#available-tools) and
private exclusions as the updated desktop app. Grants and tokens stay separate.
The optional Codex page image tool is available only on desktop.
A private mark takes effect here when your Personal space syncs. Keep MCP
disabled on older servers and during restores until the account is up to date.

Rotate the token with `peernotes-server token rotate` — a running server
picks up the new token immediately; update the client config afterwards.

## Permissions from the desktop

By default the server's MCP grants **nothing**: every space is `off` until
you allow it. Set permissions from the desktop app:

**Settings → Account → "Your devices" → [your server] → "AI access on this
server"** — a dialog listing each space with **Off / Read / Read & write**
and an enable toggle. The setting syncs to the server through your Personal
space and applies within seconds, without a restart.

- Default deny. Until you grant a space, every AI request touching it fails.
- "Ask before each write" is not offered for a server — nobody is there to
  approve.
- Spaces you leave or delete drop out of the list automatically.

Check what the server is enforcing right now:

```sh
peernotes-server mcp list
```

## Status and logs

```sh
peernotes-server status          # human-readable
peernotes-server status --json   # one JSON object
```

Reports linked state, device name, per-space sync state, connected peers,
attachment seeding progress (`have/total`) and the MCP endpoint. If no server
is running it prints `not running` (exit code 3).

The server logs JSON lines to stdout — `journalctl -u peernotes-server`,
`docker compose logs peernotes` — one object per line with `time`, `level`
and `event`. Note text, tokens, codes and raw ids are never logged (hex ids
and codes are redacted). Set the level with `PEERNOTES_LOG_LEVEL`.

AI calls are also appended to `<data>/activity.jsonl`: tool name, outcome,
duration and space id — never arguments or note text. The file rotates at
5 MB, keeping three.

## Backup

Everything the server knows is in its data directory, and both halves
matter: `core/` without `secret.key` (or the `PEERNOTES_SECRET_KEY` you set)
cannot be decrypted, and a key without the data is useless. If you pass the
key by environment variable instead of the file, back that up too.

Stop the server first — a live copy can be inconsistent — then copy the
whole directory:

```sh
sudo systemctl stop peernotes-server
sudo tar czf peernotes-$(date +%F).tar.gz -C /var/lib peernotes
sudo systemctl start peernotes-server
```

Docker: stop the stack (`docker compose stop peernotes`) and back up the
volume that holds `/var/lib/peernotes`.

To restore: stop the server, put the directory back, start. A backup
contains every note the server has — treat it like the server itself.

## Upgrade

Stop, update the code, install dependencies, start:

```sh
sudo systemctl stop peernotes-server
git pull
npm ci --omit=dev -w packages/server
sudo systemctl start peernotes-server
peernotes-server status
```

Docker (the image is built locally): rebuild, then bring the stack up again:

```sh
docker build -f packages/server/Dockerfile -t peernotes-server .
docker compose up -d
```

The data directory carries over between versions. Always stop before
upgrading; a live data directory is not a safe upgrade target.

## Automatic updates

Servers installed through the installer update themselves at night. The
installer adds a root systemd timer, `peernotes-update.timer`, which runs
`peernotes-server update --auto` once a night at a random time inside the
quiet hours (default **03:00–05:00 server time**):

1. Download the new version and verify it against the signed release
   manifest.
2. Check free disk space: at least **1.1 × the size of the data folder**.
   With less, the update is skipped and `disk-full` is recorded.
3. Stop the server and copy the data directory to
   `/var/lib/peernotes-backups/<version>-<timestamp>` — the **last 2 backups
   are kept**.
4. Switch to the new version and start the server.
5. Health check: within 2 minutes the control socket must answer, the engine
   must be open, and every space must have loaded.

If the health check fails, the updater rolls back to the previous version
**and the backup by itself**, and starts the server again. The failed version
is recorded and **never retried automatically**; run `peernotes-server
update` by hand if you want it anyway. The updater keeps its state in
`/var/lib/peernotes-update/state.json`, outside the data directory, so
restoring a backup does not erase it.

The running service checks for updates once a day and only reports
availability. The root updater combines the service's feed history with its
own state, keeping the highest verified version for each channel. It checks
that history again before switching versions, so an older signed feed cannot
trigger an install after either process has seen a newer version.
Every update is verified against a signature and a SHA-256 hash before installation
([how updates are verified](../user/updates.md)).

After a successful update, the updater refreshes an unmodified installer-managed
systemd service unit from the new release and reloads systemd. The update can
succeed even if the unit refresh or reload fails.

### Update settings

The settings live in `/etc/peernotes/server.env`:

| Variable                   | Meaning                                            | Default       |
| -------------------------- | -------------------------------------------------- | ------------- |
| `PEERNOTES_UPDATE_CHANNEL` | update channel, `stable` or `beta`                 | `stable`      |
| `PEERNOTES_AUTO_UPDATE`    | nightly automatic install on or off                | on            |
| `PEERNOTES_UPDATE_WINDOW`  | the quiet hours the timer picks a random time from | `03:00–05:00` |
| `PEERNOTES_UPDATE_CHECK`   | automatic daily checks on or off                   | on            |

### Manual update, rollback and status

```sh
peernotes-server update --check     # report the available version
peernotes-server update             # install now: same backup, health check and rollback
peernotes-server update --rollback  # return to the previous version and its backup
```

`peernotes-server status` shows the update state: the installed version, the
channel, any available update, and the result of the last attempt.

**Docker** has no installer layout, so it only reports updates in `status`:
pull and restart the new image yourself, as described in
[Upgrade](#upgrade). A repo checkout has no timer either; upgrade it as in
[Upgrade](#upgrade) too.

## Removing the server

**From the server itself:** `peernotes-server logout` removes the server from your
account and erases its data (`<data>/core`, the MCP token and the AI activity log;
`server.json` and `secret.key` stay so you can link it again). It asks you to type
`logout`; `--yes` skips that for scripts. A running service is asked through the control
socket and then stops with exit code 78, which the systemd unit does not restart;
disable it afterwards so it does not start unlinked at boot:
`sudo systemctl disable --now peernotes-server`. Exit codes: 0 logged out, 3 none of your
other devices received the removal (nothing erased), 4 the server is the account's only
device (nothing erased); `--force` erases in both cases.

**From another device:** on the desktop: **Settings → Account → "Your devices" → [your server] →
"Stop syncing with this device"** and confirm. Your other devices stop
accepting its edits, stop replicating new data to it, and its indexer slot
frees up. When the removal also erases the server's data, a running server
stops with exit code 78, like after `logout`.

Be clear about what removal does **not** do — there is no key rotation today,
for any device: the server keeps the account seed and every note it already
downloaded. Retiring the machine? Wipe its disk and the backups. Think it was
compromised? Treat the account as exposed — see the threat model.

## Threat model

- **Server compromise is account compromise.** The server holds the account
  seed and every space key, so whoever controls the machine can read and
  change every note and impersonate the account. Mitigate the way you would
  for a laptop: OS updates, disk encryption, no other users, no inbound
  ports.
- **The local disk is the soft spot.** The device identity is encrypted at
  rest with `secret.key` (or `PEERNOTES_SECRET_KEY`). However, the per-space
  keys cached in `core/secrets/` are plain files on every PeerNotes platform
  today — someone with the data directory can read notes even without the
  secret key. Keeping the key file on the same disk only protects against
  casual copying of `core/`; for real protection pass the key via
  `PEERNOTES_SECRET_KEY` from a secret store, and use disk encryption.
- **No key rotation exists today.** If the server is compromised, "Stop
  syncing" does not make your notes safe. The practical mitigation is to
  rotate spaces: create new spaces, move the notes there, share those with
  your people, and abandon the old spaces.
- **The MCP endpoint is the one network surface.** Every request needs the
  bearer token (constant-time compare, never logged); browsers are rejected
  (any `Origin` header → 403); the `Host` header must be allow-listed;
  requests are rate-limited (120/minute by default), capped at 4 MB and 60 s;
  `/healthz` reveals only `{"ok":true}`. A leaked token still grants whatever
  the server's space permissions and synced private marks allow. Rotate it if in doubt.
- **What stays as before:** all peer-to-peer traffic is end-to-end encrypted;
  the discovery network stores addresses, not notes.

## Troubleshooting

- **`Peers: 0` for hours, spaces never sync.** The network needs outbound
  UDP; some VPS providers block it. Allow outgoing UDP, then kick discovery
  without a restart: `sudo systemctl kill -s HUP peernotes-server` (or
  `kill -HUP <pid>`; in Docker, restart the container). If your provider
  blocks UDP entirely, the server cannot sync there.
- **`run` refuses: "not linked — run 'peernotes-server link <code>' first".**
  The server never creates its own Personal space; `init` then `link` before
  starting it. `run` exits with code **78** whenever there is no linked account
  (never linked, logged out, or erased from another device); the shipped
  systemd unit has `RestartPreventExitStatus=78`, so it stays stopped instead of
  restarting every 5 s. Docker restart policies cannot skip one exit code, so a
  container keeps being restarted (with a growing delay): stop it with
  `docker compose stop peernotes`, link again, then start it. In Docker, run
  the `init` / `link` one-off commands from the quick start before
  `docker compose up -d`.
- **"cannot decrypt" / "decryption failed" errors.** The data directory was
  initialised with a different secret key than the one you are supplying now
  (`PEERNOTES_SECRET_KEY`, `--secret-key-file`, or `<data>/secret.key`).
  Nothing is overwritten; supply the key from your backup. `init` says
  `cannot decrypt identity — wrong secret key (nothing was changed)`.
- **401 Unauthorized.** Missing or wrong bearer token. Check with
  `peernotes-server token show`; after `token rotate`, update the client
  config.
- **403 Forbidden.** Two causes: the client sent an `Origin` header —
  browsers are rejected by design, MCP clients don't — or the `Host` header
  is not allow-listed. A loopback bind only accepts `127.0.0.1` /
  `localhost` Hosts; a non-loopback bind requires
  `PEERNOTES_MCP_ALLOWED_HOSTS` (or `mcp.allowedHosts`) to contain your
  domain, e.g. `notes.example.com`.
- **`status` prints `not running`** (exit 3): the server is down. Check
  `journalctl -u peernotes-server` or `docker compose logs peernotes` — and
  remember `run` exits 78 while the account is not linked, so link
  first.
- **"another instance is already running"**: a second `run` against the same
  data directory is refused. Stale locks from dead processes are replaced
  automatically.
- **Config errors name the field** (`Config field "mcp.port" must be a
number`): fix `server.json` or the matching environment variable.
- **"data directory ... is world-writable"**: the server refuses such
  directories; `chmod 700 <data>` and retry.
