import fs from "node:fs"
import path from "node:path"

import Database from "better-sqlite3"
import { describe, expect, it } from "vitest"

import { hashAuthCode, verifyAuthCode } from "../src/imessage/auth"
import { migrateBridgeDb } from "../src/imessage/db"
import { maybeIssueAndEmailNewCode } from "../src/imessage/messageHandling"
import { ResendCooldownTracker } from "../src/imessage/resendCooldown"

function mkTempDbDir(): string {
  const rand = Math.random().toString(16).slice(2)
  return path.join(process.cwd(), "var", "qa", `auth-email-attempts-${rand}`)
}

async function withDbDir<T>(fn: (dbDir: string) => Promise<T>): Promise<T> {
  const dbDir = mkTempDbDir()
  try {
    return await fn(dbDir)
  } finally {
    fs.rmSync(dbDir, { recursive: true, force: true })
  }
}

function openDb(dbDir: string): Database.Database {
  fs.mkdirSync(dbDir, { recursive: true })
  const file = path.join(dbDir, "ibridge.sqlite")
  const db = new Database(file)
  migrateBridgeDb(db)
  return db
}

describe("auth email attempt cooldown persistence", () => {
  it("persists attempted-send timestamp on email failure and enforces cooldown after restart", async () => {
    await withDbDir(async (dbDir) => {
      const db1 = openDb(dbDir)
      db1
        .prepare(
          "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
        )
        .run("+14155551212", "a@example.com", "Alice")

      const events1: any[] = []
      let mailCalls = 0

      await maybeIssueAndEmailNewCode(
        {
          db: db1,
          nowMs: () => 0,
          nowIso: () => "2026-01-01T00:00:00.000Z",
          emit: (evt) => {
            events1.push(evt)
          },
          sendIMessage: async () => {},
          sendMail: async () => {
            mailCalls++
            throw new Error("boom")
          },
          resendCooldown: new ResendCooldownTracker(),
          formatError: (err) => String(err)
        },
        "+14155551212"
      )

      const attempt1 = db1
        .prepare("select last_attempt_at from auth_email_attempts where phone_e164 = ?")
        .get("+14155551212") as any
      expect(attempt1?.last_attempt_at).toBe(0)
      expect(events1.some((e) => e?.type === "email_error")).toBe(true)
      expect(mailCalls).toBe(1)
      db1.close()

      // simulate daemon restart: new DB connection, new in-memory cooldown tracker
      const db2 = openDb(dbDir)
      const events2: any[] = []

      await maybeIssueAndEmailNewCode(
        {
          db: db2,
          nowMs: () => 1000,
          nowIso: () => "2026-01-01T00:00:01.000Z",
          emit: (evt) => {
            events2.push(evt)
          },
          sendIMessage: async () => {},
          sendMail: async () => {
            throw new Error("should not send during cooldown")
          },
          resendCooldown: new ResendCooldownTracker(),
          formatError: (err) => String(err)
        },
        "+14155551212"
      )

      expect(events2.some((e) => e?.type === "email_error")).toBe(false)
      db2.close()
    })
  })

  it("updates attempted-send timestamp on success", async () => {
    await withDbDir(async (dbDir) => {
      const db = openDb(dbDir)
      db.prepare(
        "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
      ).run("+14155551212", "a@example.com", "Alice")

      let mailCalls = 0
      await maybeIssueAndEmailNewCode(
        {
          db,
          nowMs: () => 0,
          nowIso: () => "2026-01-01T00:00:00.000Z",
          emit: async () => {},
          sendIMessage: async () => {},
          sendMail: async () => {
            mailCalls++
          },
          resendCooldown: new ResendCooldownTracker(),
          formatError: (err) => String(err)
        },
        "+14155551212"
      )

      const attemptA = db
        .prepare("select last_attempt_at from auth_email_attempts where phone_e164 = ?")
        .get("+14155551212") as any
      expect(attemptA?.last_attempt_at).toBe(0)
      const sentA = db.prepare("select last_sent_at from auth_codes where phone_e164 = ?").get("+14155551212") as any
      expect(sentA?.last_sent_at).toBe(0)

      await maybeIssueAndEmailNewCode(
        {
          db,
          nowMs: () => 61_000,
          nowIso: () => "2026-01-01T00:01:01.000Z",
          emit: async () => {},
          sendIMessage: async () => {},
          sendMail: async () => {
            mailCalls++
          },
          resendCooldown: new ResendCooldownTracker(),
          formatError: (err) => String(err)
        },
        "+14155551212"
      )

      const attemptB = db
        .prepare("select last_attempt_at from auth_email_attempts where phone_e164 = ?")
        .get("+14155551212") as any
      expect(attemptB?.last_attempt_at).toBe(61_000)
      expect(mailCalls).toBe(2)
      db.close()
    })
  })

  it("does not invalidate existing unexpired auth_codes when email send fails", async () => {
    await withDbDir(async (dbDir) => {
      const db = openDb(dbDir)
      db.prepare(
        "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
      ).run("+14155551212", "a@example.com", "Alice")

      const hashed = hashAuthCode("ABC123")
      db.prepare(
        "insert into auth_codes (phone_e164, code_hash, code_salt, issued_at, expires_at, last_sent_at, attempt_count) values (?, ?, ?, ?, ?, ?, 0)"
      ).run("+14155551212", hashed.hashHex, hashed.saltHex, 0, 5 * 60 * 1000, 0)

      const before = db
        .prepare("select code_hash, code_salt, expires_at, last_sent_at, attempt_count from auth_codes where phone_e164 = ?")
        .get("+14155551212") as any
      expect(verifyAuthCode("ABC123", { hashHex: before.code_hash, saltHex: before.code_salt })).toBe(true)

      await maybeIssueAndEmailNewCode(
        {
          db,
          nowMs: () => 61_000,
          nowIso: () => "2026-01-01T00:01:01.000Z",
          emit: async () => {},
          sendIMessage: async () => {},
          sendMail: async () => {
            throw new Error("boom")
          },
          resendCooldown: new ResendCooldownTracker(),
          formatError: (err) => String(err)
        },
        "+14155551212"
      )

      const after = db
        .prepare("select code_hash, code_salt, expires_at, last_sent_at, attempt_count from auth_codes where phone_e164 = ?")
        .get("+14155551212") as any
      expect(after).toEqual(before)
      expect(verifyAuthCode("ABC123", { hashHex: after.code_hash, saltHex: after.code_salt })).toBe(true)

      const attempt = db
        .prepare("select last_attempt_at from auth_email_attempts where phone_e164 = ?")
        .get("+14155551212") as any
      expect(attempt?.last_attempt_at).toBe(61_000)
      db.close()
    })
  })
})
