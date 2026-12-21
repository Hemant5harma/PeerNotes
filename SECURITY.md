# Security policy

PeerNotes handles private notes and encryption keys, so we take security
reports seriously. Thank you for taking the time to report responsibly.

## Supported versions

PeerNotes is in **beta**. Only the **latest minor release** (currently 0.2.x)
receives security fixes. Please reproduce a problem on the latest release before
reporting it.

| Version | Supported |
| ------- | --------- |
| 0.2.x   | Yes       |
| Older   | No        |

## Reporting a vulnerability

**Please do not open a public issue, Discussion or pull request for a security
problem.**

1. **Preferred:** use GitHub's private vulnerability reporting. On the
   [repository's Security tab](https://github.com/Hemant5harma/PeerNotes/security),
   choose **Report a vulnerability**. This creates a private advisory only the
   maintainers can see.
2. **Fallback:** if you cannot use GitHub, email **peernotes@hemant5harma.in**.
   Say that it is a security report in the subject line. Do not include real
   notes or other people's private data in the message.

### What to include

- What the problem is and what an attacker could do with it.
- The affected component (desktop, Android, server, core, MCP) and version.
- Steps to reproduce, or a proof of concept. A failing test is ideal.
- Your operating system and, if relevant, whether a self-hosted server is
  involved.
- Any suggested fix, and whether you want to be credited (and how).

## What to expect

PeerNotes is run by volunteers, so these are aims, not guarantees:

- We aim to **acknowledge your report within 7 days**.
- We will investigate, tell you whether we consider it a vulnerability, and keep
  you updated while we work on it.
- We follow **coordinated disclosure**: please give us a reasonable time to fix
  the issue before you publish details, and we will agree a disclosure date
  with you. We publish a GitHub security advisory and a release with the fix.
- We **credit reporters** in the advisory and the changelog unless you prefer to
  stay anonymous.
- We do not run a bug bounty.

## Scope

**In scope**

- The desktop app (Windows, macOS, Linux) and the Android app.
- `packages/core` (the sync engine, key handling, pairing, authorization of
  events), `packages/shared`, `packages/editor`.
- The server peer (`packages/server`) and its installer and Docker recipe.
- The MCP server (`packages/mcp`) and its HTTP endpoint.
- Release artefacts and build scripts in this repository.

**Out of scope**

- Vulnerabilities in third-party dependencies that are not exploitable through
  PeerNotes, or that should be reported upstream (Electron, React Native,
  Holepunch libraries and so on). Tell us if PeerNotes is exploitable through
  them.
- Social engineering of maintainers or users, and physical attacks on a device
  you already control.
- Issues that need an already compromised device, operating system or an
  unlocked device in the attacker's hands.
- Findings that only restate a documented limitation, such as "removing a member
  does not rotate keys" or the other items in the threat model's Known gaps. If
  you have a new angle on one of them, we would still like to hear it.
- Denial of service by flooding, and automated scanner output without a
  demonstrated impact.

Please test only against your own devices and data. Do not access, change or
destroy other people's notes.

## Threat model and known gaps

[`docs/security/threat-model.md`](docs/security/threat-model.md) describes what
PeerNotes protects, the trust boundaries, and the known gaps. Read it before
reporting, and use it to judge what is already known.
