Persona: planner (content) + engineer (write) | Refs: PRD-imessage

Functional Reqs:
| FR-001 | Provide CLI command `ibridge imessage serve` to run daemon and stream JSONL events to stdout and to `./var/log/imessage.jsonl` (ensure `./var/log/` is 0700 and `./var/log/imessage.jsonl` is 0600; tighten perms if existing paths are more permissive; fail fast if permissions cannot be secured) | REQ-001,REQ-011 | P0 | AC-FR-001 |
| FR-002 | Tail/poll `~/Library/Messages/chat.db` to detect new inbound/outbound messages and emit observed `imessage_inbound`/`imessage_outbound` events (`phase=observed`) with stable ids and timestamps | REQ-002,REQ-008 | P0 | AC-FR-002 |
| FR-003 | Send iMessage text via AppleScript to Messages.app (operator send + auto-replies); operator send emits an outbound `phase=requested` event. Auto-replies always use a 1:1 buddy send to the sender's phone handle (the daemon does not reply into the originating chat thread). | REQ-003,REQ-005,REQ-007 | P0 | AC-FR-003 |
| FR-004 | Implement allowlist user management in local SQLite with CLI commands add/remove/list/enable/disable | REQ-004 | P0 | AC-FR-004 |
| FR-005 | Implement code issuance + verification: 6-char A-Z0-9, 5m expiry, 1/min cooldown; email via Mail automation; accept auth by iMessage reply; start 24h session persisted. Reissue policy: after the 1/min cooldown, on eligible unauthenticated allowlisted inbound TEXT messages the daemon may attempt to email a new code even if a prior code is still unexpired; a successful send replaces/invalidates the prior code and the user must use the most recent code. Attempt limit policy is explicit and consistent: verification is attempted only if an unexpired code exists AND `attempt_count < 10`; on failed verification while `attempt_count < 10`, increment `attempt_count` by 1; when `attempt_count >= 10`, clamp (do not increment further) and no verification can succeed until reissue (reissue invalidates/replaces the previous code and resets `attempt_count=0`). | REQ-006,REQ-007 | P0 | AC-FR-005 |
| FR-006 | Enforce strict E.164 sender parsing; auth workflow runs only when the sender handle normalizes to strict E.164 AND the sender is allowlisted+enabled. Group chats have no special handling/guarantees; if a group-chat message yields a parseable strict E.164 sender handle, it may be processed like any other inbound message. Regardless of origin, any auto-replies are sent as 1:1 buddy sends to the sender handle (not thread replies). If sender handle is absent or not strict E.164, emit/log only and do not run the auth workflow. | REQ-009,REQ-012 | P0 | AC-FR-006 |
| FR-007 | Fail fast at startup if required permissions/prereqs missing (chat.db readable; AppleScript Automation to Messages/Mail) | REQ-010 | P0 | AC-FR-007 |

Event schema (minimal):
- All events are JSON objects with top-level required fields: `type` (string), `at` (ISO-8601 string), `data` (object).
- Consumers MUST tolerate unknown `type` values: the `{type,at,data}` envelope is stable, but new event types may be added.
- Schema source of truth: `docs/prds/imessage/imessage.md` (this FRD section is the minimum needed for acceptance testing).

Event types currently emitted (Phase 4.5 scope):
- `service_started`
  - `data` optional keys: `chat_db_path` (string)
- `imessage_inbound` (always `data.phase="observed"`)
  - `data` required keys: `phase` ("observed"), `processed_at` (ISO-8601 string), `message_rowid` (number), `message_guid` (string or null), `unix_ms` (number)
  - `data` required keys: `from_phone_e164` (string or null), `to_phone_e164` (string or null)
  - `data` required keys: `body` (string; empty when `text=null`), `body_is_auth_code` (boolean)
  - `data` required keys: `allowlisted` (boolean), `authenticated` (boolean)
- `imessage_outbound`
  - For `data.phase="observed"` (from `chat.db`), `data` required keys: `phase` ("observed"), `processed_at` (ISO-8601 string), `message_rowid` (number), `message_guid` (string or null), `unix_ms` (number)
  - For `data.phase="observed"`, `data` required keys: `from_phone_e164` (string or null), `to_phone_e164` (string or null)
  - For `data.phase="observed"`, `data` required keys: `body` (string; empty when `text=null`), `body_is_auth_code` (boolean)
  - For `data.phase="observed"`, `data` required keys: `allowlisted` (null), `authenticated` (null)
  - For `data.phase="requested"` (from CLI send), `data` required keys: `phase` ("requested"), `request_id` (string), `to_phone_e164` (string), `body` (string), `body_is_auth_code` (boolean)
  - For `data.phase="requested"`, `data` required keys: `allowlisted` (null), `authenticated` (null)
