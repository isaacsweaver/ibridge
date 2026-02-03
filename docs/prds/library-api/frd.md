Persona: planner (content) + engineer (write) | Refs: PRD-library-api, docs/prds/library-api/design.md

Functional Reqs:
| FR-001 | Export a stable in-process entrypoint `ibridge/imessage` (TS types + JS runtime) for parent apps | REQ-001 | P0 | AC-FR-001 |
| FR-002 | Provide explicit lifecycle control: `bridge.start()` and `bridge.stop()` with idempotent behavior and resource cleanup | REQ-002 | P0 | AC-FR-002 |
| FR-003 | Provide `bridge.events(): AsyncIterable<IMessageEvent>` with backpressure and graceful shutdown semantics | REQ-003,REQ-013 | P0 | AC-FR-003 |
| FR-004 | Provide `bridge.send({ to, text, ... })` parity with CLI send behavior and structured send errors | REQ-004 | P0 | AC-FR-004 |
| FR-005 | Provide user management parity with CLI via `bridge.users.add/remove/list/enable/disable` with deterministic persistence | REQ-005 | P0 | AC-FR-005 |
| FR-006 | Require `stateDir` at construction; all persistence must be scoped to `stateDir` and no writes occur before `start()` | REQ-006,REQ-015 | P0 | AC-FR-006 |
| FR-007 | Default to silent behavior: no stdout/file logging and no implicit transports unless explicitly configured | REQ-007 | P0 | AC-FR-007 |
| FR-008 | Support optional transport(s) to mirror events (stdout, file, custom) without changing `events()` behavior | REQ-008 | P1 | AC-FR-008 |
| FR-009 | Enforce constructor-only configuration; reconfiguration requires a new bridge instance | REQ-009 | P1 | AC-FR-009 |
| FR-010 | Preserve CLI behavior by allowing CLI to wrap the engine and map flags/env to config | REQ-010 | P0 | AC-FR-010 |
| FR-011 | Fail fast on startup prereq/permission errors with actionable, embedding-safe error surfaces | REQ-011 | P0 | AC-FR-011 |
| FR-012 | Contain runtime failures and surface them as structured events/errors without crashing the host process | REQ-012 | P0 | AC-FR-012 |
| FR-013 | Provide stable, typed event shapes with identifiers and timestamps consistent with existing CLI semantics | REQ-013 | P1 | AC-FR-013 |
| FR-014 | Support deterministic testing via dependency injection (clock, chat db reader, senders/transports) | REQ-014 | P1 | AC-FR-014 |

Acceptance:
AC-FR-001 | FR-001 | GIVEN a parent app imports `ibridge/imessage` WHEN it constructs a bridge THEN no CLI process is required and TypeScript types resolve without additional setup |
AC-FR-002 | FR-002 | GIVEN a constructed bridge WHEN `start()` is called THEN processing begins; WHEN `stop()` is called THEN polling stops, resources are released, and further events iteration completes |
AC-FR-003 | FR-003 | GIVEN `for await (const ev of bridge.events())` WHEN events occur THEN events are yielded in order and iteration can be canceled without leaks |
AC-FR-003A | FR-003 | GIVEN `bridge.events()` has an active consumer WHEN a second consumer attempts to iterate concurrently THEN `events()` throws `MULTIPLE_EVENT_CONSUMERS` |
AC-FR-003B | FR-003 | GIVEN the consumer is slower than the producer WHEN the internal bounded queue is full THEN the producer blocks (awaits) and does not drop events |
AC-FR-004 | FR-004 | GIVEN valid send args WHEN `send()` is called THEN Messages automation is invoked; on failure, `send()` rejects with an actionable error and/or a `send_error` event |
AC-FR-005 | FR-005 | GIVEN user operations WHEN invoked THEN state persists under `stateDir` and runtime behavior respects `enabled` immediately after `start()` |
AC-FR-006 | FR-006 | GIVEN missing/invalid `stateDir` WHEN constructing THEN it fails with a clear error; GIVEN constructed but not started WHEN the process runs THEN no disk writes occur |
AC-FR-007 | FR-007 | GIVEN default config WHEN running THEN nothing is written to stdout and no files are created outside `stateDir` |
AC-FR-008 | FR-008 | GIVEN transports configured WHEN events occur THEN transports receive the same event payloads; `events()` remains the primary consumer interface |
AC-FR-009 | FR-009 | GIVEN a running bridge WHEN a caller wants different config THEN constructing a new bridge is required; runtime mutation is not needed for correctness |
AC-FR-010 | FR-010 | GIVEN the CLI uses the engine WHEN invoked with existing flags/env THEN observable CLI behavior remains equivalent to the current CLI |
AC-FR-011 | FR-011 | GIVEN missing Full Disk Access/Automation prerequisites WHEN `start()` is called THEN it rejects with actionable guidance and does not partially initialize |
AC-FR-012 | FR-012 | GIVEN a transient runtime error (chat.db read, send, email, transport sink) WHEN processing continues THEN the host process stays alive and errors surface as structured events or rejections |
AC-FR-013 | FR-013 | GIVEN an emitted event WHEN consumed THEN it includes stable ids and timestamps and preserves existing event semantics needed for correlation |
AC-FR-014 | FR-014 | GIVEN tests run in CI WHEN using injected fakes THEN deterministic behaviors are testable without requiring Messages/Mail automation |

