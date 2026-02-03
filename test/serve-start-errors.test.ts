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
    createIMessageBridge: () => {
      return {
        start: async () => {
          throw new Error("start failed")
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

describe("serveCommand start error handling", () => {
  beforeEach(() => {
    process.exitCode = 0
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("prints start() error and exits 1", async () => {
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

    await Promise.resolve()
    await Promise.resolve()

    const exitCode = await exitPromise
    expect(exitCode).toBe(1)
    expect(stderrWrites.join("")).toBe("start failed\n")
    expect(stderrWrites.join("")).not.toContain("\n    at")

    exitSpy.mockRestore()
    stderrSpy.mockRestore()
  })
})
