# ibridge

iMessage bridge daemon and CLI.

Agent/runbook guides:
- `CLAUDE.md`
- `OPENCODE.md`

## Requirements

- macOS (for `imessage serve`)
- Yarn

## Install

```bash
yarn install
```

## Run (Dev)

Runs the TypeScript CLI directly (no `dist/` build required).

```bash
yarn dev --help
yarn dev imessage --help
```

### Allowlist Users

Add (strict E.164 phone numbers):

```bash
yarn dev imessage users add --phone +14155551212 --email you@example.com --name "Alice"
```

List:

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

Notes:

- State is stored under `./var/` by default (relative to the current working directory):
  - `./var/db/ibridge.sqlite`
  - `./var/log/imessage.jsonl`
- If you run the daemon from an unexpected working directory (for example `/`), it will refuse to start (to avoid writing to system directories).
- `imessage users list` prints PII (phones/emails) to stdout.

### Daemon

Start:

```bash
yarn dev imessage serve
```

Disable stdout JSONL (still appends to `./var/log/imessage.jsonl`):

```bash
yarn dev imessage serve --no-stdout
```

### Send

```bash
yarn dev imessage send --to +14155551212 --text "hello"
```

Disable stdout JSONL (still appends to `./var/log/imessage.jsonl`):

```bash
yarn dev imessage send --to +14155551212 --text "hello" --no-stdout
```

## Run (Built)

```bash
yarn build
node dist/cli.js --help
```

## macOS Permissions (for `imessage serve`)

- Full Disk Access for the app running `node` (to read `~/Library/Messages/chat.db`)
- Automation permission for controlling:
  - Messages.app
  - Mail.app
