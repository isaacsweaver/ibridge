import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => {
  return {
    bridgeCfgs: [] as any[],
    loggerEvents: [] as any[],
    stdoutWrites: [] as string[],
    stderrWrites: [] as string[],
    defaultStdoutEnabled: false,
    triggerInternalErrorSync: false,
    internalErrorRejection: null as unknown,
  }
})

vi.mock("../src/imessage/paths", () => {
  return {
    repoVarDir: () => "/abs/state",
    macMessagesChatDbPath: () => "/fake/chat.db",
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

vi.mock("../src/imessage/logging", () => {
  return {
    defaultIMessageStdoutEnabled: () => state.defaultStdoutEnabled,
    createLogger: (opts: { stdout: boolean }) => {
      return {
        logEvent: (evt: any) => {
          state.loggerEvents.push(evt)
          if (opts.stdout) process.stdout.write(JSON.stringify(evt) + "\n")
        },
        close: async () => {},
      }
    },
  }
})

vi.mock("../src/library-api/imessageBridge", () => {
  class IMessageBridgeSendError extends Error {
    code: string
    constructor(code: string, message: string) {
      super(message)
      this.name = "IMessageBridgeSendError"
      this.code = code
    }
  }

  return {
    IMessageBridgeSendError,
    createIMessageBridge: (cfg: any) => {
      state.bridgeCfgs.push(cfg)
      const transports = Array.isArray(cfg?.transports) ? cfg.transports : []

       if (state.triggerInternalErrorSync && typeof cfg?.onInternalError === "function") {
         state.internalErrorRejection = null
         const p = cfg.onInternalError({
           code: "IMESSAGE_ENGINE_INTERNAL_ERROR",
           action: "emit",
           at: "2026-01-01T00:00:00.000Z",
           message: "raw pii: body=hello phone=+15551234567 email=test@example.com",
           details: { event_type: "receive_error" },
         })
         Promise.resolve(p).catch((err) => {
           state.internalErrorRejection = err
         })
       }

      return {
        start: async () => {
          for (const t of transports) {
            await Promise.resolve(
              t.logEvent({ type: "service_started", at: "2026-01-01T00:00:00.000Z", data: {} })
            )
          }
        },
        stop: async () => {
          for (const t of transports) {
            if (typeof t.close === "function") await Promise.resolve(t.close())
          }
        },
        events: async function* () {},
        send: async () => {
          for (const t of transports) {
            await Promise.resolve(
              t.logEvent({ type: "imessage_outbound", at: "2026-01-01T00:00:00.000Z", data: { phase: "requested" } })
            )
          }
        },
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

describe("CLI->SDK wrapper parity (LA-014)", () => {
  beforeEach(() => {
    state.bridgeCfgs.length = 0
    state.loggerEvents.length = 0
    state.stdoutWrites.length = 0
    state.stderrWrites.length = 0
    state.defaultStdoutEnabled = false
    state.triggerInternalErrorSync = false
    state.internalErrorRejection = null
    process.exitCode = 0
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: any) => {
      state.stdoutWrites.push(String(chunk))
      return true
    })
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      state.stderrWrites.push(String(chunk))
      return true
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("serveCommand constructs SDK bridge and passes explicit transports", async () => {
    const { serveCommand } = await import("../src/imessage/serve")
    serveCommand().parse(["node", "test"])

    expect(state.bridgeCfgs).toHaveLength(1)
    expect(state.bridgeCfgs[0].stateDir).toBe("/abs/state")
    expect(Array.isArray(state.bridgeCfgs[0].transports)).toBe(true)
    expect(state.bridgeCfgs[0].transports.length).toBeGreaterThan(0)
  })

  it("serveCommand does not expose --debug-errors (env-only)", async () => {
    const { serveCommand } = await import("../src/imessage/serve")
    expect(serveCommand().helpInformation()).not.toContain("--debug-errors")
  })

  it("serve emits JSONL to stdout by default and accepts --no-stdout", async () => {
    const { serveCommand } = await import("../src/imessage/serve")

    serveCommand().parse(["node", "test"])
    expect(state.stdoutWrites.join("")).toContain("service_started")
    expect(state.stderrWrites.join("")).toBe("")
    expect(process.exitCode).toBe(0)

    state.stdoutWrites.length = 0
    state.stderrWrites.length = 0
    process.exitCode = 0
    serveCommand().parse(["node", "test", "--no-stdout"])
    expect(state.stdoutWrites.join("")).toBe("")
    expect(process.exitCode).toBe(0)
  })

  it("sendCommand constructs SDK bridge and does not log service_started", async () => {
    const { sendCommand } = await import("../src/imessage/send")
    await sendCommand().parseAsync(["node", "test", "--to", "+14155551212", "--text", "hi"])

    expect(state.bridgeCfgs).toHaveLength(1)
    const types = state.loggerEvents.map((e) => e.type)
    expect(types).toContain("imessage_outbound")
    expect(types).not.toContain("service_started")
  })

  it("send emits JSONL to stdout by default and accepts --no-stdout", async () => {
    const { sendCommand } = await import("../src/imessage/send")
    await sendCommand().parseAsync(["node", "test", "--to", "+14155551212", "--text", "hi"])
    const out1 = state.stdoutWrites.join("")
    expect(out1).toContain("imessage_outbound")
    expect(out1).not.toContain("service_started")
    expect(state.stderrWrites.join("")).toBe("")
    expect(process.exitCode).toBe(0)

    state.stdoutWrites.length = 0
    state.stderrWrites.length = 0
    process.exitCode = 0
    await sendCommand().parseAsync(["node", "test", "--to", "+14155551212", "--text", "hi", "--no-stdout"])
    expect(state.stdoutWrites.join("")).toBe("")
    expect(state.stderrWrites.join("")).toBe("")
    expect(process.exitCode).toBe(0)
  })

  it("serve internal error callback is safe during bridge construction (no TDZ)", async () => {
    const exitCalls: number[] = []
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      exitCalls.push(code ?? 0)
      return undefined as never
    }) as any)

    state.triggerInternalErrorSync = true

    const { serveCommand } = await import("../src/imessage/serve")
    serveCommand().parse(["node", "test"])

    await Promise.resolve()
    await Promise.resolve()

    expect(state.internalErrorRejection).toBe(null)
    expect(exitCalls).toContain(1)
    exitSpy.mockRestore()
  })

  it("usersCommand constructs SDK bridge for list and preserves warning/output", async () => {
    const { usersCommand } = await import("../src/imessage/users")
    await usersCommand().parseAsync(["node", "test", "list"])

    expect(state.bridgeCfgs).toHaveLength(1)
    expect(state.stderrWrites.join("")).toBe("imessage users list: WARNING: output contains PII (phone/email).\n")
    expect(state.stdoutWrites.join("")).toBe("[]\n")
  })

  it("users add/remove/enable/disable are silent and exit 0 on success", async () => {
    const { usersCommand } = await import("../src/imessage/users")

    await usersCommand().parseAsync(["node", "test", "add", "--phone", "+14155551212", "--email", "a@example.com", "--name", "A"])
    expect(state.stdoutWrites.join("")).toBe("")
    expect(state.stderrWrites.join("")).toBe("")
    expect(process.exitCode).toBe(0)

    state.stdoutWrites.length = 0
    state.stderrWrites.length = 0
    await usersCommand().parseAsync(["node", "test", "remove", "--phone", "+14155551212"])
    expect(state.stdoutWrites.join("")).toBe("")
    expect(state.stderrWrites.join("")).toBe("")
    expect(process.exitCode).toBe(0)

    state.stdoutWrites.length = 0
    state.stderrWrites.length = 0
    await usersCommand().parseAsync(["node", "test", "enable", "--phone", "+14155551212"])
    expect(state.stdoutWrites.join("")).toBe("")
    expect(state.stderrWrites.join("")).toBe("")
    expect(process.exitCode).toBe(0)

    state.stdoutWrites.length = 0
    state.stderrWrites.length = 0
    await usersCommand().parseAsync(["node", "test", "disable", "--phone", "+14155551212"])
    expect(state.stdoutWrites.join("")).toBe("")
    expect(state.stderrWrites.join("")).toBe("")
    expect(process.exitCode).toBe(0)
  })
})
