import Database from "better-sqlite3"

import type { IMessageEvent } from "./types"
import { normalizeStrictE164OrNull } from "./phone"
import { generateAuthCode, hashAuthCode, parseAuthCodeOrNull, verifyAuthCode } from "./auth"
import { ResendCooldownTracker } from "./resendCooldown"
import { unixMsToIso } from "./time"

const AUTO_REPLY_TEXT = "You need to authenticate. Check your email for a code and reply here with it."
const CODE_TTL_MS = 5 * 60 * 1000
const RESEND_COOLDOWN_MS = 60 * 1000
const SESSION_TTL_MS = 24 * 60 * 60 * 1000
const AUTH_MAX_ATTEMPTS = 10

const AUTH_CODE_PERSIST_RECOVERY_TEXT =
  "Sorry - temporary error saving your code. Please message again in a minute to request a new code."

export type AuthCodeIssueOutcome =
  | { outcome: "sent" }
  | { outcome: "skipped_not_allowlisted" }
  | { outcome: "skipped_cooldown" }
  | { outcome: "attempt_persist_failed" }
  | { outcome: "email_failed" }
  | { outcome: "persist_failed" }

export type ChatDbMessageRow = {
  rowid: number
  guid: string | null
  text: string | null
  is_from_me: number
  handle: string | null
  unix_ms: number
}

export type MessageHandlingDeps = {
  db: Database.Database
  nowMs: () => number
  nowIso: () => string
  emit: (evt: IMessageEvent) => void | Promise<void>
  sendIMessage: (toPhoneE164: string, text: string) => void | Promise<void>
  sendMail: (toEmail: string, subject: string, body: string) => void | Promise<void>
  resendCooldown: ResendCooldownTracker
  formatError: (err: unknown) => string
}

function isAllowlistedEnabled(db: Database.Database, phoneE164: string): boolean {
  const row = db.prepare("select enabled from users where phone_e164 = ?").get(phoneE164) as
    | { enabled: number }
    | undefined
  return row !== undefined && row.enabled === 1
}

function isSessionActive(db: Database.Database, phoneE164: string, nowMs: number): boolean {
  const row = db.prepare("select session_expires_at from sessions where phone_e164 = ?").get(phoneE164) as
    | { session_expires_at: number }
    | undefined
  if (row === undefined) return false
  return nowMs < row.session_expires_at
}

function tryVerifyAndActivate(db: Database.Database, phoneE164: string, code: string, nowMs: number): boolean {
  const row = db
    .prepare("select code_hash, code_salt, expires_at, attempt_count from auth_codes where phone_e164 = ?")
    .get(phoneE164) as
    | { code_hash: string; code_salt: string; expires_at: number; attempt_count: number }
    | undefined

  if (row === undefined) return false
  if (nowMs > row.expires_at) return false
  if (row.attempt_count >= AUTH_MAX_ATTEMPTS) return false

  const ok = verifyAuthCode(code, { hashHex: row.code_hash, saltHex: row.code_salt })

  db.transaction(() => {
    if (ok) {
      db.prepare("delete from auth_codes where phone_e164 = ?").run(phoneE164)
      db.prepare(
        "insert into sessions (phone_e164, session_expires_at, last_auth_at) values (?, ?, ?) on conflict(phone_e164) do update set session_expires_at=excluded.session_expires_at, last_auth_at=excluded.last_auth_at"
      ).run(phoneE164, nowMs + SESSION_TTL_MS, nowMs)
    } else {
      db.prepare("update auth_codes set attempt_count = min(attempt_count + 1, 10) where phone_e164 = ?").run(phoneE164)
    }
  })()

  return ok
}

function looksLikeAutomationDenied(output: string): boolean {
  const s = output.toLowerCase()
  return (
    s.includes("not authorized to send apple events") ||
    s.includes("not authorised to send apple events") ||
    s.includes("automation") ||
    s.includes("apple events") ||
    s.includes("-1743") ||
    s.includes("appleevent")
  )
}

function safeAuthCodeEmailErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  if (looksLikeAutomationDenied(msg)) {
    return [
      "Mail.app Automation permission denied while sending auth code email.",
      "Grant Automation access:",
      "System Settings -> Privacy & Security -> Automation",
      "Then enable Mail for Terminal (or whichever app runs iBridge)."
    ].join("\n")
  }
  return "Failed to send auth code email."
}

export async function maybeIssueAndEmailNewCode(
  deps: MessageHandlingDeps,
  phoneE164: string
): Promise<AuthCodeIssueOutcome> {
  const nowMs = deps.nowMs()

  const user = deps.db.prepare("select email from users where phone_e164 = ? and enabled = 1").get(phoneE164) as
    | { email: string }
    | undefined
  if (user === undefined) return { outcome: "skipped_not_allowlisted" }

  const existing = deps.db.prepare("select last_sent_at from auth_codes where phone_e164 = ?").get(phoneE164) as
    | { last_sent_at: number }
    | undefined

  const attemptRow = deps.db
    .prepare("select last_attempt_at from auth_email_attempts where phone_e164 = ?")
    .get(phoneE164) as
    | { last_attempt_at: number }
    | undefined

  const lastAttemptInMem = deps.resendCooldown.getLastAttemptMs(phoneE164, nowMs)
  const lastAttemptMs = Math.max(
    existing?.last_sent_at ?? Number.NEGATIVE_INFINITY,
    attemptRow?.last_attempt_at ?? Number.NEGATIVE_INFINITY,
    lastAttemptInMem ?? Number.NEGATIVE_INFINITY
  )

  if (Number.isFinite(lastAttemptMs)) {
    const deltaMs = Math.max(0, nowMs - lastAttemptMs)
    if (deltaMs < RESEND_COOLDOWN_MS) return { outcome: "skipped_cooldown" }
  }

  // Persist the attempt first so the 1/min limit is strict across daemon restarts,
  // including when email send (or later code persistence) fails.
  try {
    deps.db
      .prepare(
        "insert into auth_email_attempts (phone_e164, last_attempt_at) values (?, ?) on conflict(phone_e164) do update set last_attempt_at=excluded.last_attempt_at"
      )
      .run(phoneE164, nowMs)
  } catch (err) {
    await deps.emit({
      type: "receive_error",
      at: deps.nowIso(),
      data: {
        action: "auth_email_attempt_persist",
        phone_e164: phoneE164,
        error: deps.formatError(err)
      }
    })
    return { outcome: "attempt_persist_failed" }
  }

  // Set in-memory attempt too to reduce DB churn within a single process.
  deps.resendCooldown.markAttempt(phoneE164, nowMs)

  const code = generateAuthCode()
  const hashed = hashAuthCode(code)
  const subject = "iMessage authentication code"
  const body = `Your code is: ${code}\n\nIt expires in 5 minutes.`

  try {
    await deps.sendMail(user.email, subject, body)
  } catch (err) {
    await deps.emit({
      type: "email_error",
      at: deps.nowIso(),
      data: {
        phone_e164: phoneE164,
        error: safeAuthCodeEmailErrorMessage(err)
      }
    })
    return { outcome: "email_failed" }
  }

  const expiresAt = nowMs + CODE_TTL_MS
  try {
    deps.db
      .prepare(
        "insert into auth_codes (phone_e164, code_hash, code_salt, issued_at, expires_at, last_sent_at, attempt_count) values (?, ?, ?, ?, ?, ?, 0) on conflict(phone_e164) do update set code_hash=excluded.code_hash, code_salt=excluded.code_salt, issued_at=excluded.issued_at, expires_at=excluded.expires_at, last_sent_at=excluded.last_sent_at, attempt_count=0"
      )
      .run(phoneE164, hashed.hashHex, hashed.saltHex, nowMs, expiresAt, nowMs)
  } catch (err) {
    // Email send succeeded; do not throw and trigger daemon retries (which would resend email).
    await deps.emit({
      type: "receive_error",
      at: deps.nowIso(),
      data: {
        action: "auth_code_persist",
        phone_e164: phoneE164,
        error: deps.formatError(err)
      }
    })

    return { outcome: "persist_failed" }
  }

  // DB now tracks cooldown; drop the in-memory entry.
  deps.resendCooldown.clear(phoneE164)

  await deps.emit({
    type: "auth_code_sent",
    at: deps.nowIso(),
    data: {
      phone_e164: phoneE164,
      expires_at_ms: expiresAt
    }
  })

  return { outcome: "sent" }
}

