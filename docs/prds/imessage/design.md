# imessage Design

**Status:** Brainstormed  
**Date:** 2026-02-02  
**Participants:** User, AI

## Problem Statement
Run a macOS-local daemon that can send and receive iMessages via a CLI-friendly interface, while gating interaction through an allowlist and a per-sender authentication session.

## Goals
- Provide a long-running Node (TS/JS) daemon on a Mac that emits iMessage events as JSON lines.
- Allow an operator to send iMessages from the CLI.
- Restrict interaction to an allowlist of phone numbers.
- Require allowlisted senders to authenticate before a 24-hour session begins.

## Approach
Use a hybrid mechanism for iMessage integration:
- Receive: tail/poll `~/Library/Messages/chat.db` (requires Full Disk Access) to detect new inbound messages.
- Send/auto-reply: AppleScript to Messages.app (requires Automation permission).

Authentication:
- Allowlist stored in local SQLite managed by CLI commands.
- Allowlisted-but-not-authenticated senders receive an auto-reply on every inbound message: "You need to authenticate. Check your email for a code and reply here with it."
- Daemon emails a 6-character `A-Z0-9` confirmation code (valid 5 minutes) to the mapped email using local Mail automation.
- Resend cooldown: at most one new code per minute per phone; reissue generates a new code and invalidates any prior unexpired code.
- User authenticates by replying in iMessage with the code; on success the daemon replies: "Authenticated. Session active for 24h." Sessions persist across restarts.

## Alternatives Considered
- **AppleScript-only receive+send:** Too brittle for receiving; no robust event hook.
- **Native helper (Swift/Obj-C) for receive+send:** More robust but out of scope vs Node-only requirement.

## Architecture
Components:
- CLI: `ibridge imessage serve`, `ibridge imessage send`, `ibridge imessage users ...`
- Daemon: orchestrates polling, auth workflow, and sending.
- ChatDB receiver: polls `chat.db` and emits normalized text-only events.
- AppleScript sender: sends iMessages + auto-replies via Messages.app.
- Mail sender: emails auth codes via Mail.app.
- SQLite store: users, codes, sessions, and cursor persistence.

Event output:
- JSONL to stdout and appended to `./var/log/imessage.jsonl`.

## Error Handling
- Fail fast on startup if required prerequisites are missing (chat.db unreadable; Automation access denied for Messages/Mail).
- At runtime, emit structured error events for send/email failures.

## Testing Strategy
- Unit tests for token parsing, code issuance rules (expiry/cooldown/reissue), and session rules.
- SQLite-backed tests for migrations and transactional updates.
- Fixture-based tests for chat.db tailing behavior.

## Open Questions
- None (strict E.164 only; non-E.164 treated as not allowlisted).
