ID=PRD-imessage | Status=approved | Size=M | Deps=[macOS(Messages.app, Mail.app, AppleScript Automation, Full Disk Access, ~/Library/Messages/chat.db)]

Problem: WHAT | Provide a macOS-local Node (TS/JS) CLI + daemon to send and receive iMessages as structured events, with an allowlist and per-sender session authentication.
Problem: WHO | Operator running the daemon on a Mac signed into Messages; allowlisted remote users messaging that Apple account from their phone number.
Problem: WHY | Enable safe, auditable iMessage automation/bridging for CLI consumers while preventing unsolicited interaction and requiring explicit authentication per session.

Scope:
IN [x] Long-running daemon `ibridge imessage serve` that emits JSONL events to stdout and appends the same events to `./var/log/imessage.jsonl` → FR-001
IN [x] Observe inbound/outbound iMessages by polling `~/Library/Messages/chat.db` with a persisted cursor; text-only semantics (non-text rows still emit with `body=""`) → FR-002
IN [x] Send outbound iMessages (including auto-replies) via AppleScript to Messages.app → FR-003
IN [x] Local SQLite allowlist with CLI management commands (`users add|remove|list|enable|disable`) → FR-004
IN [x] Session auth for allowlisted senders via emailed 6-char code + iMessage reply; 24h sessions persisted across restarts → FR-005
IN [x] Fail-fast startup if required permissions/prerequisites are missing → FR-007

OUT [ ] Attachments, media, reactions, edits/unsend, read receipts
OUT [ ] Group chats: out of scope; no special handling or guarantees. If an inbound message originates from a group chat but still yields a parseable strict E.164 sender handle, it may be processed like any other inbound message. Auto-replies (when sent) are always sent as direct 1:1 messages to the sender's handle via a Messages buddy send; the daemon does not reply into the originating chat thread.
OUT [ ] Remote HTTP API, web UI, webhooks, remote config sync
OUT [ ] Any authentication method other than emailed code + iMessage reply

