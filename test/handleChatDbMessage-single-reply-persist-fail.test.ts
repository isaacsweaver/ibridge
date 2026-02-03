import Database from "better-sqlite3"
import { describe, expect, it, vi } from "vitest"

import { migrateBridgeDb } from "../src/imessage/db"
import { ResendCooldownTracker } from "../src/imessage/resendCooldown"
import { handleChatDbMessage } from "../src/imessage/messageHandling"

describe("handleChatDbMessage single-reply behavior", () => {
  it("sends only recovery hint (not generic auto-reply) when auth_codes persist fails after email send", async () => {
    const db = new Database(":memory:")
    migrateBridgeDb(db)
    db.prepare(
      "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
    ).run("+14155551212", "a@example.com", "Alice")

    const realPrepare = db.prepare.bind(db)
    ;(db as any).prepare = (sql: string) => {
      if (sql.includes("insert into auth_codes")) {
        return {
          run: () => {
            throw new Error("disk i/o error")
          }
        }
      }
      return realPrepare(sql)
    }

    const events: any[] = []
    const sendIMessageCalls: Array<{ to: string; text: string }> = []
    const sendMail = vi.fn(async () => {})

    await handleChatDbMessage(
      {
        db,
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z",
        emit: async (evt) => {
          events.push(evt)
        },
        sendIMessage: async (to, text) => {
          sendIMessageCalls.push({ to, text })
        },
        sendMail,
        resendCooldown: new ResendCooldownTracker(),
        formatError: (err) => String(err)
      },
      {
        rowid: 1,
        guid: "g1",
        text: "hello",
        is_from_me: 0,
        handle: "+14155551212",
        unix_ms: 1
      }
    )

    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(sendIMessageCalls).toHaveLength(1)
    expect(sendIMessageCalls[0].to).toBe("+14155551212")
    expect(sendIMessageCalls[0].text).toMatch(/temporary error saving your code/i)
    expect(sendIMessageCalls[0].text).not.toMatch(/you need to authenticate/i)

    const recvErr = events.find((e) => e?.type === "receive_error" && e?.data?.action === "auth_code_persist")
    expect(recvErr).toBeTruthy()
  })
})
