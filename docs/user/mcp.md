# PeerNotes MCP — connect an AI assistant

PeerNotes ships a local **Model Context Protocol (MCP) server** that lets an
assistant read and write your notes, and customize the whole app (themes,
settings, layouts, shortcuts, templates, smart folders) — all through the same
permissions as the desktop app. The MCP server is **off by default** in the
desktop app; enable it in **Settings → AI access**. If you run your own
always-on server ([docs/self-hosting/server.md](../self-hosting/server.md)), the same MCP endpoint is
available over HTTPS so AI clients work even when this computer is off — see
[Connect to your own server](#connect-to-your-own-server-optional) below.

- Desktop: runs on `127.0.0.1` only. Both variants require a **bearer token**.
- Per-space permissions (Off / Read / Read and write), plus separate toggles for
  "Customize appearance and settings" and "Manage templates and smart folders",
  and an "AI changes" choice: ask before each write (the default) or allow
  everything. See [Approving AI changes](#approving-ai-changes).
- Every AI change is attributed and undoable (versions + Activity log).
- **Keys, invites, codes and recovery data are never exposed.**

The server is implemented in `packages/mcp` (46 tools, resources, prompts).
It is started by the desktop app (`apps/desktop`) or, over HTTPS, by your
self-hosted always-on server (`packages/server`).

## Enabling

1. Open PeerNotes → **Settings → AI access** → turn on "Enable MCP server".
2. Note the **port** and **token** shown.
3. Point your MCP client at the HTTP transport below.

## Approving AI changes

By default the desktop **asks you before every AI change**. Reading never
asks. When an AI client wants to create, edit, move or delete something, or
change your themes or settings, PeerNotes comes to the front and shows
"Allow this AI change?" with the action and the space:

- **Allow once**: this one change goes ahead.
- **Always allow**: this change goes ahead, and that tool (for example
  `create_note`) stops asking on this computer. It still only works in spaces
  set to "Read & write".
- **Deny** (or Esc, or closing the prompt): nothing is written and the AI
  client gets an error.

If nobody answers within **45 seconds**, the change is denied. Prompts are
shown one at a time.

In **Settings → AI access → AI changes** you can switch to **Allow
everything** (no prompts; every space set to "Read & write" can be changed
freely). In "Ask before each change" mode the **Always allowed** row lists the
tools you allowed for good; **Reset** clears the list so every tool asks again.
These choices are stored on this computer only.

## Connect Claude Desktop

`claude_desktop_config.json` (Windows: `%APPDATA%\Claude\claude_desktop_config.json`, Linux: `~/.config/Claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "peernotes": {
      "type": "http",
      "url": "http://127.0.0.1:9876/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

## Connect Claude Code

`~/.claude.json` (Linux) or `%USERPROFILE%\.claude.json` (Windows):

```json
{
  "mcpServers": {
    "peernotes": {
      "type": "http",
      "url": "http://127.0.0.1:9876/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

## Connect Cursor

`~/.cursor/mcp.json` (Linux) or `%USERPROFILE%\.cursor\mcp.json` (Windows):

```json
{
  "mcpServers": {
    "peernotes": {
      "url": "http://127.0.0.1:9876/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

## Connect to your own server (optional)

If you run the self-hosted always-on server ([docs/self-hosting/server.md](../self-hosting/server.md)) —
linked to your account and running behind HTTPS (Caddy) — point your client at
`https://notes.example.com/mcp` instead of the local address. The same
config shape works for Claude Desktop, Claude Code and Cursor:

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

The token comes from the server:

```sh
peernotes-server token show
# in Docker:
docker compose exec peernotes node /app/packages/server/src/cli.ts token show
```

Rotate it with `peernotes-server token rotate` — the running server picks up
the new token immediately; update the client config afterwards.

Permissions work differently from the desktop: on the server, **the per-space
permissions are set from the desktop app** — Settings → Your account & devices → "Your
devices" → your server → **"AI access on this server"** — with Off / Read /
Read & write per space. The default is deny: until you grant a space there,
the server's MCP endpoint refuses everything. "Ask before each change" is not
offered for a server (nobody is there to approve), so grant "Read & write"
there only to spaces you are happy for an AI to change unasked. Check what the server is
enforcing with `peernotes-server mcp list`.

## stdio shim (for clients that need stdio)

A `peernotes-mcp` shim is shipped with the app (Windows `.cmd`, Linux shell
script / symlink in `/usr/bin` for deb/pacman). It forwards stdio to the HTTP
server:

```bash
peernotes-mcp            # Windows: peernotes-mcp.cmd
```

## Tools (46)

- **Notes:** `list_spaces`, `list_folder`, `get_tree`, `search_notes`, `read_note`,
  `read_note_section`, `get_backlinks`, `get_outgoing_links`, `list_tags`,
  `list_recent`, `get_daily_note`, `list_versions`, `list_attachments`,
  `read_attachment_text`, `create_note`, `update_note`, `append_to_note`,
  `insert_under_heading`, `replace_in_note`, `rename_note`, `move_note`,
  `set_note_properties`, `pin_note`, `delete_note`, `restore_version`,
  `create_folder`, `rename_folder`, `move_folder`.
- **Customization:** `get_settings`, `update_settings`, `list_themes`, `get_theme`,
  `create_theme`, `update_theme`, `apply_theme`, `list_css_snippets`,
  `create_css_snippet`, `toggle_css_snippet`, `get_layout`, `set_layout`,
  `list_shortcuts`, `set_shortcut`, `list_templates`, `create_template`,
  `list_smart_folders`, `create_smart_folder`.
- **Resources:** `peernotes://settings-schema`, `peernotes://theme-schema`,
  `peernotes://design-tokens`.
- **Prompts:** `daily_review`, `summarize_folder`, `organize_inbox`, `make_theme`.
