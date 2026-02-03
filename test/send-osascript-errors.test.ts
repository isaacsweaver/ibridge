import { afterEach, describe, expect, it, vi } from "vitest"

const originalDebugEnv = process.env.IBRIDGE_DEBUG_OSASCRIPT

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
  if (originalDebugEnv === undefined) {
    delete process.env.IBRIDGE_DEBUG_OSASCRIPT
  } else {
    process.env.IBRIDGE_DEBUG_OSASCRIPT = originalDebugEnv
  }
})

describe("osascript send error messaging", () => {
  it("Mail send redacts raw stdout/stderr by default and still includes Automation hint when denied", async () => {
    vi.doMock("../src/imessage/osascript", async (importActual) => {
      const actual = (await importActual()) as typeof import("../src/imessage/osascript")
      return {
        ...actual,
        runOsaScript: () => {
          return { ok: false, stdout: "Your code is: 123456\n", stderr: "Not authorized to send Apple events\n", status: 1 }
        }
      }
    })

    const { sendMailOrThrow } = await import("../src/imessage/mail")

    try {
      sendMailOrThrow("a@example.com", "sub", "Your code is: 123456")
      throw new Error("expected sendMailOrThrow to throw")
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      expect(msg).toMatch(/Failed to send mail via Mail\.app\./)
      expect(msg).toMatch(/osascript status:/)
      expect(msg).toMatch(/Automation/i)
      expect(msg).toMatch(/System Settings/i)
      expect(msg).toContain("IBRIDGE_DEBUG_OSASCRIPT")
      expect(msg).not.toContain("123456")
      expect(msg).not.toContain("Your code is")
    }
  })

  it("Mail send includes raw stdout/stderr when IBRIDGE_DEBUG_OSASCRIPT=1", async () => {
    process.env.IBRIDGE_DEBUG_OSASCRIPT = "1"

    vi.doMock("../src/imessage/osascript", async (importActual) => {
      const actual = (await importActual()) as typeof import("../src/imessage/osascript")
      return {
        ...actual,
        runOsaScript: () => {
          return { ok: false, stdout: "Your code is: 123456\n", stderr: "Syntax error\n", status: 1 }
        }
      }
    })

    const { sendMailOrThrow } = await import("../src/imessage/mail")

    try {
      sendMailOrThrow("a@example.com", "sub", "Your code is: 123456")
      throw new Error("expected sendMailOrThrow to throw")
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      expect(msg).toContain("stdout:")
      expect(msg).toContain("stderr:")
      expect(msg).toContain("Syntax error")
      expect(msg).toContain("Your code is")
      expect(msg).toContain("123456")
    }
  })

  it("Messages send redacts raw stdout/stderr by default and still includes Automation hint when denied", async () => {
    vi.doMock("../src/imessage/osascript", async (importActual) => {
      const actual = (await importActual()) as typeof import("../src/imessage/osascript")
      return {
        ...actual,
        runOsaScript: () => {
          return { ok: false, stdout: "super secret message\n", stderr: "Not authorized to send Apple events\n", status: 1 }
        }
      }
    })

    const { sendIMessageOrThrow } = await import("../src/imessage/messages")

    try {
      sendIMessageOrThrow("+14155551212", "super secret message")
      throw new Error("expected sendIMessageOrThrow to throw")
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      expect(msg).toMatch(/Failed to send iMessage via Messages\.app\./)
      expect(msg).toMatch(/osascript status:/)
      expect(msg).toMatch(/Automation/i)
      expect(msg).toContain("IBRIDGE_DEBUG_OSASCRIPT")
      expect(msg).not.toContain("super secret message")
    }
  })

  it("Messages send includes raw stdout/stderr when IBRIDGE_DEBUG_OSASCRIPT=1", async () => {
    process.env.IBRIDGE_DEBUG_OSASCRIPT = "1"

    vi.doMock("../src/imessage/osascript", async (importActual) => {
      const actual = (await importActual()) as typeof import("../src/imessage/osascript")
      return {
        ...actual,
        runOsaScript: () => {
          return { ok: false, stdout: "some output\n", stderr: "AppleScript error -2741\nsuper secret message\n", status: 1 }
        }
      }
    })

    const { sendIMessageOrThrow } = await import("../src/imessage/messages")

    try {
      sendIMessageOrThrow("+14155551212", "super secret message")
      throw new Error("expected sendIMessageOrThrow to throw")
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      expect(msg).toContain("stdout:")
      expect(msg).toContain("stderr:")
      expect(msg).toContain("-2741")
      expect(msg).toContain("super secret message")
    }
  })
})
