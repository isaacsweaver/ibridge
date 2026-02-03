import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

let chatDbCloseSpy: ReturnType<typeof vi.fn>
let loggerCloseSpy: ReturnType<typeof vi.fn>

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
  chatDbCloseSpy = vi.fn(() => {})

  return {
    openChatDbOrThrow: () => {
      return {
        close: chatDbCloseSpy,
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
      }
    },
  }
})

vi.mock("../src/imessage/logging", () => {
  loggerCloseSpy = vi.fn(async () => {})

  return {
    defaultIMessageStdoutEnabled: () => false,
    createLogger: () => {
      return {
        logEvent: () => {},
        close: loggerCloseSpy,
      }
    },
  }
})

vi.mock("../src/library-api/imessageBridge", () => {
  return {
    createIMessageBridge: () => {
      throw new Error("construct failed")
    },
  }
})

const originalPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    value: platform,
    configurable: true,
  })
}

describe("serveCommand bridge construction cleanup", () => {
  beforeEach(() => {
    process.exitCode = 0
    setPlatform("darwin")
  })

  afterEach(() => {
    setPlatform(originalPlatform)
    vi.restoreAllMocks()
  })

  it("closes chatDb/logger when createIMessageBridge throws (review-engineer)", async () => {
    const stderrWrites: string[] = []
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })

    const { serveCommand } = await import("../src/imessage/serve")
    serveCommand().parse(["node", "test"])

    expect(process.exitCode).toBe(1)
    expect(stderrWrites.join("")).toBe("construct failed\n")
    expect(chatDbCloseSpy).toHaveBeenCalledTimes(1)
    expect(loggerCloseSpy).toHaveBeenCalledTimes(1)
  })
})
