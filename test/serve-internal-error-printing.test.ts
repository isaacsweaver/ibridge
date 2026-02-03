import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/imessage/paths", () => {
  return {
    repoVarDir: () => "/abs/state",
    macMessagesChatDbPath: () => "/fake/chat.db",
  }
})

vi.mock("../src/imessage/messages", () => {
  return {
    checkMessagesAutomationOrThrow: () => {},
    sendIMessageOrThrow: () => {},
  }
})

vi.mock("../src/imessage/mail", () => {
  return {
    checkMailAutomationOrThrow: () => {},
    sendMailOrThrow: () => {},
  }
})

vi.mock("../src/imessage/chatdb", () => {
  return {
    openChatDbOrThrow: () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
      }
    },
  }
})

vi.mock("../src/imessage/logging", () => {
  return {
    defaultIMessageStdoutEnabled: () => false,
    createLogger: () => {
      return {
        logEvent: () => {},
        close: async () => {},
      }
    },
  }
})

vi.mock("../src/library-api/imessageBridge", () => {
  return {
    createIMessageBridge: (cfg: any) => {
      return {
        start: async () => {
          if (typeof cfg.onInternalError === "function") {
            await cfg.onInternalError({
              code: "IMESSAGE_ENGINE_INTERNAL_ERROR",
              action: "emit",
              at: "2026-01-01T00:00:00.000Z",
              message: "raw pii: body=hello phone=+15551234567 email=test@example.com",
              details: { event_type: "receive_error" },
            })
          }
        },
        stop: async () => {},
        events: async function* () {},
        send: async () => {},
        users: {
          add: () => {},
          remove: () => {},
          enable: () => {},
          disable: () => {},
          list: () => [],
        },
      }
    },
  }
})

describe("serveCommand internal error stderr printing", () => {
  const originalDebugEnv = process.env.IBRIDGE_DEBUG_ERRORS

  beforeEach(() => {
    process.exitCode = 0
    delete process.env.IBRIDGE_DEBUG_ERRORS
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (originalDebugEnv === undefined) delete process.env.IBRIDGE_DEBUG_ERRORS
    else process.env.IBRIDGE_DEBUG_ERRORS = originalDebugEnv
  })

  it("prints only safe fields by default (no raw message)", async () => {
    const stderrWrites: string[] = []
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })

    let exitResolve: (code: number) => void
    const exitPromise = new Promise<number>((resolve) => {
      exitResolve = resolve
    })

    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      exitResolve(code ?? 0)
      return undefined as never
    }) as any)

    const { serveCommand } = await import("../src/imessage/serve")
    serveCommand().parse(["node", "test"])

    const exitCode = await exitPromise
    expect(exitCode).toBe(1)

    const out = stderrWrites.join("")
    expect(out).toContain("action=emit")
    expect(out).toContain("code=IMESSAGE_ENGINE_INTERNAL_ERROR")
    expect(out).not.toContain("raw pii")
    expect(out).not.toContain("+15551234567")
    expect(out).not.toContain("test@example.com")

    exitSpy.mockRestore()
    stderrSpy.mockRestore()
  })

  it("includes raw message/details when IBRIDGE_DEBUG_ERRORS=1", async () => {
    process.env.IBRIDGE_DEBUG_ERRORS = "1"

    const stderrWrites: string[] = []
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })

    let exitResolve: (code: number) => void
    const exitPromise = new Promise<number>((resolve) => {
      exitResolve = resolve
    })

    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      exitResolve(code ?? 0)
      return undefined as never
    }) as any)

    const { serveCommand } = await import("../src/imessage/serve")
    serveCommand().parse(["node", "test"])

    const exitCode = await exitPromise
    expect(exitCode).toBe(1)

    const out = stderrWrites.join("")
    expect(out).toContain("raw pii")
    expect(out).toContain("+15551234567")
    expect(out).toContain("test@example.com")
    expect(out).toContain("event_type")

    exitSpy.mockRestore()
    stderrSpy.mockRestore()
  })
})
