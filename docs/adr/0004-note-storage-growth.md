# ADR 0004: Stop note storage growing with every edit

Status: Proposed (part 1 implemented; part 2 is a design, not built)

## Context

Every accepted `note.update` does two writes to the space view
(`packages/core/lib/apply.js`, the `note.update` case and `compactNote`):

1. `yu/<note>/<eventId>`: the update itself (small).
2. `ys/<note>`: the whole note, rebuilt by inflating the previous snapshot,
   merging the update and deflating again.

Hyperbee is append-only, so every old `ys/` copy stays in the view core. Each
edit costs roughly the size of the whole compressed note. A 150 KB note with
200 small edits grew its view from 0.32 MB to 24 MB.

The obvious fix (stop rewriting `ys/` on every update) changes what `apply`
writes, and that is not safe on its own:

- **Indexers must agree byte for byte.** Autobase indexers sign the view they
  build (`autobase/lib/apply-state.js`, `system.js`). If a 0.1.x indexer writes
  `ys/` on every update and a newer one does not, they build different blocks
  from the same log and their checkpoints never agree.
- **Old readers trust `ys/`.** `reader.loadNoteDoc` (`lib/reader.js`) returns
  `ys/` as-is when it exists. An old device that fast-forwards to a view built
  by new code would show the text frozen at the last `ys/` write, with no error.
- **Spaces are shared between devices on different versions**, and nothing
  forces everyone to update at once.

Two things already exist that the design builds on:

- Events carry a version `v`. A build that sees `v > SCHEMA_VERSION`
  (currently 4) stops applying at that point in the log and raises
  `UPDATE_REQUIRED` (`apply.js`, `schema.js`). Every old peer stops at the same
  log position, so it never applies anything after it.
- Devices report their app and schema version over the versions channel
  (`lib/versions.js`). It is self-reported and grants nothing, but it tells an
  admin who still runs old code.

## Decision

### Part 1, now: commit big notes less often (implemented)

The editor already batches keystrokes into one `note.update` (1 s idle, 3 s
continuous, 64 KiB pending; `core.js` `_scheduleCommit`). For notes larger than
16 KiB both deadlines are multiplied by `note size / 16 KiB`, capped at 10×
(10 s idle, 30 s continuous). The size is the note's encoded state in the
document cache (`DocCache.size`). Constants: `COMMIT_SCALE_BYTES`,
`COMMIT_MAX_SCALE`.

This is safe for mixed versions because it changes only **when** a writer
appends a `note.update`, never what `apply` does with one. A merged update of
several keystrokes is already what every version writes and applies today.

What does not change:

- Peers with the note open still get each keystroke within 50 ms over the live
  channel.
- A crash loses nothing: pending edits are in the local journal.
- Note close, suspend, engine close, version save, delete and text/AI/restore
  writes still commit at once. So does 64 KiB of pending edits.

What does change (a behaviour change, to be stated in the pull request): for a
big note, peers that are not on the live channel (offline, older builds, the
server) see an edit up to 10 s after typing stops instead of 1 s, or up to 30 s
into continuous typing instead of 3 s.

Measured in `test/commit-batch.test.js` (150 KB note, 20 edits 30 ms apart,
timings scaled 50:1): 20 commits and 2.70 MB of view growth without scaling,
2 commits and 0.27 MB with it.

This only divides the growth by up to 10. Each commit still writes the whole
note. Part 2 removes the cause.

### Part 2, later: snapshot plus sequence-keyed tail behind a format gate

#### Activation (the format boundary)

- A new event `space.format { format: 2 }`, written with `v: 5`. The build
  that ships part 2 sets `SCHEMA_VERSION` to 5.
- Ship in two steps:
  1. **Release A** can read and apply format 2 but never writes the event.
  2. Activation is offered (or done automatically) only when the versions
     channel shows every active device of the space, and at least every
     indexer, at schema ≥ 5. Only an admin's device writes the event.
- Every 0.1.x peer stops at the activation event with `UPDATE_REQUIRED` (the
  existing update-required screen), so no old code ever applies a format-2
  update. Old and new indexers therefore never sign different views of the
  same log.
- If a version report was wrong and an old indexer is still around, the cost is
  liveness, not divergence: that indexer stops signing until it updates.
  Checkpoints stall if old indexers are a majority; the activation precondition
  is there to avoid that.
- `apply` records the format in the view (`meta.format = 2`) when it applies the
  event. From that point in the log, `note.update` uses the format-2 rules
  below. Autobase may reorder and re-apply; the result is still a pure function
  of the ordered log, because the format is view state.

#### Data format after activation

For each `note.update` on note `n` (with the note record's existing counter
`seq`, already incremented on every update):

