Persona: planner (content) + engineer (write) | Refs: PRD-library-api, docs/prds/library-api/frd.md, docs/prds/library-api/design.md

ADRs:
ADR-001 | Library-first engine + CLI wrapper | Options: CLI-as-library; engine+adapters; daemon-first IPC | Chosen: engine+adapters | Rationale: embeddable defaults, shared code paths, parity without spawning processes |
ADR-002 | Events via AsyncIterable | Options: callbacks; EventEmitter; Rx; AsyncIterable | Chosen: AsyncIterable | Rationale: natural backpressure + cancellation for embedding apps |
ADR-003 | Silent-by-default + opt-in transports | Options: always log; env-driven logging; explicit transport | Chosen: explicit transport | Rationale: avoid accidental PII leakage in host apps |
ADR-004 | `stateDir` required | Options: implicit `./var`; OS temp dir; required param | Chosen: required param | Rationale: no surprising writes; clear ownership for embedding apps |

Components:
COMP-001 | Public SDK entrypoint (`ibridge/imessage`) | exports types + `createIMessageBridge` | deps: COMP-002 |
COMP-002 | IMessageBridge (facade) | lifecycle + public APIs (`start/stop/events/send/users`) | deps: COMP-003..COMP-010 |
COMP-003 | EventBus | bounded queue backing `events(): AsyncIterable` | deps: none |
COMP-004 | Engine | orchestrates polling, auth/session rules, sending, error containment | deps: COMP-003,COMP-005..COMP-010 |
COMP-005 | ChatDbReader | read-only access to `~/Library/Messages/chat.db` and cursor semantics | deps: SQLite driver |
COMP-006 | Poller | interval-based read loop with bounded batch sizes | deps: COMP-005 |
COMP-007 | StateStore(SQLite) | users/auth_codes/sessions/cursors persisted under `stateDir` | deps: filesystem, SQLite |
COMP-008 | MessagesSender | send iMessage text via AppleScript | deps: Messages.app |
COMP-009 | MailSender | send email codes via AppleScript | deps: Mail.app |
COMP-010 | Transport(s) (opt-in) | mirror events to stdout/file/custom sink | deps: filesystem/stdout (depending) |
COMP-011 | CLI wrapper (existing) | maps CLI flags/env to engine config; enables CLI transports | deps: COMP-001/COMP-002 |

APIs:
API-001 | FR-001,FR-006,FR-007 | SDK | `createIMessageBridge({ stateDir, transports?, now?, chatDb?, senders?, ... })` | auth: host process | errors: invalid stateDir/config |
API-002 | FR-002,FR-011 | SDK | `bridge.start(): Promise<void>` / `bridge.stop(): Promise<void>` | auth: host process | errors: prereq/permission failures; resource errors |
API-003 | FR-003,FR-012 | SDK | `bridge.events(): AsyncIterable<IMessageEvent>` | auth: host process | errors: stream completes on stop; error events emitted |
NOTE(API-003): `bridge.events()` is single-consumer only; a second concurrent iterator attempt throws `IMessageBridgeError{code="MULTIPLE_EVENT_CONSUMERS"}`. Event buffering is bounded and applies backpressure by blocking the producer (no drops).
API-004 | FR-004 | SDK | `bridge.send({ to, text, ... }): Promise<void>` | auth: host process | errors: validation; AppleScript failure |
API-005 | FR-005 | SDK | `bridge.users.add/remove/list/enable/disable(...)` | auth: host process | errors: validation; DB failure |
API-006 | FR-008 | SDK | `Transport` interface (e.g., `onEvent(ev): void|Promise<void>`) | auth: host process | errors: sink failures produce error events but do not crash |

Models:
MODEL-001 | FR-005 | users | phone_e164 PK, email, display_name, enabled, created_at, updated_at | relations: 1:1 to sessions/auth_codes by phone_e164 |
MODEL-002 | FR-012 | auth_codes | phone_e164 PK, code_hash, code_salt, issued_at, expires_at, last_sent_at, attempt_count | constraints: single active per phone; expires enforced; hashed only |
MODEL-003 | FR-012 | sessions | phone_e164 PK, session_expires_at, last_auth_at | constraints: session valid iff now < session_expires_at |
MODEL-004 | FR-006 | cursors | name PK, value | used for chat.db tail position |

NFRs:
NFR-PRIV-001 | privacy | Default SDK usage must not write to stdout or files unless explicitly configured | measure: tests asserting no output/files |
NFR-SEC-001 | security | Persist auth codes only as salted hash; never store plaintext codes or embed them in exception text | measure: DB + test assertions |
NFR-SEC-002 | security | Limit auth code verification attempts per phone per validity window; lock until reissue | measure: tests |
NFR-REL-001 | reliability | Under steady state, events are emitted within 2s of message arrival (poll interval dependent) | measure: timestamp delta in events |
NFR-OPS-001 | operability | Startup failures must be actionable and embedding-safe (no process exit, just rejected `start()`) | measure: error taxonomy + manual checklist |
NFR-DEV-001 | developer experience | TS types are stable; public API is minimal; no global singleton state | measure: API review + typecheck |

Risks:
RISK-001 | PII leakage via opted-in transports | prob: med | impact: high | mitigation: silent-by-default; docs warn; restrictive file perms for file transport |
RISK-002 | Host process stability | prob: med | impact: high | mitigation: error containment + structured error events; bounded loops/backoff |
RISK-003 | AppleScript/Mail automation brittleness | prob: med | impact: med | mitigation: fail fast at start; clear error messages; retry where safe |
RISK-004 | chat.db schema drift | prob: low-med | impact: med | mitigation: minimal column usage; versioned query surface + fixtures |
RISK-005 | Multi-instance behavior | prob: low-med | impact: med | mitigation: stateDir scoping; avoid global singletons; document one-bridge-per-stateDir guidance |

Trace:
FR-001→COMP-001/COMP-002→API-001→NFR-DEV-001
FR-002→COMP-002/COMP-004→API-002→NFR-OPS-001
FR-003→COMP-003/COMP-004→API-003→NFR-REL-001
FR-004→COMP-008/COMP-004→API-004
FR-005→COMP-007→API-005
FR-006→COMP-007→API-001→NFR-PRIV-001
FR-007→COMP-010(omitted by default)→NFR-PRIV-001
FR-008→COMP-010→API-006
FR-010→COMP-011→(CLI parity)
FR-012→COMP-004→NFR-SEC-001..002
