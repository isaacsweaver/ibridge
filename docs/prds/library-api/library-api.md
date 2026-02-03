ID=PRD-library-api | Status=approved | Size=L | Deps=[macOS(Messages.app, Mail.app), better-sqlite3, osascript]

Problem: WHAT | Provide an in-process Node/TS library API that exposes 1:1 parity with the existing iBridge iMessage CLI capabilities.
Problem: WHO  | Parent Node applications that need to control iBridge lifecycle, send messages, manage users, and consume events programmatically.
Problem: WHY  | The current CLI/daemon shape is awkward and higher-risk to embed; a library API enables safe, embedded defaults and predictable integration.

Scope:
IN [x] In-process Node/TS SDK exporting subpath `ibridge/imessage`
IN [x] Full CLI capability parity (lifecycle, send, users CRUD/enable/disable/list)
IN [x] Event consumption via `AsyncIterable`
IN [x] Constructor-only configuration; optional transport integration
IN [x] Library defaults to silent (no stdout/file output)
IN [x] `stateDir` is required for all library usage
IN [x] CLI can be a thin wrapper over the engine while preserving CLI behavior

OUT [ ] Daemon/IPC requirement
OUT [ ] Cross-process protocol
OUT [ ] UI/framework adapters
OUT [ ] New features beyond existing CLI behavior
OUT [ ] Implicit disk/log side effects in library mode

Requirements:
| ID | Requirement | Priority | GIVEN/WHEN/THEN |
| --- | --- | --- | --- |
| REQ-001 | Export a stable in-process entrypoint `ibridge/imessage` that can be imported from Node (TS/JS) | P0 | GIVEN a parent app imports the library WHEN it constructs the bridge THEN no CLI process/spawn is required to use core capabilities |
| REQ-002 | Provide explicit lifecycle control (`start()`, `stop()`) for the iMessage bridge engine | P0 | GIVEN a constructed bridge WHEN `start()` is called THEN it begins processing; WHEN `stop()` is called THEN it stops processing and releases resources |
| REQ-003 | Provide an `events(): AsyncIterable<IMessageEvent>` surface for consumers | P0 | GIVEN the bridge is started WHEN events occur THEN consumers can iterate them via `for await` without polling |
| REQ-004 | Provide send capability equivalent to the CLI send behavior | P0 | GIVEN valid send arguments WHEN `send({ to, text })` is called THEN the message is sent via Messages.app automation and an outbound event is produced |
| REQ-005 | Provide user management parity with the CLI: add, remove, list, enable, disable | P0 | GIVEN user operations are performed WHEN invoked THEN changes persist in the bridge state and affect runtime behavior deterministically |
| REQ-006 | Require `stateDir` at construction and never write state outside of it | P0 | GIVEN a bridge is constructed WHEN `stateDir` is missing or invalid THEN construction fails; WHEN valid THEN all persistent state is scoped under `stateDir` |
| REQ-007 | Default to silent behavior (no stdout/file logging, no implicit transports) | P0 | GIVEN a bridge is used with default config WHEN it runs and produces events THEN nothing is written to stdout or files unless the caller opts in |
| REQ-008 | Support optional transport(s) that mirror events to sinks (stdout, file, custom) without changing the primary `AsyncIterable` behavior | P1 | GIVEN transports are configured WHEN events occur THEN transports receive the same events; WHEN no transports configured THEN only `events()` is active |
| REQ-009 | Constructor-only configuration (immutable runtime config) | P1 | GIVEN a bridge is constructed WHEN running THEN runtime mutation of config is not required for correct operation (reconfiguration requires constructing a new instance) |
| REQ-010 | Preserve existing CLI behavior by allowing the CLI to wrap the engine and map CLI flags/env to engine config | P0 | GIVEN the CLI uses the engine WHEN invoked with existing flags/env THEN observable CLI behavior remains equivalent to today |
| REQ-011 | Fail fast on actionable startup errors (permissions/prereqs) with library-safe error surfaces | P0 | GIVEN required macOS permissions/prerequisites are missing WHEN `start()` is called THEN it rejects with an actionable, user-facing error without partial startup |
| REQ-012 | Contain runtime failures and surface them as structured events or errors without crashing the host process | P0 | GIVEN an intermittent runtime failure occurs WHEN processing messages THEN the bridge continues running (where safe) and emits/returns an error signal that can be handled |
| REQ-013 | Provide typed event shapes with stable identifiers and timestamps consistent with CLI events | P1 | GIVEN an event is emitted WHEN consumed THEN it includes stable ids/timestamps and required metadata to correlate with existing CLI event semantics |
| REQ-014 | Support deterministic testing for core behaviors via dependency injection (clock, chat db reader, senders/transports) | P1 | GIVEN tests run in CI WHEN using fakes/injected deps THEN core behaviors are deterministic and do not require macOS apps/permissions |
| REQ-015 | Ensure library mode has no implicit disk/log side effects beyond `stateDir` and only when explicitly started | P0 | GIVEN a bridge is constructed but not started WHEN the process runs THEN no disk writes/logs occur; GIVEN started WHEN persisting state THEN writes are confined to `stateDir` |

Stories:
| ID | Story | Requirements | Acceptance Criteria |
| --- | --- | --- | --- |
| US-001 | As a parent app I want to construct a bridge with explicit `stateDir` so I control all persistence locations | REQ-001,REQ-006,REQ-015 | ACs: missing/invalid `stateDir` fails early; state created only under `stateDir`; no writes before `start()` |
| US-002 | As a parent app I want to start/stop the bridge in-process so I can manage lifecycle alongside my app | REQ-002,REQ-011 | ACs: `start()` begins processing; `stop()` stops and releases resources; startup failures are actionable |
| US-003 | As a parent app I want to consume iMessage activity via `AsyncIterable` so I can react to events in my own control flow | REQ-003,REQ-013 | ACs: events can be iterated with backpressure; event shapes are typed and stable |
| US-004 | As a parent app I want to send an iMessage programmatically so I can notify users without spawning the CLI | REQ-004 | ACs: send succeeds with valid inputs; failures surface as actionable errors/events |
| US-005 | As a parent app I want to manage allowlisted users via the library so I can build admin UI/flows | REQ-005 | ACs: add/remove/list/enable/disable are available; changes persist and affect runtime |
| US-006 | As an embedding app I want the library to be silent by default so it does not leak PII to stdout/files | REQ-007,REQ-015 | ACs: default config produces no stdout/file output; caller can opt into transports explicitly |
| US-007 | As a CLI maintainer I want the CLI to wrap the engine so behavior stays consistent and code paths stay aligned | REQ-010,REQ-008,REQ-013 | ACs: CLI can be implemented as thin wrapper; CLI transports can be enabled without impacting library defaults |
| US-008 | As a maintainer I want deterministic tests for core behaviors so changes are safe without requiring macOS automation in CI | REQ-014,REQ-012 | ACs: tests run without Messages/Mail; runtime error paths are covered deterministically |

Success:
- SDK can replace the CLI for embedding inside parent Node applications.
- Silent-by-default behavior is verified (no stdout/file output unless opted in).
- Startup errors are actionable (permissions/prereqs surfaced clearly).
- Runtime errors are contained (host process does not crash due to one message).
- Deterministic tests exist for core behaviors.

Operational notes (sensitive data):
- Even in library mode, events may include message bodies and phone numbers by design; treat event handling and any opted-in transport/log capture as sensitive.
- Library default is silent; any stdout/file/custom sink should be explicitly configured by the embedding application.
