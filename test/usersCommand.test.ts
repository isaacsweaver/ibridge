import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => {
  return {
    startCalls: 0,
    stopCalls: 0,
    startThrow: null as null | Error,
    addThrow: null as null | Error,
    listReturn: [] as Array<{
      phoneE164: string
      email: string
      displayName: string
      enabled: boolean
      createdAtMs: number
      updatedAtMs: number
    }>,
  }
})

vi.mock("../src/imessage/paths", () => {
  return {
    repoVarDir: () => "/abs/state",
  }
})

vi.mock("../src/library-api/imessageBridge", () => {
  return {
    createIMessageBridge: () => {
      return {
        start: async () => {
          state.startCalls += 1
          if (state.startThrow) throw state.startThrow
        },
        stop: async () => {
          state.stopCalls += 1
        },
        events: async function* () {},
        send: async () => {},
        users: {
          add: () => {
            if (state.addThrow) throw state.addThrow
          },
          remove: () => {},
          enable: () => {},
          disable: () => {},
          list: () => state.listReturn,
        },
      }
    },
  }
})

describe("usersCommand", () => {
  beforeEach(() => {
    process.exitCode = 0
    state.startCalls = 0
    state.stopCalls = 0
    state.startThrow = null
    state.addThrow = null
    state.listReturn = []
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("does not print stack traces for validation errors (review-engineer)", async () => {
    const { usersCommand } = await import("../src/imessage/users")

    const stderrWrites: string[] = []
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })

    const cmd = usersCommand()
    await cmd.parseAsync(["node", "test", "add", "--phone", "123", "--email", "a@example.com", "--name", "Alice"])

    expect(process.exitCode).toBe(1)
    expect(stderrWrites.join("")).toBe("--phone must be strict E.164 like +14155551212\n")
    expect(stderrWrites.join("")).not.toContain("\n    at")
    expect(state.startCalls).toBe(0)
    expect(state.stopCalls).toBe(0)
  })

  it("stops the SDK bridge when users.add throws (review-engineer)", async () => {
    const { usersCommand } = await import("../src/imessage/users")
    state.addThrow = new Error("db fail")

    const stderrWrites: string[] = []
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })

    const cmd = usersCommand()
    await cmd.parseAsync(["node", "test", "add", "--phone", "+14155551212", "--email", "a@example.com", "--name", "Alice"])

    expect(process.exitCode).toBe(1)
    expect(stderrWrites.join("")).toBe("db fail\n")
    expect(stderrWrites.join("")).not.toContain("\n    at")
    expect(state.startCalls).toBe(1)
    expect(state.stopCalls).toBe(1)
  })

  it("stops the SDK bridge when start() throws (review-engineer)", async () => {
    const { usersCommand } = await import("../src/imessage/users")
    state.startThrow = new Error("migrate fail")

    const stderrWrites: string[] = []
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })

    const cmd = usersCommand()
    await cmd.parseAsync(["node", "test", "list"])

    expect(process.exitCode).toBe(1)
    expect(stderrWrites.join("")).toBe("migrate fail\n")
    expect(state.startCalls).toBe(1)
    expect(state.stopCalls).toBe(1)
  })

  it("warns that users list output contains PII (phone/email)", async () => {
    const { usersCommand } = await import("../src/imessage/users")

    const stderrWrites: string[] = []
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })

    const stdoutWrites: string[] = []
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: any) => {
      stdoutWrites.push(String(chunk))
      return true
    })

    const cmd = usersCommand()
    await cmd.parseAsync(["node", "test", "list"])

    expect(process.exitCode).toBe(0)
    expect(stderrWrites.join("")).toBe("imessage users list: WARNING: output contains PII (phone/email).\n")
    expect(stdoutWrites.join("")).toBe("[]\n")
  })

  it("ignores EPIPE when stdout consumer closes early (review-security)", async () => {
    const { usersCommand } = await import("../src/imessage/users")

    const stderrWrites: string[] = []
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })

    vi.spyOn(process.stdout, "write").mockImplementation(() => {
      const err = new Error("EPIPE") as Error & { code?: string }
      err.code = "EPIPE"
      throw err
    })

    const cmd = usersCommand()
    await cmd.parseAsync(["node", "test", "list"])

    expect(process.exitCode).toBe(0)
    expect(stderrWrites.join("")).toBe("imessage users list: WARNING: output contains PII (phone/email).\n")
  })
})