Requirements:
| REQ-001 | Provide CLI entrypoint `ibridge imessage serve` that runs continuously and emits newline-delimited JSON events for inbound/outbound messages | P0 | GIVEN the daemon is started WHEN a message is received/sent THEN an event is printed to stdout and appended to `./var/log/imessage.jsonl` |
| REQ-011 | Ensure iMessage log file is private on disk: create `./var/log/` with owner-only permissions (0700) and create/maintain `./var/log/imessage.jsonl` with owner-only permissions (0600); if existing paths are more permissive, tighten them; fail fast if permissions cannot be secured | P0 | GIVEN the daemon starts WHEN the log path is initialized THEN `./var/log/` is mode 0700 and `./var/log/imessage.jsonl` is mode 0600; AND IF the daemon cannot enforce these permissions THEN it exits non-zero with an actionable error |
| REQ-002 | Observe inbound and outbound iMessages by polling/tailing `~/Library/Messages/chat.db` and emitting `imessage_inbound`/`imessage_outbound` events with `phase=observed`, stable ids, and timestamps. Consumer guidance: use `message_guid` as the stable message id when present; otherwise use `message_rowid` (stable within a given `chat.db`). | P0 | GIVEN new rows exist in `chat.db` WHEN polled THEN only new messages since the last persisted cursor are emitted |
| REQ-003 | Provide `ibridge imessage send --to +E164 --text ...` to send a text iMessage via AppleScript and emit an outbound `phase=requested` event | P0 | GIVEN valid args WHEN invoked THEN the message is sent via Messages.app and an `imessage_outbound` event with `phase=requested` is emitted/logged |
| REQ-004 | Maintain an allowlist in local SQLite keyed by strict `phone_e164` with fields `email`, `display_name`, `enabled`, `created_at`, `updated_at` and CLI management commands | P0 | GIVEN the operator manages users WHEN listing/updating THEN changes persist in SQLite and are reflected in daemon behavior |
| REQ-005 | Enforce allowlist + session auth for inbound TEXT messages only (`message.text != null`): allowlisted-but-not-authenticated senders receive exactly one iMessage reply per inbound text message (either auth success confirmation or the generic auth-required reply). Auto-replies are sent as direct 1:1 messages to the sender's strict E.164 handle (Messages buddy send), not as a reply into the originating chat thread. | P0 | GIVEN an allowlisted sender without an active session WHEN they send an inbound text message THEN daemon sends exactly one 1:1 reply to the sender handle: if it is a code attempt and succeeds, reply "Authenticated. Session active for 24h."; otherwise reply "You need to authenticate. Check your email for a code and reply here with it." |
| REQ-006 | Issue authentication codes by email: 6 chars `A-Z0-9`, expires in 5 minutes, reissue at most once per minute per phone (rate limit applies to attempted sends and is persisted across daemon restarts), email sent via local Mail automation. Reissue policy: on eligible unauthenticated allowlisted inbound TEXT messages, after the 1/min cooldown the daemon may attempt to send a new code even if a prior code is still unexpired; if the email send succeeds, the new code replaces/invalidates any prior code and the user must use the most recent code. Auth code issuance sequence is explicit: (a) persist `auth_email_attempts.last_attempt_at = now` before attempting to send an email, (b) generate code in memory, (c) attempt Mail send, (d) only if Mail send succeeds: persist/replace `auth_codes` (invalidate prior), set `last_sent_at=now`, reset `attempt_count=0`, (e) if Mail send fails: emit/log `email_error` and do NOT modify `auth_codes` (any existing unexpired code remains valid). | P0 | GIVEN an allowlisted sender without an active session WHEN they send an inbound text message AND last attempted send was >60s ago THEN the daemon attempts to email a new code; IF the email send succeeds THEN the new code is persisted (replacing any prior unexpired code) and `last_sent_at`/`attempt_count` are updated; IF the email send fails THEN `email_error` is emitted/logged and `auth_codes` is unchanged |
| REQ-007 | Accept authentication by iMessage reply with explicit attempt-limit semantics: verification is attempted only if an unexpired code exists AND `attempt_count < 10`. On a failed verification while `attempt_count < 10`, increment `attempt_count` by 1. When `attempt_count >= 10`, clamp (do not increment further) and no verification can succeed until a new code is issued (reissue resets attempts). On success, clear the active code and create/extend the 24h session. | P0 | GIVEN a valid code reply WHEN received as an inbound text message within expiry AND `attempt_count < 10` THEN session becomes active for 24h (persisted), the active code is cleared, and daemon replies "Authenticated. Session active for 24h."; GIVEN an invalid code reply WHEN received AND an unexpired code exists AND `attempt_count < 10` THEN `attempt_count` increments by 1 and no session is created; GIVEN an expired/no-code/over-limit code reply WHEN received THEN no session is created and `attempt_count` is unchanged |
| REQ-008 | Text-only semantics: no attachment/media metadata keys; for rows where `text=null` still emit the observed event with `body=""` and never run the auth workflow; tag events with `allowlisted` and `authenticated` booleans | P0 | GIVEN a message row is processed WHEN emitted/logged THEN `body` is a string (empty when `text=null`); attachments are ignored; non-text rows do not trigger auto-reply/email/session verification |
| REQ-009 | Strict sender identity: if the inbound sender cannot be parsed to strict E.164 (`+` followed by digits), treat as not allowlisted and do not auto-reply or email | P0 | GIVEN an inbound message with non-E.164 sender WHEN processed THEN it is emitted/logged only and triggers no auth workflow |
| REQ-010 | Fail fast on missing prerequisites (Full Disk Access for `chat.db`, Automation access for Messages/Mail) | P0 | GIVEN required permissions are missing WHEN starting THEN daemon exits non-zero with an actionable error |
| REQ-012 | Non-allowlisted strict E.164 behavior: strict E.164 sender exists but is not allowlisted or is disabled => emit/log only | P0 | GIVEN an inbound message with a strict E.164 sender that is not allowlisted (or is allowlisted but disabled) WHEN processed THEN it is emitted/logged only and the daemon never auto-replies, never emails, and never creates a session |

