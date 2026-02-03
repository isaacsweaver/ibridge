Persona: planner (content) + engineer (write) | Refs: PRD-imessage, frd.md

ADRs:
ADR-001 | Receive iMessages via chat.db tail + send via AppleScript | Options: AppleScript-only; hybrid chat.db+AppleScript; native helper | Chosen: hybrid | Rationale: text-only receive reliability with Node-only scope |

Components:
COMP-001 | CLI | command parsing; invokes daemon/users mgmt/send | deps: COMP-002, COMP-005 |
COMP-002 | Daemon | orchestrates polling, auth, sending, logging | deps: COMP-003..COMP-008 |
COMP-003 | ChatDBReceiver | poll chat.db; emit normalized events; persist cursor | deps: COMP-006 |
COMP-004 | AppleScriptSender | send text to phone; send auto-replies | deps: Messages.app |
COMP-005 | UserStore(SQLite) | users CRUD; enabled gate | deps: SQLite |
COMP-006 | AuthStore(SQLite) | auth codes + sessions + cursor persistence | deps: SQLite |
COMP-007 | Mailer(Mail.app) | send email with code | deps: Mail.app |
COMP-008 | Logger | JSONL stdout + `./var/log/imessage.jsonl` | deps: filesystem |

APIs:
API-001 | FR-001 | CLI | `ibridge imessage serve` | auth: local operator | errors: exit codes |
API-002 | FR-003 | CLI | `ibridge imessage send --to +E164 --text ...` | auth: local operator | errors: invalid args, AppleScript fail |
API-003 | FR-004 | CLI | `ibridge imessage users add|remove|list|enable|disable` | auth: local operator | errors: DB fail, invalid E.164 |

Models:
MODEL-001 | FR-004 | users | phone_e164 PK, email, display_name, enabled, created_at, updated_at | relations: 1:1 to sessions/auth_codes by phone_e164 |
MODEL-002 | FR-005 | auth_codes | phone_e164 PK, code_hash, code_salt, issued_at, expires_at, last_sent_at, attempt_count | constraints: single active per phone; expires enforced |
MODEL-003 | FR-005 | auth_email_attempts | phone_e164 PK, last_attempt_at | constraints: one row per phone; last_attempt_at persisted even when email send fails; used for 1/min resend cooldown |
MODEL-004 | FR-005 | sessions | phone_e164 PK, session_expires_at, last_auth_at | constraints: session valid iff now < session_expires_at |
MODEL-005 | FR-002 | cursors | name PK, value | used for chat.db tail position |

NFRs:
NFR-001 | reliability | Emit events within 2s of message arrival under steady state | measure: timestamp delta in logs |
NFR-SEC-001 | security | Store auth codes only as salted hash, never plaintext | measure: DB inspection |
NFR-SEC-002 | security | Limit code verification attempts per phone per validity window (10 attempts) then lock until next reissue | measure: tests |
NFR-SEC-003 | security | Ensure log paths are private on disk: create/maintain `./var/log/` as mode 0700 and `./var/log/imessage.jsonl` as mode 0600. If either path already exists with broader permissions, the daemon must tighten permissions (chmod) at startup; if it cannot, it must fail fast with an actionable error. | measure: file mode check |
NFR-PRIV-001 | privacy | Auto-reply must not include email or other PII beyond the fixed string | measure: tests |
NFR-OPS-001 | operability | Clear startup errors for missing Full Disk Access / Automation permissions | measure: manual checklist |

Risks:
RISK-001 | spoofing sender handle formats | prob: med | impact: high | mitigation: strict E.164 only; non-E.164 never triggers auth |
RISK-002 | brute-force code guessing | prob: med | impact: med | mitigation: attempt limit + short expiry + reissue invalidates |
RISK-003 | log data exposure | prob: med | impact: high | mitigation: restrictive file perms; stdout JSONL includes message bodies/phone numbers by design (REQ-008), so operators must treat process-manager/system logs as sensitive and restrict access/retention/forwarding |
RISK-004 | AppleScript/Mail automation brittleness | prob: med | impact: med | mitigation: fail fast at startup; structured errors |
RISK-005 | chat.db schema drift | prob: low-med | impact: med | mitigation: minimal column usage; versioned query surface + tests with fixtures |

Trace:
FR-001→COMP-001/COMP-002/COMP-008→API-001→NFR-OPS-001
FR-002→COMP-003/COMP-006→MODEL-005→NFR-001
FR-003→COMP-004→API-002
FR-004→COMP-005→MODEL-001→API-003
FR-005→COMP-006/COMP-007→MODEL-002/MODEL-003→NFR-SEC-001..003
