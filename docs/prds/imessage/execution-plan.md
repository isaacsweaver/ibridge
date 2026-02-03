[T0][DEPENDS_ON] Identify correct repo root and existing CLI conventions (repo-navigator)
- Output: entrypoints, command framework, where to add `imessage` module, package manager conventions
- Blocker: current cwd appears empty

[T1][SERIAL] Write docs from approved PRD/FRD/ERD into `docs/prds/imessage/` + update `docs/prds/capabilities.md` statuses (engineer)
- Status updates: brainstormed → draft → approved → planning → in-progress

[T2][SERIAL] Implement DB layer + migrations for users/auth_codes/sessions/cursors with TDD (engineer + qa-engineer)
- TDD: failing tests first (schema + constraints + code issuance/session rules)
- Outputs: SQLite schema + data access

[T3][SERIAL] Implement code issuance + verification + session gating (engineer)
- Enforce: 6-char A-Z0-9, 5m expiry, 1/min resend, reissue invalidates, attempt limit
- Transactionality: code clear + session write atomic

[T4][SERIAL] Implement Mail.app sender adapter (engineer)
- Fail fast on missing automation permission at startup (with actionable error)
- Ensure: do not persist new code unless email send succeeds

[T5][SERIAL] Implement Messages.app AppleScript sender adapter (engineer)
- Send: `send` command + auto-reply
- Fail fast on missing automation permission at startup

[T6][SERIAL] Implement chat.db receiver (engineer)
- Poll `~/Library/Messages/chat.db` with persisted cursor
- Text-only body extraction; ignore attachments
- Strict E.164 parse; non-E.164 => emit/log only, no auth workflow

[T7][SERIAL] Wire daemon `ibridge imessage serve` end-to-end (engineer)
- Emit JSONL to stdout AND append to `./var/log/imessage.jsonl`
- Ensure file perms are restrictive

[T8][PARALLEL] QA: unit + integration tests; fixture chat.db tests; run full suite (qa-engineer)
- Validate acceptance criteria AC-FR-001..007

[T9][SERIAL] Stage 1 review (review-engineer) → Stage 2 security+QA (security-engineer + qa-engineer)
- Iterate fixes via engineer as needed (max 3)

[T10][SERIAL] Integration verification (repo-navigator map + qa verify)
- Verify CLI `--help`, serve startup, send command, user mgmt, auth flow behavior

[T11][SERIAL] Phase 4.6 `/review-changes` skill invocation + final docs + completion summary (orchestrator flow)
