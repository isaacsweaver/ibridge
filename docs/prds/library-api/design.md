# library-api Design

**Status:** Brainstormed  
**Date:** 2026-02-02  
**Participants:** User, AI

## Problem Statement

Expose the existing iBridge iMessage CLI/daemon functionality as a Node-importable, in-process library so a parent application can start/stop the bridge, manage users, send messages, and consume message traffic/events programmatically.

The library must provide capability parity with the CLI while using safer defaults for embedding (no implicit disk writes, no stdout/file logging unless the parent app opts in).

## Goals

- Provide an in-process Node/TS SDK for iBridge iMessage bridging.
- Parent app can do everything the CLI can do (serve/start/stop, send, users CRUD/enable/disable/list).
- Parent app can consume events via `AsyncIterable` and decide what to do with them (e.g., only act on authenticated inbound messages).
- Transport/logging is configurable at construction time, defaulting to silent.
- State directory is explicit (parent must provide `stateDir`), so the library never writes to surprising locations.

## Events Semantics (Locked)

- `bridge.events()` is **single-consumer only**.
  - A second concurrent iterator attempt fails with `IMessageBridgeError{code:"MULTIPLE_EVENT_CONSUMERS"}`.
- Event buffering is **bounded**.
  - Backpressure policy is **block producer** (the engine awaits queue space; it does not drop events).

## Approach

Implement a library-first “engine” and make the CLI a thin wrapper around it.

Public entry:

- `createIMessageBridge({ stateDir, transport, now?, senders? }) => bridge`

Public bridge API (high level):

- `bridge.start(): Promise<void>` / `bridge.stop(): Promise<void>`
- `bridge.events(): AsyncIterable<IMessageEvent>`
- `bridge.send({ to, text }): Promise<void>`
- `bridge.users.add/remove/enable/disable/list(...)`

Decisions:

- Event consumption: AsyncIterable
- Transport config: constructor-only; no runtime mutation
- Library default: silent (no stdout/file transport)
- State: `stateDir` is required (no implicit `./var`)
- Packaging: same package, subpath export `ibridge/imessage`

### Alternatives Considered

- **CLI-as-a-library:** Export Commander commands or `runCli(argv)`.
  - Not chosen: hard to embed cleanly; leaks process globals and CLI parsing; hard to run multiple instances.

- **Service singleton with global config:** Mutable `bridge.transport = ...` and global state.
  - Not chosen: increases hidden coupling; harder to test; discourages multiple isolated instances.

## Architecture

Split into engine + adapters:

- `IMessageBridge` (public facade): lifecycle + API surface.
- `EventBus`: internal queue backing `events(): AsyncIterable<IMessageEvent>`.
- `Transport` (opt-in): receives the same events for stdout/file/custom sinks; omitted by default.
- `StateStore` (SQLite rooted at `stateDir/db/ibridge.sqlite`): users/auth_codes/sessions/cursors.
- `ChatDb` reader: read-only access to `~/Library/Messages/chat.db`; provides `getMaxRowId()` + `readSinceRowId()`.
- `Poller`: interval reads new chat.db rows and hands them to the handler.
- `MessageHandler`: normalization (E.164), allowlist/session/auth logic, replies and email triggers.
- Adapters:
  - `MessagesSender` (AppleScript via `/usr/bin/osascript`)
  - `MailSender` (AppleScript via `/usr/bin/osascript`)

CLI parity: CLI constructs the bridge with CLI defaults (e.g., `stateDir=./var` and stdout+file transport) and maps subcommands to library methods.

## Data Flow

Startup:

1) Parent calls `createIMessageBridge({ stateDir, transport? })`.
2) `bridge.start()`:
   - validates `stateDir` is writable; creates required dirs with private perms
   - runs migrations
   - runs macOS prereq checks (Full Disk Access for chat.db; Automation for Messages/Mail)
   - initializes cursor: if missing, fast-forward to `chat.db max(ROWID)` to avoid replay

Polling tick:

1) Read chat.db rows with `ROWID > lastRowId` (bounded batch).
2) For each row:
   - emit `imessage_inbound`/`imessage_outbound` with `phase:"observed"`
   - normalize phone; if not strict E.164, mark allowlisted/authenticated false and skip auth workflow
   - allowlisted + unauthenticated: send iMessage auth-required reply and send email code (respect cooldown)
   - allowlisted + unauthenticated + body matches code: verify, persist session, optionally emit auth event
   - authenticated: parent app can act on inbound events with `authenticated:true`

Outputs:

- Always through `bridge.events()`.
- Optional `transport` mirrors events to stdout/file/custom sink.

## Error Handling

- Startup: fail fast (reject `start()`) with actionable guidance.
- Runtime:
  - never crash the process for a single message
  - emit structured error events (`receive_error`, `send_error`, `email_error`)
  - use bounded backoff/suppression for repeated failures
  - sanitize error strings to avoid leaking message bodies/auth codes via exception text

## Testing Strategy

- Inject fake `ChatDb` and fake senders (Messages/Mail) for deterministic tests.
- Inject `now()` and use fake timers.
- Coverage focus:
  - cursor/fast-forward behavior
  - allowlist/auth/session rules
  - transport behavior (silent default; opt-in sinks)
  - prereq failures are actionable
  - error sanitization and backoff

## Open Questions

- None (initial design validated). Future: consider multi-instance support (multiple bridges) and optional IPC for cross-process use.
