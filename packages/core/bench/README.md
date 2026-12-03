# Multi-peer sync latency benchmark

The benchmark runs separate PeerNotes engine processes connected through a local
HyperDHT testnet. It measures incremental Yjs edits from immediately before
`noteUpdate` to remote delivery, and checks that every peer converges to identical
text containing every edit's token.

Run from the repository root:

```sh
npm run bench:latency -w @peernotes/core -- --peers 10
```

Or from `packages/core`:

```sh
node bench/multi-peer-latency.js --peers 3 --duration 5 --scenarios A,B
node bench/multi-peer-latency.js --peers 3 --duration 5 --scenarios A,B --no-live
```

| Flag                 | Default      | Meaning                                                                                                                      |
| -------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `--peers N`          | `10`         | Number of child peer processes, integer 2–20.                                                                                |
| `--duration SECONDS` | `20`         | Typing duration per scenario; positive, finite, at most 2147483 seconds.                                                     |
| `--file-kb KIB`      | `1024`       | Attachment size, integer 1–2097151 KiB.                                                                                      |
| `--scenarios A,B,C`  | `A,B,C`      | Comma-separated subset without duplicates: A = one typist, B = all peers typing, C = attachment. Always runs in A/B/C order. |
| `--no-live`          | Live sync on | Pass `liveSync: false` to every engine for comparison with the durable-only path.                                            |
| `--help`             |              | Print usage and exit.                                                                                                        |

Typing inserts a token every 200 ms. Each scenario reports two rows:

- **live**: send to the receiver's `note.remoteUpdate` carrying the edit. Before
  add-live-collaboration, this event comes from the durable path.
- **durable**: send to the token appearing in the receiver's `noteGet` body.
  Each receiver reads on `space.changed` and on a 250 ms timer during typing and
  convergence grace, sharing a throttle with convergence reads: at most about
  four reads per second, without overlapping reads. Sampling adds up to roughly
  250 ms to observed latency under light load.

The table reports sent, expected, delivered and missing counts, plus nearest-rank
p50/p95/p99/max over delivered samples only. Sender-local observations are excluded.
All-typing also prints live p95 by receiver. JSON in `bench/results/` includes
options (including `liveSync`), per-edit live and durable deliveries, and
`trend.firstWindowP50` / `trend.lastWindowP50`: live latency for edits sent in the
first / last four seconds of typing. These windows overlap for runs under eight
seconds. Attachment rows measure record visibility and complete byte retrieval
separately, polling every 50 ms.

Typing has a 30-second convergence grace window after writes finish; scenarios
are separated by three seconds. The overall timeout is ten minutes. Exit code 0
means note convergence passed (or no typing scenario ran); errors, timeout or
failed convergence exit 1. Missing measured deliveries alone do not change the
exit code, so inspect those columns too. Temporary peer storage is cleaned up.

**Limitation:** this is a loopback testnet on one machine, with no simulated
network delay. All peers share its CPU and storage; these results do not measure
real WAN latency or NAT connectivity.

## Baseline (before add-live-collaboration)

Measured 2026-11-22 on an 8-thread Intel Core i7-1185G7. Typing measurements below
use the original `note.remoteUpdate` measurement (now called live), with 20 seconds
of typing and a 200 ms edit cadence.

| Scenario                                                  | p50 ms | p95 ms | p99 ms | max ms | Delivered / expected |
| --------------------------------------------------------- | -----: | -----: | -----: | -----: | -------------------: |
| 10 peers, one typist                                      |     23 |     50 |    243 |    315 |            882 / 882 |
| 5 peers, all typing                                       |    246 |    642 |    862 |    988 |          1924 / 1924 |
| 10 peers, all typing                                      |  13299 |  22440 |  23489 |  24039 |          7623 / 7623 |
| 10 peers, 1 MiB attachment record, right after all typing |  21044 |  26666 |      — |      — |                    — |
| Same attachment, complete bytes                           |  21194 |  27803 |      — |      — |                    — |

With ten peers all typing, latency grew from about 2.6 seconds for edits sent at
+0 seconds to about 19 seconds for edits sent at +18 seconds.

| CPU profile: 10 peers typing       | CPU share |
| ---------------------------------- | --------: |
| hypercore                          |       22% |
| rocksdb-native + hypercore-storage |       14% |
| hyperbee                           |       11% |
| sodium                             |        5% |
| autobase                           |        3% |
| yjs                                |        2% |
| packages/core/lib                  |        1% |

## After add-live-collaboration

Measured on 2026-11-23 on the same machine (8-thread i7-1185G7). Every peer is
its own process on one loopback testnet, so 10 peers share 8 CPU threads. These
are full A,B,C runs at 20 s per typing scenario. "Live" is edit → the
receiver's `note.remoteUpdate`. "Durable" is edit → the token is visible in the
receiver's `notes.get` body.

| Scenario (10 peers)                   | Live sync on: p50 / p95 / p99 (ms) | `--no-live`: p50 / p95 / p99 (ms) | Before the change: p50 / p95 |
| ------------------------------------- | ---------------------------------- | --------------------------------- | ---------------------------- |
| one typist, live                      | 4 / 7 / 116                        | 22 / 33 / 52                      | 23 / 50                      |
| one typist, durable                   | 1748 / 3175 / 3342                 | 162 / 282 / 410                   | –                            |
| all typing, live                      | **11 / 530 / 1244**                | 19379 / 39446 / 42081             | 13299 / 22440                |
| all typing, durable                   | 2632 / 4703 / 5667                 | 19651 / 39658 / 42257             | –                            |
| 1 MiB attachment, bytes on every peer | 424 / 431                          | 303 / 8307                        | 21194 / 27803                |

All runs: 0 missing deliveries, convergence PASS. The live trend for all
typing (p50 of edits sent in the first 4 s vs the last 4 s) was 8 → 91 ms with
live sync on, and 3895 → 37381 ms with it off.

With **6 peers** (fewer processes than CPU threads), all typing, live sync on:
p50 5 ms, p95 34 ms, p99 213 ms. The trend was 6 → 4 ms and durable p95 was
3307 ms.

Reading the results:

- The live path removes the backlog. With 10 typists, the median edit reaches
  every peer in about 11 ms.
- The 10-peer p95/p99 tail (530 / 1244 ms) comes from CPU contention: 10 engine
  processes on 8 threads, each applying the durable commits of the other 9.
  The same run with 6 peers is well inside the 150 ms target. Real devices each
  have their own CPU. A one-machine benchmark cannot show the per-device limit
  for 10 typists.
- `--no-live` is the old one-commit-per-flush path, plus this change's apply
  batching, `ys/` compaction and per-keystroke excerpt removal. Those changes
  alone help up to about 5 typists (p50 246 → 78 ms) but not 10.
