# Architecture decision records

Short records of the big design choices. Each one has a status, the context,
the decision and the consequences. The first four were **reconstructed after
the fact** from the docs, the history and the code; they are
not contemporaneous notes, and where the original alternatives were not
recorded they say so.

| ADR                                    | Title                                       | Status   |
| -------------------------------------- | ------------------------------------------- | -------- |
| [0001](0001-holepunch-stack.md)        | Build sync on the Holepunch stack           | Accepted |
| [0002](0002-yjs-for-note-content.md)   | Yjs for note content                        | Accepted |
| [0003](0003-bare-worklet-on-mobile.md) | Run the engine in a Bare worklet on Android | Accepted |
| [0004](0004-note-storage-growth.md)    | Stop note storage growing with every edit   | Proposed |

## Writing a new ADR

Large or hard-to-reverse decisions get an ADR, written in the same pull
request as the change (usually next to the issue that agreed the approach). Copy the layout
of an existing record: Status, Context, Decision, Consequences. Number it with
the next free four-digit number, and never rewrite an accepted record: add a new
one that supersedes it.
