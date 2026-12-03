# ADR 0002: Yjs for note content

Status: Accepted

_Reconstructed after the fact from the code and the docs. The alternatives that
were weighed at the time were not recorded._

## Context

Two devices can edit the same note while offline or at the same moment, and the
result must keep both edits. Last-writer-wins on the whole text, which the
earlier v1 model used for note heads, loses one side's work. The editor also
shows live remote changes (and live cursors) while you type, and edits must
reach another device within about two seconds when both are online
(see [architecture](../developers/architecture.md)).

## Decision

Store each note body as a [Yjs](https://github.com/yjs/yjs) document with one
`Y.Text`, and carry the document as a sequence of Yjs updates:

- Each edit is a `note.update` event holding a compressed Yjs update
  (`packages/core/lib/schema.js`, `apply.js`).
- The text is rebuilt by merging all of a note's updates on read, in any order
  (`lib/reader.js`). Yjs makes the merge commutative, so concurrent edits merge
  at character level without duplication.
- The editor (CodeMirror 6, `packages/editor`) binds to the same Yjs document,
  so a remote update is applied incrementally instead of replacing the text.
- Everything that is not note text (names, order, labels, settings) uses
  last-writer-wins registers stamped by timestamp, writer and event id, not Yjs.

## Consequences

- Concurrent edits to one note merge cleanly; typing syncs as small deltas.
- Updates accumulate in the log and are merged on every read. Until log
  trimming or snapshot compaction exists, long-lived notes cost more to open;
  there is a `ys/` snapshot fallback and a cap on automatic versions
  (`MAX_AUTO_VERSIONS`).
- Because anyone with write access can append an update, input is bounded:
  compressed and inflated size caps apply (`lib/inflate.js`), and an over-cap
  note fails with `NOTE_TOO_LARGE` rather than exhausting memory.
- Deleted text stays in the Yjs history, and history is replicated to every
  member.
- Named and automatic version history is stored separately as `note.version`
  events, not derived from Yjs history.
- Yjs ties the document format to a library version; `yjs` and `lib0` are pinned.
