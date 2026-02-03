# ibridge (Claude Code Guide)

This file is the single source of truth for how to build/run/validate this repo.

## What This Repo Is

`ibridge` is a macOS iMessage bridge:
- A CLI (`ibridge imessage ...`) for running a long-lived daemon and doing one-shot sends/user management.
- A library API (`createIMessageBridge`) that another Node app can embed and control.

The iMessage feature is defined by these docs:
- `docs/prds/imessage/imessage.md` (PRD)
- `docs/prds/imessage/frd.md` (FRD)
- `docs/prds/imessage/erd.md` (ERD)
- `docs/prds/imessage/integration-mapping.md`

## Commands

Install deps:
```bash
yarn install
```

Build + tests:
```bash
yarn build
yarn test
```

Run CLI in dev (TypeScript via tsx):
```bash
yarn dev --help
yarn dev imessage --help
```

Run built CLI:
```bash
yarn build
node dist/cli.js --help
node dist/cli.js imessage --help
```

### Daemon

Start:
```bash
yarn dev imessage serve
```

Disable stdout JSONL (still writes `./var/log/imessage.jsonl`):
```bash
yarn dev imessage serve --no-stdout
```

### Send

```bash
yarn dev imessage send --to +14155551212 --text "hello"
```

Disable stdout JSONL (still writes `./var/log/imessage.jsonl`):
```bash
yarn dev imessage send --to +14155551212 --text "hello" --no-stdout
```

### Allowlist Users (SQLite)

Add (strict E.164 phone numbers only):
```bash
yarn dev imessage users add --phone +14155551212 --email you@example.com --name "Alice"
```

List (prints PII to stdout):
```bash
yarn dev imessage users list
```

Enable/disable:
```bash
yarn dev imessage users disable --phone +14155551212
yarn dev imessage users enable --phone +14155551212
```

Remove:
```bash
yarn dev imessage users remove --phone +14155551212
```

## Runtime Expectations (Behavior)

### State + Logs

CLI state is always under `./var/` (relative to the repo working directory):
- SQLite: `./var/db/ibridge.sqlite`
- JSONL log file: `./var/log/imessage.jsonl`

The process refuses to run from unsafe/system directories (e.g. under `/var`, `/tmp`, `/private/var`, `/private/tmp`) to avoid writing sensitive state to system locations.

### stdout and PII

- By default, `imessage serve` and `imessage send` emit newline-delimited JSON events to stdout AND append to `./var/log/imessage.jsonl`.
- `--no-stdout` disables stdout emission for those two commands (file logging continues).
- `imessage users list` always prints allowlist records (PII) to stdout.

Treat both stdout capture and `./var/log/imessage.jsonl` as sensitive:
- Events include message bodies and phone numbers.
- Auth code replies (6-char codes) are part of message bodies and will appear in logs/events.

### iMessage Inbound/Outbound + Auth Workflow (Text-Only)

- Receive/observe: tail/poll `~/Library/Messages/chat.db` and emit `imessage_inbound` / `imessage_outbound` events with `data.phase="observed"`.
- Send: `imessage send` emits `imessage_outbound` with `data.phase="requested"`.
- Text-only: attachment/media content is out of scope. For `message.text = null`, events still emit with `body=""` and the auth workflow does not run.

Auth (per allowlisted sender phone number):
- Allowlist key is strict E.164 (`+` + digits). Non-E.164 senders are emit/log only.
- Allowlisted but not authenticated:
  - Exactly one iMessage reply is sent per inbound text.
  - A 6-character `A-Z0-9` code may be emailed (cooldown 1/min per phone).
  - User authenticates by replying via iMessage with the code.
- Codes: 5-minute TTL; attempts capped at 10 failed tries per issued code (clamped); 24-hour session persisted in SQLite.

Event schema is documented in `docs/prds/imessage/imessage.md`.

### macOS Permissions

For `imessage serve` on macOS:
- Full Disk Access for the process running node/tsx (to read `~/Library/Messages/chat.db`).
- Automation permission for controlling Messages.app and Mail.app (AppleScript).

The receiver enforces iMessage-only reads by filtering `message.service = 'iMessage'` and will fail fast if the `message.service` column is missing.

## Library Usage (Embed In Another App)

This package exports a library API:
- `import { createIMessageBridge } from "ibridge"`
- or `import { createIMessageBridge } from "ibridge/imessage"`

Minimal embedding example:
```ts
import { createIMessageBridge } from "ibridge/imessage"

const bridge = createIMessageBridge({
  // Library mode requires an ABSOLUTE path.
  stateDir: "/abs/path/to/ibridge-state",
  // Provide integrations for sends/emails.
  messagesSender: async (to, text) => {
    // call your Messages sender
  },
  mailSender: async (to, subject, body) => {
    // call your Mail sender
  }
})

await bridge.start()

for await (const evt of bridge.events()) {
  // consume events
}
```

Notes:
- If you do not consume `bridge.events()`, the internal event bus can apply backpressure.
- Transports can be provided to fan-out events (see `src/library-api/imessageBridge.ts`).

## Where To Look In Code

- CLI entrypoint: `src/cli.ts`
- CLI commands: `src/imessage/serve.ts`, `src/imessage/send.ts`, `src/imessage/users.ts`
- Core message/auth logic: `src/imessage/messageHandling.ts`
- chat.db polling (iMessage-only): `src/imessage/chatdb.ts`
- Library API: `src/library-api/imessageBridge.ts`

## Quick Verification Checklist

```bash
yarn test
yarn build
node dist/cli.js imessage --help
node dist/cli.js imessage serve --help
node dist/cli.js imessage send --help
```
