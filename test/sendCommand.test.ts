import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const loggerCloseSpy = vi.fn(async () => {})
  const createLoggerSpy = vi.fn(() => {
    return {
      logEvent: () => {},
      close: loggerCloseSpy,
    }
  })
  const createBridgeSpy = vi.fn()
  return { createLoggerSpy, loggerCloseSpy, createBridgeSpy }
})

vi.mock("../src/imessage/paths", () => {
  return {
    repoVarDir: () => "/abs/state",
  }
})

vi.mock("../src/imessage/messages", () => {
  return {
    sendIMessageOrThrow: () => {},
  }
})

vi.mock("../src/imessage/logging", () => {
  return {
    defaultIMessageStdoutEnabled: () => false,
    createLogger: mocks.createLoggerSpy,
  }
})

vi.mock("../src/library-api/imessageBridge", () => {
  class IMessageBridgeSendError extends Error {
    constructor(_code: string, message: string) {
      super(message)
      this.name = "IMessageBridgeSendError"
    }
  }

  return {
    IMessageBridgeSendError,
    createIMessageBridge: (...args: any[]) => mocks.createBridgeSpy(...args),
  }
})

import { sendCommand } from "../src/imessage/send"

const originalPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    value: platform,
    configurable: true,
  })
}

describe("sendCommand", () => {
  beforeEach(() => {
    process.exitCode = 0
    vi.clearAllMocks()
    setPlatform(originalPlatform)
  })

  afterEach(() => {
    setPlatform(originalPlatform)
    vi.restoreAllMocks()
  })

  it("fails fast on non-macOS with a clear error (review-engineer)", async () => {
    setPlatform("linux")

    const stderrWrites: string[] = []
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })

    await sendCommand().parseAsync(["node", "test", "--to", "+14155551212", "--text", "hi"])

    expect(process.exitCode).toBe(1)
    expect(stderrWrites.join("")).toBe("imessage send requires macOS (darwin)\n")
    expect(mocks.createLoggerSpy).not.toHaveBeenCalled()
    expect(mocks.createBridgeSpy).not.toHaveBeenCalled()
  })

  it("closes logger if createIMessageBridge throws during construction (review-engineer)", async () => {
    setPlatform("darwin")

    mocks.createBridgeSpy.mockImplementation(() => {
      throw new Error("construct failed")
    })

    const stderrWrites: string[] = []
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })

    await sendCommand().parseAsync(["node", "test", "--to", "+14155551212", "--text", "hi"])

    expect(process.exitCode).toBe(1)
    expect(stderrWrites.join("")).toBe("construct failed\n")
    expect(mocks.createLoggerSpy).toHaveBeenCalledTimes(1)
    expect(mocks.loggerCloseSpy).toHaveBeenCalledTimes(1)
  })

  it("catches sync throws from custom runSend deps (review-engineer)", async () => {
    const stderrWrites: string[] = []
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })
    const exitSpy = vi.spyOn(process, "exit")

    const cmd = sendCommand({
      runSend: (() => {
        throw new Error("boom")
      }) as any
    })

    await cmd.parseAsync(["node", "test", "--to", "+14155551212", "--text", "hi"])

    expect(process.exitCode).toBe(1)
    expect(stderrWrites.join("")).toBe("boom\n")
    expect(stderrWrites.join("")).not.toContain("\n    at")
    expect(exitSpy).not.toHaveBeenCalled()
  })
})