Event schema (minimal):
- All events are JSON objects with top-level required fields: `type` (string), `at` (ISO-8601 string), `data` (object).
- Consumers MUST tolerate unknown `type` values: the `{type,at,data}` envelope is stable, but new event types may be added.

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
- Inbound observed (`imessage_inbound`) always uses booleans: `allowlisted`/`authenticated` are always present and boolean; they are `false` when the sender handle is unparseable / non-E.164 / not allowlisted / not authenticated.
- Outbound observed/requested (`imessage_outbound`) uses `allowlisted=null` and `authenticated=null` (not applicable).

Stories:
| US-001 | As an operator I want to run `ibridge imessage serve` so I can stream iMessage events to other CLI tooling | REQ-001,REQ-002,REQ-008,REQ-010 | ACs: emits JSONL; persists cursor; logs to file; exits on missing permissions |
| US-002 | As an operator I want to manage an allowlist so only approved phone numbers can authenticate and interact | REQ-004,REQ-009,REQ-012 | ACs: add/list/enable/disable/remove work; non-E.164 never triggers auth; strict E.164 but not allowlisted/disabled never triggers auth |
| US-003 | As an allowlisted user I want to authenticate via an emailed code so I can start a 24h session | REQ-005,REQ-006,REQ-007 | ACs: one response per inbound text; successful code reply gets authenticated confirmation (no generic auto-reply); code emailed rate-limited; correct code activates session |
| US-004 | As an operator I want to send iMessages from the CLI so the daemon can respond/notify via iMessage | REQ-003,REQ-001 | ACs: send command works; outbound event emitted/logged |

Success:
- Startup reliability: daemon exits non-zero with clear guidance when permissions missing; starts successfully when permissions granted.
- Event streaming: observed inbound/outbound messages appear on stdout and in `./var/log/imessage.jsonl` within 2 seconds of arrival (steady state).
- Auth correctness: allowlisted sender without session gets exactly one iMessage reply per inbound text message (auth success confirmation on successful code, otherwise generic auth-required); correct code activates a 24h session persisted across restart; codes expire at 5 minutes; code emails are not attempted more than once per minute per phone.
- Phase semantics: chat.db polling emits observed inbound/outbound events (`phase=observed`); `ibridge imessage send` emits an outbound `phase=requested` event and may later be followed by an observed outbound from chat.db (not considered duplication; consumers can use `phase`).
- Privacy: auto-reply text never includes the user's email address.

Operational notes (sensitive data):
- Local state: iBridge stores allowlist/auth/session/cursor state in SQLite at `./var/db/ibridge.sqlite` (relative to the working directory) and it is not configurable in Phase 4.5.
- The JSONL stream printed to stdout and appended to `./var/log/imessage.jsonl` includes message text bodies (when present) and phone numbers by design (REQ-008). Attachments/media are out of scope and ignored (no attachment metadata keys). Treat stdout/log capture as sensitive; configure your process manager/system logs accordingly (restrict access/retention, avoid forwarding to shared log systems).
- Auth-code replies (the 6-char iMessage responses used for authentication) are included in message bodies and will therefore appear in logs/events by design; treat them as sensitive.
 - Runtime control: stdout emission is enabled by default (REQ-001). Operators can disable stdout emission for `imessage serve` / `imessage send` with `--no-stdout` (file logging to `./var/log/imessage.jsonl` continues). Note: `imessage users list` still prints to stdout.
- The `ibridge imessage users list` command outputs PII (phone numbers and email addresses). Treat its output as sensitive and avoid sharing/logging it broadly.
