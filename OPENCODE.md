# ibridge (OpenCode Guide)

This file is the single source of truth for OpenCode-style agents working in this repo.

If you are an agent: read `CLAUDE.md` too. The two files should stay consistent.

## What This Repo Is

`ibridge` is a macOS iMessage bridge:
- CLI: `ibridge imessage ...` (daemon + one-shot commands)
- Library: `createIMessageBridge()` for embedding in another Node app

Core docs:
- `docs/prds/imessage/imessage.md` (PRD)
- `docs/prds/imessage/frd.md` (FRD)
- `docs/prds/imessage/erd.md` (ERD)
- `docs/prds/imessage/integration-mapping.md`

## Commands

Install:
```bash
yarn install
```

Build + tests:
```bash
yarn build
yarn test
```

Dev CLI (TS via tsx):
```bash
yarn dev --help
yarn dev imessage --help
```

Built CLI:
```bash
yarn build
node dist/cli.js --help
node dist/cli.js imessage --help
```

## CLI Usage

Daemon:
```bash
yarn dev imessage serve
yarn dev imessage serve --no-stdout
```

Send:
```bash
yarn dev imessage send --to +14155551212 --text "hello"
yarn dev imessage send --to +14155551212 --text "hello" --no-stdout
```

Allowlist (SQLite):
```bash
yarn dev imessage users add --phone +14155551212 --email you@example.com --name "Alice"
yarn dev imessage users list
yarn dev imessage users disable --phone +14155551212
yarn dev imessage users enable --phone +14155551212
yarn dev imessage users remove --phone +14155551212
```

## Runtime Behavior (Must Match)

State + logs (always under repo cwd):
- SQLite: `./var/db/ibridge.sqlite`
- Log file: `./var/log/imessage.jsonl`

Stdout:
- `imessage serve` / `imessage send` emit JSONL to stdout by default and append to `./var/log/imessage.jsonl`.
- `--no-stdout` disables stdout emission for those two commands (file logging continues).
- `imessage users list` prints PII to stdout (always).

Security/PII notes:
- JSON events include message bodies and phone numbers by design.
- Auth-code replies (6-char codes) appear in `body` and therefore in logs.
- Treat stdout capture and `./var/log/imessage.jsonl` as sensitive.

iMessage-only:
- Receiver reads `~/Library/Messages/chat.db` and filters `message.service = 'iMessage'`.
- If `message.service` column is missing, the daemon fails fast.

Auth workflow (text-only):
- Allowlist key is strict E.164 (`+` + digits). Non-E.164 senders are emit/log only (no auto-reply, no email).
- Allowlisted but unauthenticated:
  - Exactly one iMessage reply per inbound text.
  - 6-char `A-Z0-9` code emailed to mapped email (cooldown 1/min per phone; persisted across restarts).
  - Authenticate by replying in iMessage with the code.
- Codes: 5-minute TTL; attempts capped at 10 (clamped); sessions last 24 hours and persist in SQLite.

## macOS Permissions

For `imessage serve`:
- Full Disk Access (read `~/Library/Messages/chat.db`)
- Automation permission (AppleScript) for:
  - Messages.app
  - Mail.app

## Library Usage

Exports:
- `import { createIMessageBridge } from "ibridge"`
- `import { createIMessageBridge } from "ibridge/imessage"`

Embedding example:
```ts
import { createIMessageBridge } from "ibridge/imessage"

const bridge = createIMessageBridge({
  stateDir: "/abs/path/to/ibridge-state",
  messagesSender: async (to, text) => {
    // send iMessage via your integration
  },
  mailSender: async (to, subject, body) => {
    // send email via your integration
  }
})

await bridge.start()
for await (const evt of bridge.events()) {
  // consume events
}
```

Important:
- If you do not consume `bridge.events()`, backpressure can occur.

## Where To Look In Code

- CLI entrypoint: `src/cli.ts`
- CLI commands: `src/imessage/serve.ts`, `src/imessage/send.ts`, `src/imessage/users.ts`
- Core message/auth logic: `src/imessage/messageHandling.ts`
- chat.db polling: `src/imessage/chatdb.ts`
- Library API: `src/library-api/imessageBridge.ts`
