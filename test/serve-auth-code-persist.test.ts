import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/imessage/mail", () => {
  return {
    checkMailAutomationOrThrow: vi.fn(),
    sendMailOrThrow: vi.fn()
  }
})

vi.mock("../src/imessage/messages", () => {
  return {
    checkMessagesAutomationOrThrow: vi.fn(),
    sendIMessageOrThrow: vi.fn()
  }
})

describe("maybeIssueAndEmailNewCode", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
    delete process.env.IBRIDGE_DEBUG_ERRORS
  })

  it("redacts receive_error/send_error details by default when auth_codes write fails after email send", async () => {
    const { maybeIssueAndEmailNewCode } = await import("../src/imessage/serve")
    const mail = await import("../src/imessage/mail")
    const messages = await import("../src/imessage/messages")

    const events: Array<{ type: string; at: string; data: Record<string, unknown> }> = []
    const logger = {
      logEvent: (evt: any) => events.push(evt),
      close: async () => {}
    }

    const db = {
      prepare: (sql: string) => {
        if (sql.includes("select email from users")) {
          return { get: () => ({ email: "a@example.com" }) }
        }
        if (sql.includes("select last_attempt_at from auth_email_attempts")) {
          return { get: () => undefined }
        }
        if (sql.includes("select last_sent_at from auth_codes")) {
          return { get: () => undefined }
        }
        if (sql.includes("insert into auth_email_attempts")) {
          return { run: () => void 0 }
        }
        if (sql.includes("insert into auth_codes")) {
          return {
            run: () => {
              throw new Error("disk i/o error")
            }
          }
        }
        throw new Error(`unexpected sql: ${sql}`)
      }
    } as any

    await expect(maybeIssueAndEmailNewCode(db, logger as any, "+14155551212", 0)).resolves.toBeUndefined()
    expect((mail as any).sendMailOrThrow).toHaveBeenCalledTimes(1)
    expect((messages as any).sendIMessageOrThrow).toHaveBeenCalledTimes(0)

    const types = events.map((e) => e.type)
    expect(types).toContain("receive_error")
    expect(types).not.toContain("send_error")
    expect(types).not.toContain("auth_code_sent")

    const recvErr = events.find((e) => e.type === "receive_error")
    expect(recvErr).toBeTruthy()
    expect(recvErr?.data.action).toBe("auth_code_persist")
    expect(String(recvErr?.data.error)).toBe("Error (redacted)")
  })

  it("includes raw error messages when IBRIDGE_DEBUG_ERRORS=1", async () => {
    process.env.IBRIDGE_DEBUG_ERRORS = "1"

    const { maybeIssueAndEmailNewCode } = await import("../src/imessage/serve")
    const mail = await import("../src/imessage/mail")
    const messages = await import("../src/imessage/messages")

    const events: Array<{ type: string; at: string; data: Record<string, unknown> }> = []
    const logger = {
      logEvent: (evt: any) => events.push(evt),
      close: async () => {}
    }

    const db = {
      prepare: (sql: string) => {
        if (sql.includes("select email from users")) {
          return { get: () => ({ email: "a@example.com" }) }
        }
        if (sql.includes("select last_attempt_at from auth_email_attempts")) {
          return { get: () => undefined }
        }
        if (sql.includes("select last_sent_at from auth_codes")) {
          return { get: () => undefined }
        }
        if (sql.includes("insert into auth_email_attempts")) {
          return { run: () => void 0 }
        }
        if (sql.includes("insert into auth_codes")) {
          return {
            run: () => {
              throw new Error("disk i/o error")
            }
          }
        }
        throw new Error(`unexpected sql: ${sql}`)
      }
    } as any

    await expect(maybeIssueAndEmailNewCode(db, logger as any, "+14155551212", 0)).resolves.toBeUndefined()
    expect((mail as any).sendMailOrThrow).toHaveBeenCalledTimes(1)
    expect((messages as any).sendIMessageOrThrow).toHaveBeenCalledTimes(0)

    const recvErr = events.find((e) => e.type === "receive_error")
    expect(recvErr).toBeTruthy()
    expect(recvErr?.data.action).toBe("auth_code_persist")
    expect(String(recvErr?.data.error)).toContain("disk i/o error")
  })
})