Flows:
FLOW-001 | US-001/US-002 | construct + start | validate stateDir; init state store; prereq checks; initialize cursor; start poll loop; start event bus | bridge started; events streamable | ERRs: ERR-001..ERR-003 |
FLOW-002 | US-003 | consume events | caller iterates `events()`; backpressure applies; stop triggers graceful completion | parent reacts to events | ERRs: ERR-004 |
FLOW-003 | US-004 | send message | validate args; invoke Messages sender; emit outbound/send events | message delivered or actionable failure | ERRs: ERR-005 |
FLOW-004 | US-005 | manage users | add/remove/enable/disable/list backed by state store | state persists under stateDir | ERRs: ERR-006 |
FLOW-005 | US-007 | CLI wraps engine | CLI maps flags/env to bridge config; enables stdout/file transports; runs start loop | CLI parity preserved | ERRs: ERR-001..ERR-006 |

Data:
DATA-001 | stateDir layout | db/ibridge.sqlite; log/* (only if file transport enabled); runtime lock/cursor files if needed | all paths rooted at `stateDir` | FR-006,FR-008 |
DATA-002 | user | phone_e164,email,display_name,enabled,created_at,updated_at | phone_e164 strict E.164 unique | FR-005 |
DATA-003 | auth_code | phone_e164,code_hash,code_salt,issued_at,expires_at,last_sent_at,attempt_count | one active per phone; expires enforced; hashed only | FR-005,FR-012 |
DATA-004 | session | phone_e164,session_expires_at,last_auth_at | valid iff now < session_expires_at | FR-012 |
DATA-005 | cursor | name,value | persisted receive cursor to avoid replay | FR-002,FR-006 |

Integrations:
INT-001 | Messages.app | OUT=send/auto-reply | AppleScript via `/usr/bin/osascript` | FR-004 |
INT-002 | macOS chat.db | IN=receive | SQLite read (read-only) | FR-003 |
INT-003 | Mail.app | OUT=email code | AppleScript via `/usr/bin/osascript` | FR-012 |
INT-004 | Filesystem | OUT=state/logs (opt-in) | Node fs | FR-006,FR-008 |

Errors:
ERR-001 | stateDir invalid/unwritable | fail construction/start with actionable error | caller chooses a valid writable directory |
ERR-002 | chat.db unreadable / missing Full Disk Access | reject `start()` with actionable guidance | operator grants Full Disk Access |
ERR-003 | Automation permissions denied for Messages/Mail | reject `start()` with actionable guidance | operator grants Automation permission |
ERR-004 | event consumer slow/canceled | event iteration applies backpressure; stop closes stream cleanly | caller handles cancellation |
ERR-007 | multiple event consumers | second concurrent `events()` iterator attempt throws `MULTIPLE_EVENT_CONSUMERS` | caller uses a single consumer and fan-outs in-app if needed |
ERR-005 | send failure (AppleScript, invalid recipient, Messages unavailable) | `send()` rejects and/or emits `send_error` | caller retries or surfaces error |
ERR-006 | state store failure (migration/IO) | start or operation fails fast with clear error | caller fixes disk/permissions |

Trace:
REQ-001→FR-001→FLOW-001→TESTS
REQ-002→FR-002→FLOW-001→TESTS
REQ-003,REQ-013→FR-003→FLOW-002→TESTS
REQ-004→FR-004→FLOW-003→TESTS
REQ-005→FR-005→FLOW-004→TESTS
REQ-006,REQ-015→FR-006→FLOW-001→TESTS
REQ-007→FR-007→TESTS
REQ-008→FR-008→FLOW-005→TESTS
REQ-009→FR-009→TESTS
REQ-010→FR-010→FLOW-005→TESTS
REQ-011→FR-011→FLOW-001→TESTS
REQ-012→FR-012→TESTS
REQ-014→FR-014→TESTS
