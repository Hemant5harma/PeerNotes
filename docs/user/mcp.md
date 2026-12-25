# Connect desktop assistants to PeerNotes with MCP

To use your ChatGPT plan inside PeerNotes, see [AI writing](ai-writing.md#use-a-chatgpt-plan). No MCP setup is needed for that.

Ask an external assistant to save the action items from a conversation, find a plan, or add a deadline. PeerNotes must be running on this computer. The connection is off by default. The assistant can send what it reads to its provider.

For a handwritten note, text tools can find the title and see “Handwritten note” in place of the body. Each desktop connection can request a [saved page image](#share-saved-handwriting) only with your separate permission. Mark a note private to hide its title and pages.

## Protect private notes first

Right-click a note or folder in PeerNotes Desktop and choose **Make private from AI**. A lock appears next to it. The mark protects this account’s AI access and built-in AI writing. It does not change who can open a shared note in PeerNotes.

- **Private always wins.** Even with write access to the entire space or an explicit grant on a subfolder, the assistant cannot see a private note or anything inside a private folder. This applies to titles, search, recent notes, direct IDs and changes.
- Marks follow item IDs through renames, moves and restores. Moving an item out of a private folder on this updated client gives it its own mark. Removing a folder’s mark leaves individual marks in place. Use **Remove AI privacy** in PeerNotes to lift an individual mark. A lock inherited from a folder must be managed on that folder.
- Marks sync through your Personal space. They apply here when saved and on other updated devices when they sync. Upgrade any self-hosted server and other devices before enabling their AI features. Disable older endpoints or ones that cannot sync. Other members control their own copies.
- A mark cannot retract text a provider already received or protect copies pasted into allowed notes. Screen sharing, broad filesystem permissions and other apps’ tools are separate from PeerNotes.

## Connect on this computer

1. Open **Settings → AI access** and turn on **Connect desktop assistants**. Choose **ChatGPT Desktop**, **Claude Desktop** or **Other MCP client**, then select its connect button. This creates a separate key with no access to notes.
2. Use **Test connection** to check the local PeerNotes server. Follow the matching setup below. Use **Copy key** only for the assistant’s local settings. Never paste the key into chat. PeerNotes clears the clipboard after 60 seconds if it still contains that key. Clipboard history and other apps may retain it.
3. After setup, ask the assistant to list the accessible PeerNotes spaces. Check **Last request** in PeerNotes. An empty result is expected before you grant access.
4. Set permissions and check **What … can see in this space**. Repeat for the other assistant if needed.

**Upgrading from the old AI access setting?** The previous shared token, space grants and blanket approvals are retired. Review your private marks, reconnect each client and choose new grants. Disconnecting deletes that client’s key and grants. Switching off AI access disconnects all assistants and cancels pending desktop changes. If the OS keystore is unavailable, you must reconnect after restarting PeerNotes.

### Other MCP client

Choose **Other MCP client → Connect MCP**. Use one client per key. Disconnect before changing clients to revoke the old key and grants. The earlier local Codex-specific connection is retired. Reconnect it here if you used that build.

1. Install Node.js. In the assistant's personal MCP settings, create a local STDIO server named `peernotes`.
2. Set the command to `node`. Choose **Copy helper path** in PeerNotes. Add that full path as one argument, then add `mcp` as the second argument.
3. Use **Copy key** to supply `PEERNOTES_MCP_TOKEN` in the assistant’s protected environment. Keep it out of commands saved in shell history, shared configuration and project files. Anyone with the key can use its grants while the connection is active.
4. Leave **Whole space** off and grant **Read only** on one test folder. Restart your assistant, then ask it to find a note there via PeerNotes MCP.

![Other MCP client with read-only access to Lessons and optional handwriting access enabled](../assets/mcp-permissions.png)

For example, in a [Codex MCP configuration](https://developers.openai.com/codex/mcp/) you can use the block below. Replace the path, set the environment variable outside the file, and remove any older PeerNotes block. This example limits the assistant to five read tools.

```toml
[mcp_servers.peernotes]
command = "node"
args = ["/absolute/path/to/peernotes-mcp.cjs", "mcp"]
env_vars = ["PEERNOTES_MCP_TOKEN"]
enabled_tools = ["list_spaces", "get_tree", "search_notes", "read_note", "read_handwriting_page"]
```

The helper communicates with the running desktop app over loopback and never opens your note files. PeerNotes cannot restrict the assistant's other tools. For exclusive MCP access, use an isolated environment that denies access to PeerNotes data and backups. Disable independent file, shell and desktop tools and keep the connection key out of subprocesses. Read-only filesystem access still permits reads.

### ChatGPT Desktop

Use a desktop thread with [local MCP support](https://learn.chatgpt.com/docs/extend/mcp#connect-an-existing-mcp-server) and Node.js available.

1. In ChatGPT, open **Settings → MCP servers → Add server**. Name it `peernotes` and select **STDIO**.
2. Set the command to `node`. In PeerNotes, choose **Copy helper path**. Paste the full path as a single argument, including any spaces.
3. In the server’s environment settings, set `PEERNOTES_CHATGPT_TOKEN` to the ChatGPT connection key. Save and restart the server. Keep the key out of shared or project configuration.
4. Use a local thread to try “List my PeerNotes spaces.”

**Show plugin** reveals `peernotes-chatgpt.zip`, a local [desktop plugin package](https://developers.openai.com/plugins/deploy/desktop-only) containing the same helper and the PeerNotes skill. Use it with a plugin host that supports local packages and forwards the connection variable. If the host does not support this, use the STDIO setup above. Configure just one copy of the server. **Show skill** also provides the instructions as a separate ZIP for hosts that accept custom skills. A web-only thread cannot start the helper.

### Claude Desktop

1. Choose **Show extension** and open `peernotes-claude.mcpb` in [Claude Desktop Extensions](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop).
2. Install the extension and paste the Claude key in its **PeerNotes connection key** field. Enable it.
3. Optionally choose **Show skill** and upload `peernotes-skill.zip` under [Claude Skills](https://support.claude.com/en/articles/12512180-use-skills-in-claude). The skill contains instructions only. The extension supplies the tools.

## Share saved handwriting

Turn on **Allow this assistant to read handwritten pages** for the selected desktop connection. It starts off and applies to every readable location for that connection. Check the access preview and mark sensitive notes private first. Restart the assistant to refresh its tools.

Try “Use only PeerNotes MCP. Find my test note by title and transcribe page 1. Mark uncertain words.” Check **Recent activity**. Turning off handwriting, making a note private or disconnecting blocks future requests. It cannot recall an image already shared.

The page tool returns one saved page as a PNG plus its page number and count. It excludes live previews, erased strokes, author identifiers and raw ink records. Wait for edits to save and sync before retrying. Oversized or invalid pages may be refused. The assistant may send images to its provider. Use a model that accepts images and check the result against the original.

## Choose access

Select a space for the current assistant. **Whole space** starts **Off**. Set a single folder to **Read only** or **Read & write** to share just that folder and its descendants. **Inherit** follows the closest folder rule, then the whole-space setting. An explicit folder rule still applies when the whole-space setting is Off. Check the preview or disconnect to revoke all grants. Your own space role also limits what the assistant can do.

For new notes choose a writable folder under **Save new notes to**. Each assistant has one optional destination. Name the space and folder in your request if you have more than one match. Without a valid destination the assistant needs a folder from you.

Try “Save the decisions from this chat in Work → Projects → Launch.” Check the assistant, folder path, title and proposed text. **Allow once** approves that change only. **Deny**, closing the prompt or waiting 45 seconds cancels it. A changed or private target blocks the save. Ask for a fresh proposal after a conflict. Review **Recent activity** and the note’s version history to check a change.

## Available tools

| Purpose                            | Tools                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------- |
| Find allowed locations             | `list_spaces`, `get_tree`, `list_folder`                                        |
| Find and read notes                | `search_notes`, `list_recent`, `read_note`                                      |
| Read a saved page (desktop opt-in) | `read_handwriting_page` with `spaceId`, `noteId` and `pageNumber` starting at 1 |
| Propose a change                   | `create_note`, `append_to_note`, `update_note`                                  |

The assistant sees placeholders for wiki links, PeerNotes links and attachments. It can append to a note with hidden links, but cannot replace the whole text of that note. There are no tools for history, attachments, deletion, moves, bulk changes, settings or permissions. The local helper uses authenticated requests to `http://127.0.0.1:9876/mcp`. It needs no public URL or access to your note files.

## Optional self-hosted server

The [server endpoint](../self-hosting/server.md) has its own bearer token and whole-space grants, independent of desktop connections. It has no page image tool. Manage it under **Settings → Your account & devices → Your devices → your server → AI access on this server**. It starts with no access and uses the same private marks after sync. There is no desktop prompt for server writes. Grant write access there only if you want unattended edits. Check effective grants with `peernotes-server mcp list`. Rotate the server key with `peernotes-server token rotate` and update clients using that server.