- `auth_code_sent`
  - `data` required keys: `phone_e164` (string), `expires_at_ms` (number)
- `auth_success`
  - `data` required keys: `phone_e164` (string)
- `auth_failure`
  - `data` required keys: `phone_e164` (string)
- `receive_error`
  - `data` required keys: `action` (string), `error` (string)
  - `data` optional keys (present depending on `action`): `phone_e164` (string or null), `message_rowid` (number), `message_guid` (string or null), `transport_index` (number), `event_type` (string)
- `send_error`
  - `data` required keys: `error` (string)
  - `data` required keys (requested send failures): `request_id` (string), `to_phone_e164` (string)
  - `data` required keys (auto-reply/runtime send failures): `phone_e164` (string), `action` (string)
- `email_error`
  - `data` required keys: `phone_e164` (string), `error` (string)

Stable message id guidance:
- Prefer `message_guid` when present; otherwise use `message_rowid` (stable within a given `chat.db`). `message_guid` may be null.

Allowlist/auth nullability rule:
- Inbound observed (`imessage_inbound`) always has boolean `allowlisted`/`authenticated` (false when sender unparseable/non-allowlisted/not authenticated).
- Outbound observed/requested (`imessage_outbound`) uses `allowlisted=null` and `authenticated=null` (not applicable).

Operational notes (sensitive data):
- The JSONL stream printed to stdout and appended to `./var/log/imessage.jsonl` includes message bodies (when present) and phone numbers by design; treat stdout/log capture as sensitive.
- The `ibridge imessage users list` command outputs PII (phone numbers and email addresses); treat its output as sensitive.

Acceptance:
AC-FR-001 | FR-001 | GIVEN daemon running WHEN inbound/outbound occurs THEN JSONL is printed and appended to `./var/log/imessage.jsonl` with event type and required fields; `./var/log/` is mode 0700 and `./var/log/imessage.jsonl` is mode 0600. IF existing permissions are more permissive THEN they are tightened to 0700/0600. IF the daemon cannot enforce these permissions THEN it exits non-zero with actionable error text |
AC-FR-002 | FR-002 | GIVEN chat.db has new messages WHEN polled THEN only unseen rows are emitted based on persisted cursor; events are emitted with `phase=observed`; `body` is a string (empty when `text=null`); non-text rows (text=null) never trigger auth auto-reply/email/session verification; attachments/media are out of scope (no attachment metadata keys) |
AC-FR-003 | FR-003 | GIVEN a send or auto-reply is required WHEN invoked THEN AppleScript sends the message via Messages.app or emits `send_error` on failure; operator send emits an `imessage_outbound` event with `phase=requested` |
AC-FR-004 | FR-004 | GIVEN operator runs `users` commands WHEN executed THEN SQLite reflects changes and daemon behavior matches `enabled` and mapping fields |
AC-FR-005 | FR-005 | GIVEN allowlisted unauthenticated inbound text messages WHEN processed THEN exactly one iMessage response is sent per message (1:1 buddy send to sender handle): if it is a code attempt and succeeds, send the authenticated confirmation (no generic auto-reply); otherwise (including wrong code) send the generic auth-required auto-reply; after the 1/min cooldown, the daemon may email a new code even if a prior code is still unexpired (successful send replaces/invalidates prior; user must use most recent); verification attempts are capped at 10 failed attempts per phone per issued code and reset to 0 on reissue; `attempt_count` increments on failed verification attempts only; on success, clear the active code and create/extend the 24h session persisted across restart; once the limit is hit, even a correct code does not authenticate until a new code is issued |
AC-FR-006 | FR-006 | GIVEN sender handle is absent or not strict E.164 OR is strict E.164 but not allowlisted/disabled WHEN processed THEN it is emitted/logged only and no auto-reply/email/session occurs; `allowlisted=false` and `authenticated=false` for inbound; phone fields may be null when sender cannot be parsed |
AC-FR-007 | FR-007 | GIVEN missing permissions/prereqs WHEN starting daemon THEN it exits non-zero with actionable error text |

