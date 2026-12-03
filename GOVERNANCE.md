# Governance

PeerNotes is a small, maintainer-led open-source project. This page says how
decisions are made so that contributors know what to expect. It will change as
the project grows.

## Roles

- **Users and contributors.** Anyone who uses PeerNotes, reports issues,
  discusses, reviews, or sends changes under the [contribution terms](CONTRIBUTING.md)
  (DCO sign-off, Apache-2.0).
- **Maintainers.** People with write access who review and merge pull requests,
  triage issues, cut releases and enforce the [Code of Conduct](CODE_OF_CONDUCT.md).
  The default code owner is `@Hemant5harma` (see [`.github/CODEOWNERS`](.github/CODEOWNERS)).
- **Repository owner.** `@Hemant5harma` administers the public repository under
  the owner's GitHub account.

## How decisions are made

- **Day to day:** by pull request. A change needs approval from a maintainer who
  is not its author, and a passing `npm test`.
- **Features and behaviour changes:** start as an issue (the feature request
  template) where the approach is agreed in the open, then arrive as a pull
  request. A maintainer agrees the approach before code is written. See
  [`docs/developers/workflow.md`](docs/developers/workflow.md).
- **Big or hard-to-reverse design choices:** also recorded as an
  [ADR](docs/adr/README.md).
- **Disagreement:** we aim for consensus among the maintainers in the pull
  request or issue. If that fails, the maintainers decide by majority; with only
  two maintainers a tie is resolved in favour of the more conservative option
  (not changing the behaviour, the licence or the security model).
- **Security and conduct reports** are handled privately by the maintainers; see
  [SECURITY.md](SECURITY.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- **Licence changes** and changes to the contribution terms need the agreement
  of all maintainers and public notice in an issue.

## Becoming a maintainer

There is no fixed quota or timeline. Maintainers are invited by the existing
maintainers after a sustained period of good contributions: quality changes,
thoughtful reviews, helping others, and living the Code of Conduct. You can also
ask. Maintainers who are no longer active may be moved to emeritus status
(listed with thanks, without access); they can return on request.

## Trademark

The source code is Apache-2.0. The PeerNotes name and logo are covered by the
[trademark policy](TRADEMARKS.md): forks must rename, and unmodified builds may
keep the name.

## Changes to this document

Governance changes are proposed by pull request and need the agreement of the
maintainers.