| Key                    | Value                                          | Written                     |
| ---------------------- | ---------------------------------------------- | --------------------------- |
| `yu/<n>/<eventId>`     | `{ update, z }`, as today                      | every update                |
| `yt/<n>/<seq, 16 hex>` | `eventId`                                      | every update                |
| `yz/<n>`               | `{ update, z, upTo }`: full state up to `upTo` | when the tail is big enough |
| `ys/<n>`               | deleted on the note's first format-2 update    | once                        |

- `yu/` stays the source of truth and keeps its shape, so nothing that reads it
  changes. It costs what it costs today: the size of the edit.
- `yt/` is a small index in log order. `yu/` keys use random event ids
  (`ids.js`), so they cannot be range-read "after the snapshot"; `yt/` can.
- `yz/` is the new snapshot. `upTo` lives inside the same value, so the
  snapshot and its watermark change in one `put`: atomic, and no separate
  watermark record can disagree with it.
- **Compaction** happens in `apply`, deterministically, when the tail since
  `upTo` reaches 64 updates or its stored bytes reach the larger of 64 KiB and
  the current `yz/` size. The tail counters go in the note record (it is
  rewritten on every update anyway). Merging is the same `Y.mergeUpdates` as
  today, then the `yt/` entries up to the new `upTo` are deleted. Tying the
  threshold to the snapshot size makes the snapshot cost amortised: total
  storage stays within a small constant of the edits themselves.
- **First touch.** The first format-2 update of a note that has a legacy `ys/`
  starts `yz/` from it (or from all `yu/` records, as `compactNote` does now),
  with `upTo` set to the update before, and deletes `ys/`.
- **Caps and bad data keep today's meaning.** If a merge would pass
  `MAX_NOTE_TOTAL_INFLATED` or a stored update is malformed, compaction is
  skipped: `yz/` and the tail stay as they are and the update is still accepted.
  Reads then fail with `NOTE_TOO_LARGE` (or the same error as the legacy path)
  rather than show text that is missing accepted updates.

Old blocks stay in the core (Hyperbee cannot free them). This design stops the
growth; it does not reclaim space already used. Reclaiming it would need view
truncation or local block clearing and is out of scope.

#### Reader

`reader.loadNoteDoc`:

1. If `yz/<n>` exists: start from it, then read `yt/<n>/` after `upTo` in order,
   look up each `yu/` record, and merge. Same per-update and total caps as now.
2. Else if `ys/<n>` exists: as today (a note not touched since activation).
3. Else: merge all `yu/` records, as today.

An old 0.1.x device that fast-forwards to a format-2 view finds no `ys/` for any
note edited after activation, so it falls back to merging every `yu/` record.
That is slower, but the text is right: format 2 never leaves an old reader
looking at a stale snapshot. Notes untouched since activation still have a
correct `ys/`.

#### Tests part 2 needs

- **Determinism across indexers**: two (and three) format-2 writers interleave
  updates, some across the activation event; all indexers build byte-identical
  views and reach the same signed length.
- **Mixed versions stop cleanly**: a peer with `SCHEMA_VERSION` 4 stops at the
  activation event with `UPDATE_REQUIRED` and applies nothing after it; a peer at
  5 continues.
- **Old reader is never stale**: build a format-2 view, read it with the 0.1.x
  `loadNoteDoc` (kept as a test fixture), and get the current text.
- **Watermark**: the reader result equals a merge of all `yu/` records after
  every update, before and after each compaction, and after a re-apply that
  truncates the view mid-tail.
- **Growth**: the 150 KB / 200-edit case stays within a small multiple of the
  edit bytes (target: under 2 MB, from 24 MB).
- **Activation precondition**: not offered while any active device reports
  schema < 5 or has no report; only an admin can write it.
- **`test/compaction.test.js` guarantees, under format 2**: three real writers
  with 201 interleaved updates match the merge of all `yu/`; first touch includes
  every legacy record; an over-cap merge keeps `NOTE_TOO_LARGE` reads; bad or
  over-inflated updates stay accepted and do not hide later ones; snapshots use
  the total-note inflation cap; the reader caps compressed and uncompressed
  snapshots.

## Alternatives considered

- **Change `apply` without a gate** (the 0.1.1 audit finding). Rejected: mixed
  indexers diverge, and fast-forwarded old readers show stale text.
- **Keep `ys/` but write it less often, with no other change.** Old readers would
  read a stale `ys/`; it is the same problem with a different trigger.
- **Gate on the app version alone (no event).** Peers would switch at different
  log positions, so the view would depend on when each one updated: not
  deterministic.

## Consequences

- Part 1 ships now, cuts growth up to 10× for big notes and delays non-live
  replication of big notes by up to 10 s / 30 s.
- Part 2 needs two releases and a space-level, admin-triggered activation, and
  it ends support for 0.1.x devices in that space (they see "Update required").
- After part 2, each edit costs about its own size plus a small amortised share
  of the snapshot, independent of the note's size.
