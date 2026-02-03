import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/imessage/mail", () => {
  return {
    checkMailAutomationOrThrow: vi.fn(),
    sendMailOrThrow: vi.fn()
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
})

describe("maybeIssueAndEmailNewCode email failure handling", () => {
  it("does not leak auth code content in email_error logs", async () => {
    const { maybeIssueAndEmailNewCode } = await import("../src/imessage/serve")
    const mail = await import("../src/imessage/mail")

    ;(mail as any).sendMailOrThrow.mockImplementation(() => {
      throw new Error("osascript failed\nstdout: Your code is: 123456\nstderr: boom")
    })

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
           return { run: () => void 0 }
         }
         throw new Error(`unexpected sql: ${sql}`)
       }
     } as any

    await maybeIssueAndEmailNewCode(db, logger as any, "+14155551212", 0)

    const emailErr = events.find((e) => e.type === "email_error")
    expect(emailErr).toBeTruthy()
    const msg = String((emailErr as any).data.error)
    expect(msg).not.toContain("123456")
    expect(msg).not.toContain("Your code is")
  })

  it("enforces resend cooldown even when email send fails", async () => {
    const { maybeIssueAndEmailNewCode } = await import("../src/imessage/serve")
    const mail = await import("../src/imessage/mail")

    ;(mail as any).sendMailOrThrow.mockImplementation(() => {
      throw new Error("boom")
    })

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
           return { run: () => void 0 }
         }
         throw new Error(`unexpected sql: ${sql}`)
       }
     } as any

    await maybeIssueAndEmailNewCode(db, logger as any, "+14155551212", 0)
    await maybeIssueAndEmailNewCode(db, logger as any, "+14155551212", 1000)

    expect((mail as any).sendMailOrThrow).toHaveBeenCalledTimes(1)
    expect(events.filter((e) => e.type === "email_error")).toHaveLength(1)
  })

  it("includes Automation guidance when permission is denied", async () => {
    const { maybeIssueAndEmailNewCode } = await import("../src/imessage/serve")
    const mail = await import("../src/imessage/mail")

    ;(mail as any).sendMailOrThrow.mockImplementation(() => {
      throw new Error("Not authorized to send Apple events\nstdout: (redacted)")
    })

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
           return { run: () => void 0 }
         }
         throw new Error(`unexpected sql: ${sql}`)
       }
     } as any

    await maybeIssueAndEmailNewCode(db, logger as any, "+14155551212", 0)

    const emailErr = events.find((e) => e.type === "email_error")
    expect(emailErr).toBeTruthy()
    const msg = String((emailErr as any).data.error)
    expect(msg).toMatch(/Automation/i)
    expect(msg).toMatch(/System Settings/i)
  })

  it("clamps resend cooldown math for future last_sent_at", async () => {
    const { maybeIssueAndEmailNewCode } = await import("../src/imessage/serve")
    const mail = await import("../src/imessage/mail")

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
           // Simulate clock skew: DB timestamp is in the future.
           return { get: () => ({ last_sent_at: 5000 }) }
         }
         if (sql.includes("insert into auth_email_attempts")) {
           return { run: () => void 0 }
         }
         if (sql.includes("insert into auth_codes")) {
           return { run: () => void 0 }
         }
         throw new Error(`unexpected sql: ${sql}`)
       }
     } as any

    await maybeIssueAndEmailNewCode(db, logger as any, "+14155551212", 1000)

    expect((mail as any).sendMailOrThrow).toHaveBeenCalledTimes(0)
    expect(events.filter((e) => e.type === "auth_code_sent")).toHaveLength(0)
  })
})
