# PeerNotes documentation

## Using PeerNotes (`user/`)

- [Getting started](user/getting-started.md): install, first run, the recovery phrase, linking a device and sharing a space.
- [Install guide](user/install.md): what the installers do, manual downloads and uninstalling.
- [Your devices and sharing](user/accounts-and-sharing.md): add your own devices, share a space and choose roles.
- [Privacy](user/privacy.md): what the app does and does not do with your data.
- [Git backup](user/backup.md): opt-in backup of your notes to a private Git repository.
- [Pen drawing (beta)](user/pen-drawing.md): draw and edit pictures in notes on Android.
- [Handwritten notes](user/handwriting.md): write on plain, ruled, dotted or grid paper and sync editable pages.
- [Themes](user/themes.md): how themes work, palette sources and contrast adjustments.
- [Search on Android](user/search.md): find notes and jump to the matching line.
- [Updates](user/updates.md): how the apps update, and the stable and beta channels.
- [Linux install](user/linux.md): install, run and verify on Linux and Omarchy.
- [AI writing help](user/ai-writing.md): revise, summarise or translate notes with a provider you choose.
- [MCP: connect an AI assistant](user/mcp.md): the local Model Context Protocol server.

## Self-hosting (`self-hosting/`)

- [Server](self-hosting/server.md): run your own always-on peer (install, Docker, systemd, security, backup).

## Contributing (`developers/`)

- [Contributing](../CONTRIBUTING.md): setup, contribution flow, commits, DCO and pull requests.
- [Architecture](developers/architecture.md): components, data model, sync flow and build outputs.
- [Workflow](developers/workflow.md): how changes are agreed, built and shipped.
- [Releasing](developers/releasing.md): versions, tags and the release pipeline.
- [Test baseline](developers/test-baseline.md): which tests pass today.
- [Test matrix](developers/test-matrix.md): manual real-device acceptance checklist.
- [Manual checks](developers/manual-checks.md): device, release and design checks still open for features that are already built.
- [Accounts](developers/accounts.md): one identity and a 24-word recovery phrase.
- [Note history, excerpts and the daily note](developers/note-history.md): engine design notes.

## Security (`security/`)

- [Threat model](security/threat-model.md): assets, trust boundaries, encryption, pairing, the server and MCP, known gaps. To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## Architecture decisions (`adr/`)

- [Index of ADRs](adr/README.md): [Holepunch stack](adr/0001-holepunch-stack.md), [Yjs for note content](adr/0002-yjs-for-note-content.md), [Bare worklet on mobile](adr/0003-bare-worklet-on-mobile.md), [Note storage growth](adr/0004-note-storage-growth.md).

## Project

- [Code of Conduct](../CODE_OF_CONDUCT.md), [Support](../SUPPORT.md), [Governance](../GOVERNANCE.md), [Security policy](../SECURITY.md), [Changelog](../CHANGELOG.md).

What each feature does is described in the [user guides](user/) and the developer pages above.