Flows:
FLOW-001 | US-001 | daemon start | init SQLite + migrations; verify prereqs; load cursor; start poll loop; stream JSONL | service_started event; steady polling | ERRs: ERR-001..ERR-003 |
FLOW-002 | US-003 | inbound from allowlisted, no session | emit/log inbound(authenticated=false); send exactly one iMessage reply per inbound text message (auth success confirmation if code attempt succeeds, otherwise auth-required auto-reply); resend/reissue is limited to 1/min per phone based on max of DB `auth_codes.last_sent_at` (last successful code email) and DB `auth_email_attempts.last_attempt_at` (last attempted email). After cooldown, an eligible inbound text may trigger a reissue attempt even if a prior code is still unexpired; if the email send succeeds, the new code replaces/invalidates the previous code and user must use the most recent. Auth code issuance state machine is explicit: (a) persist `auth_email_attempts.last_attempt_at = now` before attempting to send an email, (b) generate code in memory, (c) attempt Mail send, (d) only if Mail send succeeds: persist/replace `auth_codes` (invalidate prior), set `last_sent_at=now`, reset `attempt_count=0`, (e) if Mail send fails: emit/log `email_error` and do NOT modify `auth_codes` (any existing unexpired code remains valid). | user gets iMessage response + (maybe) email | ERRs: ERR-002,ERR-004 |
FLOW-003 | US-003 | inbound auth code | if body is a code attempt: verify only if an unexpired code exists AND `attempt_count < 10`; on verify success: clear auth_code + write/extend session_expires_at and reply authenticated msg; on verify failure while `attempt_count < 10`: increment `attempt_count` by 1 (clamp at 10), emit/log auth_failure, then send generic auth-required auto-reply; if no unexpired code exists OR `attempt_count >= 10`: do not attempt verification, emit/log auth_failure, send generic auth-required auto-reply | session active 24h | ERRs: ERR-005 |
FLOW-004 | US-004 | operator send | validate args; AppleScript send; emit/log outbound | message delivered | ERRs: ERR-002 |

Data:
DATA-001 | user | phone_e164,email,display_name,enabled,created_at,updated_at | phone_e164 strict E.164 unique; enabled boolean | FR-004 |
DATA-002 | auth_code | phone_e164,code_hash,code_salt,issued_at,expires_at,last_sent_at,attempt_count | one active row per phone; expires_at enforced; reissue invalidates/replaces the previous code and resets `attempt_count=0`; verification is attempted only if an unexpired code exists AND `attempt_count < 10`; on failed verification while `attempt_count < 10`, increment `attempt_count` by 1 and clamp at 10; after limit, correct code does not authenticate until reissue | FR-005 |
DATA-003 | session | phone_e164,session_expires_at,last_auth_at | one row per phone; expires checked; persists across restarts | FR-005 |
DATA-004 | cursor | name,value | persisted receive cursor to avoid re-emitting old events | FR-002 |
DATA-005 | local_state_db_path | ./var/db/ibridge.sqlite | SQLite state is stored at `./var/db/ibridge.sqlite` (relative to the working directory) and is not configurable in Phase 4.5 | FR-004,FR-005 |

Integrations:
INT-001 | Messages.app | IN=send/auto-reply | AppleScript | FR-003 |
INT-002 | macOS chat.db | IN=receive | SQLite read via Node driver | FR-002 |
INT-003 | Mail.app | OUT=email code | AppleScript | FR-005 |

Errors:
ERR-001 | chat.db unreadable / missing Full Disk Access | exit non-zero at startup (event: none; startup fatal before event stream is guaranteed) | operator grants Full Disk Access |
ERR-006 | cannot secure `./var/log/` or `./var/log/imessage.jsonl` permissions | exit non-zero at startup (event: none; startup fatal before event stream is guaranteed) | operator fixes filesystem ownership/permissions; ensure daemon user owns `./var/` |
ERR-002 | AppleScript automation denied / Messages not controllable | exit non-zero at startup (event: none; startup fatal before event stream is guaranteed) | operator grants Automation permission |
ERR-003 | Mail automation denied / Mail not controllable | exit non-zero at startup (event: none; startup fatal before event stream is guaranteed) | operator grants Automation permission |
ERR-004 | email send failure at runtime | emit/log `email_error` (data required: `phone_e164`,`error`); persist attempted-send timestamp; do not persist a new code; do not invalidate/replace any existing unexpired code | resend/reissue cooldown is enforced via DB `auth_email_attempts.last_attempt_at` (and on success also DB `auth_codes.last_sent_at`) |
ERR-005 | invalid / brute-force code replies (incl. attempt limit exceeded) | emit/log `auth_failure` (data required: `phone_e164`); do not create session | verification is attempted only if an unexpired code exists AND `attempt_count < 10`; on failed verification while `attempt_count < 10`, increment `attempt_count` by 1; when `attempt_count >= 10`, clamp (do not increment) and no verification can succeed until a new code is issued (reissue resets `attempt_count=0`) |

Trace:
REQ-001→FR-001→FLOW-001→TESTS
REQ-002,REQ-008→FR-002→FLOW-001→TESTS
REQ-003→FR-003→FLOW-004→TESTS
REQ-004→FR-004→TESTS
REQ-005,REQ-006,REQ-007→FR-005→FLOW-002/FLOW-003→TESTS
REQ-009,REQ-012→FR-006→TESTS
REQ-010→FR-007→TESTS