export async function handleChatDbMessage(deps: MessageHandlingDeps, msg: ChatDbMessageRow): Promise<void> {
  const handle = normalizeStrictE164OrNull(msg.handle)
  const fromPhone = msg.is_from_me === 1 ? null : handle
  const toPhone = msg.is_from_me === 1 ? handle : null

  const processedAt = deps.nowIso()
  const observedAt = unixMsToIso(msg.unix_ms)

  const hasText = msg.text !== null
  const body = msg.text ?? ""

  let bodyIsAuthCode = false
  let codeReply: string | null = null
  let codeParseErr: unknown = null
  if (!hasText) {
    bodyIsAuthCode = false
    codeReply = null
    codeParseErr = null
  } else if (msg.is_from_me !== 1) {
    try {
      codeReply = parseAuthCodeOrNull(body)
      bodyIsAuthCode = codeReply !== null
    } catch (err) {
      codeParseErr = err
      bodyIsAuthCode = false
    }
  } else {
    try {
      bodyIsAuthCode = parseAuthCodeOrNull(body) !== null
    } catch {
      bodyIsAuthCode = false
    }
  }

  const isInbound = msg.is_from_me !== 1
  const allowlisted = fromPhone ? isAllowlistedEnabled(deps.db, fromPhone) : isInbound ? false : null
  const authenticated = fromPhone ? isSessionActive(deps.db, fromPhone, deps.nowMs()) : isInbound ? false : null

  await deps.emit({
    type: msg.is_from_me === 1 ? "imessage_outbound" : "imessage_inbound",
    at: observedAt,
    data: {
      phase: "observed",
      processed_at: processedAt,
      message_rowid: msg.rowid,
      message_guid: msg.guid,
      unix_ms: msg.unix_ms,
      from_phone_e164: fromPhone,
      to_phone_e164: toPhone,
      body,
      body_is_auth_code: bodyIsAuthCode,
      allowlisted,
      authenticated
    }
  })

  if (codeParseErr !== null) {
    await deps.emit({
      type: "receive_error",
      at: deps.nowIso(),
      data: {
        action: "auth_code_parse",
        phone_e164: fromPhone,
        message_rowid: msg.rowid,
        message_guid: msg.guid,
        error: deps.formatError(codeParseErr)
      }
    })
  }

  if (msg.is_from_me === 1) return
  if (fromPhone === null) return
  if (!hasText) return
  if (allowlisted !== true) return
  if (authenticated === true) return

  if (codeReply !== null) {
    const verified = tryVerifyAndActivate(deps.db, fromPhone, codeReply, deps.nowMs())
    if (verified) {
      try {
        await deps.sendIMessage(fromPhone, "Authenticated. Session active for 24h.")
      } catch (err) {
        await deps.emit({
          type: "send_error",
          at: deps.nowIso(),
          data: {
            phone_e164: fromPhone,
            action: "auth_success_reply",
            error: deps.formatError(err)
          }
        })
      }
      await deps.emit({
        type: "auth_success",
        at: deps.nowIso(),
        data: { phone_e164: fromPhone }
      })
      return
    }

    await deps.emit({
      type: "auth_failure",
      at: deps.nowIso(),
      data: { phone_e164: fromPhone }
    })
  }

  const issueOutcome = await maybeIssueAndEmailNewCode(deps, fromPhone)
  const replyText = issueOutcome.outcome === "persist_failed" ? AUTH_CODE_PERSIST_RECOVERY_TEXT : AUTO_REPLY_TEXT
  const sendAction = issueOutcome.outcome === "persist_failed" ? "auth_code_persist_recovery_hint" : "auth_required_reply"

  try {
    await deps.sendIMessage(fromPhone, replyText)
  } catch (err) {
    await deps.emit({
      type: "send_error",
      at: deps.nowIso(),
      data: {
        phone_e164: fromPhone,
        action: sendAction,
        error: deps.formatError(err)
      }
    })
  }
}
