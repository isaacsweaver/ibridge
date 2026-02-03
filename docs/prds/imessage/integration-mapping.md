classify=CLI | Refs: PRD-imessage | Last verified: 2026-02-03

Note: stdout emission defaults to on per PRD (REQ-001). Operators can disable stdout for `imessage serve` / `imessage send` with `--no-stdout`.

Note: phase semantics are intentional. chat.db polling emits observed inbound/outbound events (`phase=observed`). `ibridge imessage send` emits an outbound `phase=requested` event and may later be followed by an observed outbound from chat.db; this is not treated as duplication.

Auth/State:
- attempt_count storage/enforcement: stored in SQLite `auth_codes.attempt_count` (`./var/db/ibridge.sqlite`); enforced before verification in `src/imessage/messageHandling.ts:62`; incremented on failed verification in `src/imessage/messageHandling.ts:73`; reset to 0 on reissue in `src/imessage/messageHandling.ts:151`
- auth code hashing/verification: code parsing in `src/imessage/auth.ts:14`; hashing in `src/imessage/auth.ts:84`; verification in `src/imessage/auth.ts:111`; used during issuance/verification in `src/imessage/messageHandling.ts:128` and `src/imessage/messageHandling.ts:64`
- session expiry check: stored in SQLite `sessions.session_expires_at`; checked in `src/imessage/messageHandling.ts:45`
- resend cooldown persistence: cooldown is enforced using the max of DB `auth_codes.last_sent_at` (successful sends) and DB `auth_email_attempts.last_attempt_at` (attempted sends, persisted even on email failure) in `src/imessage/messageHandling.ts`

| Source | Target | Type | Status | Evidence |
|---|---|---|---|---|
| `ibridge imessage serve` | `stdout` | JSONL events | Implemented | `src/imessage/logging.ts:80`; `src/imessage/logging.ts:83`; `src/imessage/logging.ts:107` |
| `ibridge imessage serve` | `./var/log/imessage.jsonl` | JSONL append-only file (dir 0700, file 0600) | Implemented | `src/imessage/paths.ts:40`; `src/imessage/logging.ts:9`; `src/imessage/logging.ts:10`; `src/imessage/private-fs.ts:66`; `src/imessage/private-fs.ts:100` |
| `~/Library/Messages/chat.db` | iBridge daemon | SQLite read (poll) -> emit `phase=observed` inbound+outbound events | Implemented | `src/imessage/paths.ts:48`; `src/imessage/chatdb.ts:63`; `src/imessage/serve.ts:99` |
| iBridge daemon | Messages.app | AppleScript (osascript) send/auto-reply | Implemented | `src/imessage/messages.ts:22`; `src/imessage/serve.ts:174` |
| iBridge daemon | Mail.app | AppleScript (osascript) send email | Implemented | `src/imessage/mail.ts:22`; `src/imessage/serve.ts:177` |
| iBridge (CLI/daemon) | `./var/db/ibridge.sqlite` | SQLite local state (users/auth/session/cursor) | Implemented | `src/imessage/paths.ts:44`; `src/library-api/stateStore.ts:97`; `src/library-api/stateStore.ts:58`; `src/imessage/db.ts` (tests/helper only) |
| `ibridge imessage users list` | `stdout` | JSON (PII) | Implemented | `src/imessage/users.ts:138`; `src/imessage/users.ts:153` |
| `ibridge imessage send` | Messages.app | AppleScript (osascript) send; emit outbound `phase=requested` event | Implemented | `src/imessage/send.ts:35`; `src/imessage/messages.ts:22` |

Event producers (Phase 4.5):
| Event type | Producer module(s) | Notes |
|---|---|---|
| `service_started` | `src/library-api/imessageEngine.ts` | Emitted once per successful engine start |
| `imessage_inbound` | `src/imessage/messageHandling.ts` | Observed events from `chat.db` poll (`phase=observed`) |
| `imessage_outbound` | `src/imessage/messageHandling.ts`, `src/library-api/imessageBridge.ts` | Observed from `chat.db` (`phase=observed`) and requested from CLI/library send (`phase=requested`) |
| `auth_code_sent` | `src/imessage/messageHandling.ts` | Emitted after Mail send + auth code persistence |
| `auth_success` | `src/imessage/messageHandling.ts` | Emitted on successful code verification + session write |
| `auth_failure` | `src/imessage/messageHandling.ts` | Emitted on failed/expired/over-limit code reply |
| `receive_error` | `src/imessage/messageHandling.ts`, `src/library-api/imessageEngine.ts`, `src/library-api/imessageBridge.ts` | Runtime receive/persist/engine/transport error reporting |
| `send_error` | `src/imessage/messageHandling.ts`, `src/library-api/imessageBridge.ts` | Auto-reply/runtime send failures + requested send failures |
| `email_error` | `src/imessage/messageHandling.ts` | Mail send failures |
