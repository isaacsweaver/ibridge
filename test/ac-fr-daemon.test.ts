import fs from "node:fs"
import Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

type ChatDbMsg = {
  rowid: number
  guid: string | null
  text: string | null
  is_from_me: number
  handle: string | null
  unix_ms: number
}

const state = vi.hoisted(() => {
  const rand = Math.random().toString(16).slice(2)
  return {
    baseVarDir: `${process.cwd()}/var/qa/ac-fr-imessage-${rand}`,
    authCodeQueue: [] as string[],
    parseAuthCodeThrowCount: 0,
    throwOnEventTypes: new Set<string>(),
    loggerEvents: [] as Array<{ type: string; at: string; data: Record<string, unknown> }>,
    sendIMessageCalls: [] as Array<{ to: string; text: string }>,
    sendMailCalls: [] as Array<{ to: string; subject: string; body: string }>,
    messagesAutomationError: null as null | Error,
    mailAutomationError: null as null | Error,
    chatDbFactory:
      null as null | (() => { close: () => void; getMaxRowId: () => number; readSinceRowId: (lastRowId: number, limit: number) => ChatDbMsg[] })
  }
})

vi.mock("../src/imessage/paths", () => {
  return {
    repoVarDir: () => state.baseVarDir,
    repoVarLogFile: () => `${state.baseVarDir}/log/imessage.jsonl`,
    repoVarDbFile: () => `${state.baseVarDir}/db/ibridge.sqlite`,
    macMessagesChatDbPath: (_homeDir: string) => `${state.baseVarDir}/chat.db`
  }
})

vi.mock("../src/imessage/logging", () => {
  return {
    createLogger: () => {
      return {
        logEvent: (evt: { type: string; at: string; data: Record<string, unknown> }) => {
          if (state.throwOnEventTypes.has(evt.type)) {
            throw new Error(`logger failed: ${evt.type}`)
          }
          state.loggerEvents.push(evt)
        },
        close: async () => {}
      }
    },
    defaultIMessageStdoutEnabled: () => true
  }
})

vi.mock("../src/imessage/messages", () => {
  return {
    checkMessagesAutomationOrThrow: () => {
      if (state.messagesAutomationError) throw state.messagesAutomationError
    },
    sendIMessageOrThrow: (toPhoneE164: string, text: string) => {
      state.sendIMessageCalls.push({ to: toPhoneE164, text })
    }
  }
})

vi.mock("../src/imessage/mail", () => {
  return {
    checkMailAutomationOrThrow: () => {
      if (state.mailAutomationError) throw state.mailAutomationError
    },
    sendMailOrThrow: (toEmail: string, subject: string, body: string) => {
      state.sendMailCalls.push({ to: toEmail, subject, body })
    }
  }
})

vi.mock("../src/imessage/chatdb", () => {
  return {
    openChatDbOrThrow: (_chatDbPath: string) => {
      if (!state.chatDbFactory) throw new Error("test misconfigured: chatDbFactory")
      return state.chatDbFactory()
    }
  }
})

vi.mock("../src/imessage/messageHandling", async (importActual) => {
  const actual = (await importActual()) as typeof import("../src/imessage/messageHandling")
  return {
    ...actual,
    handleChatDbMessage: async (deps: any, msg: any) => {
      // Induce deterministic per-message handler failures without relying on transport behavior.
      const wrappedDeps = {
        ...deps,
        emit: async (evt: any) => {
          if (evt && typeof evt === "object" && "type" in evt) {
            const t = (evt as { type?: unknown }).type
            if (typeof t === "string" && state.throwOnEventTypes.has(t)) {
              throw new Error(`logger failed: ${t}`)
            }
          }
          return deps.emit(evt)
        }
      }
      return actual.handleChatDbMessage(wrappedDeps, msg)
    }
  }
})

vi.mock("../src/imessage/auth", async (importActual) => {
  const actual = (await importActual()) as typeof import("../src/imessage/auth")
  return {
    ...actual,
    generateAuthCode: () => {
      const next = state.authCodeQueue.shift()
      if (!next) throw new Error("test misconfigured: authCodeQueue empty")
      return next
    },
    parseAuthCodeOrNull: (body: string) => {
      if (state.parseAuthCodeThrowCount > 0) {
        state.parseAuthCodeThrowCount--
        throw new Error("parseAuthCodeOrNull failed")
      }
      return actual.parseAuthCodeOrNull(body)
    }
  }
})

import { migrateBridgeDb, openBridgeDb } from "../src/imessage/db"
import { sendCommand } from "../src/imessage/send"
import { serveCommand } from "../src/imessage/serve"
import { usersCommand } from "../src/imessage/users"
import { verifyAuthCode } from "../src/imessage/auth"

function resetFs(): void {
  fs.rmSync(state.baseVarDir, { recursive: true, force: true })
  fs.mkdirSync(state.baseVarDir, { recursive: true })
}

function openDbAndMigrate(): Database.Database {
  const db = openBridgeDb()
  migrateBridgeDb(db)
  return db
}

async function runServeForPolls(polls: number, startTime: Date): Promise<number> {
  const listeners = new Map<string, Array<() => void>>()
  const onSpy = vi.spyOn(process, "on").mockImplementation(((event: any, listener: any) => {
    const key = String(event)
    const arr = listeners.get(key) ?? []
    arr.push(listener as () => void)
    listeners.set(key, arr)
    return process as any
  }) as any)

  let exitResolve: (code: number) => void
  const exitPromise = new Promise<number>((resolve) => {
    exitResolve = resolve
  })
  const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    exitResolve(code ?? 0)
    return undefined as never
  }) as any)

  try {
    vi.useFakeTimers()
    vi.setSystemTime(startTime)

    serveCommand().parse(["node", "test"])

    for (let i = 0; i < polls; i++) {
      await vi.advanceTimersByTimeAsync(1000)
    }

    const sigint = listeners.get("SIGINT")?.[0]
    if (!sigint) throw new Error("test misconfigured: no SIGINT handler")
    sigint()
    await Promise.resolve()
    await Promise.resolve()
    return await exitPromise
  } finally {
    vi.useRealTimers()
    exitSpy.mockRestore()
    onSpy.mockRestore()
  }
}

beforeEach(() => {
  resetFs()
  state.authCodeQueue.length = 0
  state.parseAuthCodeThrowCount = 0
  state.throwOnEventTypes.clear()
  state.loggerEvents.length = 0
  state.sendIMessageCalls.length = 0
  state.sendMailCalls.length = 0
  state.messagesAutomationError = null
  state.mailAutomationError = null
  state.chatDbFactory = null
  process.exitCode = 0
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("AC-FR-007 prereqs", () => {
  it("exits non-zero with a single actionable error message", () => {
    state.messagesAutomationError = new Error("Automation denied")

    const stderrWrites: string[] = []
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })
    const exitSpy = vi.spyOn(process, "exit")

    serveCommand().parse(["node", "test"])

    expect(process.exitCode).toBe(1)
    expect(stderrWrites.join("")).toBe("Automation denied\n")
    expect(exitSpy).not.toHaveBeenCalled()
    stderrSpy.mockRestore()
  })
})

describe("AC-FR-004 users", () => {
  it("users add/disable/enable/remove persist to SQLite", async () => {
    const cmd = usersCommand()
    await cmd.parseAsync([
      "node",
      "test",
      "add",
      "--phone",
      "+14155551212",
      "--email",
      "a@example.com",
      "--name",
      "Alice"
    ])

    let db = openDbAndMigrate()
    const row1 = db.prepare("select phone_e164, email, display_name, enabled from users where phone_e164 = ?").get(
      "+14155551212"
    ) as any
    expect(row1.enabled).toBe(1)
    expect(row1.email).toBe("a@example.com")
    db.close()

    await cmd.parseAsync(["node", "test", "disable", "--phone", "+14155551212"])
    db = openDbAndMigrate()
    const row2 = db.prepare("select enabled from users where phone_e164 = ?").get("+14155551212") as any
    expect(row2.enabled).toBe(0)
    db.close()

    await cmd.parseAsync(["node", "test", "enable", "--phone", "+14155551212"])
    db = openDbAndMigrate()
    const row3 = db.prepare("select enabled from users where phone_e164 = ?").get("+14155551212") as any
    expect(row3.enabled).toBe(1)
    db.close()

    await cmd.parseAsync(["node", "test", "remove", "--phone", "+14155551212"])
    db = openDbAndMigrate()
    const row4 = db.prepare("select 1 as ok from users where phone_e164 = ?").get("+14155551212") as any
    expect(row4).toBeUndefined()
    db.close()
  })
})

describe("AC-FR-003 send command", () => {
  it("emits send_error when Messages send throws", async () => {
    const messagesMod = await import("../src/imessage/messages")
    const sendSpy = vi.spyOn(messagesMod, "sendIMessageOrThrow").mockImplementation(() => {
      throw new Error("send failed")
    })

    const stderrWrites: string[] = []
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })

    const cmd = sendCommand()
    await cmd.parseAsync(["node", "test", "--to", "+14155551212", "--text", "ABC123"])

    expect(process.exitCode).toBe(1)
    expect(stderrWrites.join("")).toBe("send failed\n")

    const types = state.loggerEvents.map((e) => e.type)
    expect(types).toContain("imessage_outbound")
    expect(types).toContain("send_error")

    const outbound = state.loggerEvents.find((e) => e.type === "imessage_outbound")
    expect(outbound?.data.body).toBe("ABC123")
    expect(outbound?.data.body_is_auth_code).toBe(true)
    sendSpy.mockRestore()
    stderrSpy.mockRestore()
  })

  it("adds body_is_auth_code to outbound events for non-code bodies", async () => {
    const cmd = sendCommand()
    await cmd.parseAsync(["node", "test", "--to", "+14155551212", "--text", "hello"])

    expect(process.exitCode).toBe(0)
    const outbound = state.loggerEvents.find((e) => e.type === "imessage_outbound")
    expect(outbound).toBeTruthy()
    expect(outbound?.data.body).toBe("hello")
    expect(outbound?.data.body_is_auth_code).toBe(false)
  })

  it("rejects invalid --to without attempting to send", async () => {
    const messagesMod = await import("../src/imessage/messages")
    const sendSpy = vi.spyOn(messagesMod, "sendIMessageOrThrow")

    const stderrWrites: string[] = []
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })

    const cmd = sendCommand()
    await cmd.parseAsync(["node", "test", "--to", "123", "--text", "hi"])

    expect(process.exitCode).toBe(1)
    expect(stderrWrites.join("")).toBe("--to must be strict E.164 like +14155551212\n")
    expect(stderrWrites.join("")).not.toContain("\n    at")
    expect(sendSpy).not.toHaveBeenCalled()
    sendSpy.mockRestore()
    stderrSpy.mockRestore()
  })
})

describe("AC-FR-002..006 daemon behavior", () => {
  it("adds body_is_auth_code to inbound events (and preserves body)", async () => {
    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [{ rowid: 1, guid: "g", text: "abc123", is_from_me: 0, handle: "+14155551212", unix_ms: 1 }]
      }
    }

    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))

    const inbound = state.loggerEvents.find((e) => e.type === "imessage_inbound")
    expect(inbound).toBeTruthy()
    expect(inbound?.data.body).toBe("abc123")
    expect(inbound?.data.body_is_auth_code).toBe(true)
  })

  it("sets body_is_auth_code=false for non-code inbound bodies", async () => {
    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [{ rowid: 1, guid: "g", text: "hello", is_from_me: 0, handle: "+14155551212", unix_ms: 1 }]
      }
    }

    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))

    const inbound = state.loggerEvents.find((e) => e.type === "imessage_inbound")
    expect(inbound).toBeTruthy()
    expect(inbound?.data.body).toBe("hello")
    expect(inbound?.data.body_is_auth_code).toBe(false)
  })

  it("adds body_is_auth_code to outbound observed events (and preserves body)", async () => {
    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [{ rowid: 1, guid: "g", text: "abc123", is_from_me: 1, handle: "+14155551212", unix_ms: 1 }]
      }
    }

    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))

    const outbound = state.loggerEvents.find((e) => e.type === "imessage_outbound" && e.data.phase === "observed")
    expect(outbound).toBeTruthy()
    expect(outbound?.data.body).toBe("abc123")
    expect(outbound?.data.body_is_auth_code).toBe(true)
    expect(outbound?.data.allowlisted).toBe(null)
    expect(outbound?.data.authenticated).toBe(null)
  })

  it("sets body_is_auth_code=false for non-code outbound observed bodies", async () => {
    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [{ rowid: 1, guid: "g", text: "hello", is_from_me: 1, handle: "+14155551212", unix_ms: 1 }]
      }
    }

    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))

    const outbound = state.loggerEvents.find((e) => e.type === "imessage_outbound" && e.data.phase === "observed")
    expect(outbound).toBeTruthy()
    expect(outbound?.data.body).toBe("hello")
    expect(outbound?.data.body_is_auth_code).toBe(false)
  })

  it("does not advance cursor on per-message handler error; does not skip message on restart", async () => {
    const db = openDbAndMigrate()
    db.prepare(
      "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
    ).run("+14155551212", "a@example.com", "Alice")
    db.close()

    const all: ChatDbMsg[] = [
      { rowid: 1, guid: "g1", text: "hello", is_from_me: 0, handle: "+14155551212", unix_ms: 1 },
      { rowid: 2, guid: "g2", text: "two", is_from_me: 0, handle: "+14155551212", unix_ms: 2 }
    ]

    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: (lastRowId: number, limit: number) => all.filter((m) => m.rowid > lastRowId).slice(0, limit)
      }
    }

    // force handler to throw after observing inbound
    state.throwOnEventTypes.add("imessage_inbound")
    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))

    const db1 = openDbAndMigrate()
    const cursor1 = db1.prepare("select value from cursors where name = ?").get("chatdb_last_rowid") as any
    expect(cursor1.value).toBe("0")
    db1.close()

    // restart: the row that failed previously must be reprocessed
    state.loggerEvents.length = 0
    state.throwOnEventTypes.clear()
    state.authCodeQueue.push("ABC123")
    await runServeForPolls(1, new Date("2026-01-01T00:00:10.000Z"))
    const rowids = state.loggerEvents
      .filter((e) => e.type === "imessage_inbound")
      .map((e) => (e.data.message_rowid as number) ?? null)
    expect(rowids).toEqual([1, 2])

    const db2 = openDbAndMigrate()
    const cursor2 = db2.prepare("select value from cursors where name = ?").get("chatdb_last_rowid") as any
    expect(cursor2.value).toBe("2")
    db2.close()
  })

  it("backs off repeated per-message handler failures on the same rowid (review-engineer)", async () => {
    const db = openDbAndMigrate()
    db.prepare(
      "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
    ).run("+14155551212", "a@example.com", "Alice")
    db.close()

    const all: ChatDbMsg[] = [{ rowid: 1, guid: "g1", text: "hello", is_from_me: 0, handle: "+14155551212", unix_ms: 1 }]
    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: (lastRowId: number, limit: number) => all.filter((m) => m.rowid > lastRowId).slice(0, limit)
      }
    }

    state.throwOnEventTypes.add("imessage_inbound")
    await runServeForPolls(5, new Date("2026-01-01T00:00:00.000Z"))

    const errs = state.loggerEvents.filter((e) => e.type === "receive_error" && e.data.message_rowid === 1)
    expect(errs).toHaveLength(2)

    const db1 = openDbAndMigrate()
    const cursor = db1.prepare("select value from cursors where name = ?").get("chatdb_last_rowid") as any
    expect(cursor.value).toBe("0")
    db1.close()
  })

  it("persists cursor and emits only unseen rows on restart (AC-FR-002)", async () => {
    const db = openDbAndMigrate()
    db.close()

    const all: ChatDbMsg[] = [
      { rowid: 1, guid: "g1", text: "one", is_from_me: 0, handle: "+14155551212", unix_ms: 1 },
      { rowid: 2, guid: "g2", text: "two", is_from_me: 0, handle: "+14155551212", unix_ms: 2 },
      { rowid: 3, guid: "g3", text: "three", is_from_me: 0, handle: "+14155551212", unix_ms: 3 }
    ]

    let firstCall = true
    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: (lastRowId: number, limit: number) => {
          const eligible = all.filter((m) => m.rowid > lastRowId)
          if (firstCall) {
            firstCall = false
            return eligible.slice(0, Math.min(2, limit))
          }
          return eligible.slice(0, limit)
        }
      }
    }

    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))
    const rowidsRun1 = state.loggerEvents
      .filter((e) => e.type === "imessage_inbound")
      .map((e) => (e.data.message_rowid as number) ?? null)
    expect(rowidsRun1).toEqual([1, 2])

    const db1 = openDbAndMigrate()
    const cursor1 = db1.prepare("select value from cursors where name = ?").get("chatdb_last_rowid") as any
    expect(cursor1.value).toBe("2")
    db1.close()

    // restart with full visibility
    state.loggerEvents.length = 0
    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: (lastRowId: number, limit: number) => all.filter((m) => m.rowid > lastRowId).slice(0, limit)
      }
    }
    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))
    const rowidsRun2 = state.loggerEvents
      .filter((e) => e.type === "imessage_inbound")
      .map((e) => e.data.message_rowid as number)
    expect(rowidsRun2).toEqual([3])

    const db2 = openDbAndMigrate()
    const cursor2 = db2.prepare("select value from cursors where name = ?").get("chatdb_last_rowid") as any
    expect(cursor2.value).toBe("3")
    db2.close()
  })

  it("does not trigger auth workflow for non-E.164 handles (AC-FR-006)", async () => {
    const db = openDbAndMigrate()
    db.prepare(
      "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
    ).run("+14155551212", "a@example.com", "Alice")
    db.close()

    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [{ rowid: 1, guid: "g", text: "hi", is_from_me: 0, handle: "4155551212", unix_ms: 1 }]
      }
    }

    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))

    expect(state.sendIMessageCalls).toHaveLength(0)
    expect(state.sendMailCalls).toHaveLength(0)

    const inbound = state.loggerEvents.find((e) => e.type === "imessage_inbound")
    expect(inbound).toBeTruthy()
    expect(inbound?.data.from_phone_e164).toBeNull()
    expect(inbound?.data.allowlisted).toBe(false)
    expect(inbound?.data.authenticated).toBe(false)
  })

  it("does not trigger auth workflow for non-text rows (message.text=null)", async () => {
    const db = openDbAndMigrate()
    db.prepare(
      "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
    ).run("+14155551212", "a@example.com", "Alice")
    db.close()

    state.authCodeQueue.push("ABC123")

    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [{ rowid: 1, guid: "g", text: null, is_from_me: 0, handle: "+14155551212", unix_ms: 1 }]
      }
    }

    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))

    expect(state.sendIMessageCalls).toHaveLength(0)
    expect(state.sendMailCalls).toHaveLength(0)

    const inbound = state.loggerEvents.find((e) => e.type === "imessage_inbound")
    expect(inbound).toBeTruthy()
    expect(inbound?.data.body).toBe("")
    expect(inbound?.data.allowlisted).toBe(true)
    expect(inbound?.data.authenticated).toBe(false)
  })

  it("does not treat disabled users as allowlisted (AC-FR-004)", async () => {
    const db = openDbAndMigrate()
    db.prepare(
      "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 0, 0, 0)"
    ).run("+14155551212", "a@example.com", "Alice")
    db.close()

    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [{ rowid: 1, guid: "g", text: "hi", is_from_me: 0, handle: "+14155551212", unix_ms: 1 }]
      }
    }

    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))

    expect(state.sendIMessageCalls).toHaveLength(0)
    expect(state.sendMailCalls).toHaveLength(0)

    const inbound = state.loggerEvents.find((e) => e.type === "imessage_inbound")
    expect(inbound?.data.allowlisted).toBe(false)
  })

  it("emits send_error when auto-reply send fails (AC-FR-003)", async () => {
    const db = openDbAndMigrate()
    db.prepare(
      "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
    ).run("+14155551212", "a@example.com", "Alice")
    db.close()

    state.authCodeQueue.push("ABC123")

    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [{ rowid: 1, guid: "g1", text: "hello", is_from_me: 0, handle: "+14155551212", unix_ms: 1 }]
      }
    }

    const messagesMod = await import("../src/imessage/messages")
    const sendSpy = vi.spyOn(messagesMod, "sendIMessageOrThrow").mockImplementation(() => {
      throw new Error("send failed")
    })

    const exitCode = await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))
    expect(exitCode).toBe(0)

    const sendErr = state.loggerEvents.find((e) => e.type === "send_error")
    expect(sendErr).toBeTruthy()
    expect(sendErr?.data.action).toBe("auth_required_reply")
    expect(String(sendErr?.data.error)).toBe("Error (redacted)")

    sendSpy.mockRestore()
  })

  it("does not crash on auth code parse errors; emits receive_error action=auth_code_parse", async () => {
    const db = openDbAndMigrate()
    db.prepare(
      "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
    ).run("+14155551212", "a@example.com", "Alice")
    db.close()

    state.authCodeQueue.push("ABC123")
    state.parseAuthCodeThrowCount = 1

    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [{ rowid: 1, guid: "g1", text: "hello", is_from_me: 0, handle: "+14155551212", unix_ms: 1 }]
      }
    }

    const exitCode = await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))
    expect(exitCode).toBe(0)

    const parseErr = state.loggerEvents.find((e) => e.type === "receive_error" && e.data.action === "auth_code_parse")
    expect(parseErr).toBeTruthy()

    const db2 = openDbAndMigrate()
    const cursor = db2.prepare("select value from cursors where name = ?").get("chatdb_last_rowid") as any
    expect(cursor.value).toBe("1")
    db2.close()
  })

  it("auto-replies every unauthenticated allowlisted inbound; emails code at most once/min (AC-FR-005)", async () => {
    const db = openDbAndMigrate()
    db.prepare(
      "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
    ).run("+14155551212", "a@example.com", "Alice")
    db.close()

    state.authCodeQueue.push("ABC123")

    let call = 0
    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => {
          call++
          if (call === 1) {
            return [{ rowid: 1, guid: "g1", text: "hello", is_from_me: 0, handle: "+14155551212", unix_ms: 1 }]
          }
          if (call === 2) {
            return [{ rowid: 2, guid: "g2", text: "ping", is_from_me: 0, handle: "+14155551212", unix_ms: 2 }]
          }
          return []
        }
      }
    }

    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))
    expect(state.sendIMessageCalls).toHaveLength(1)
    expect(state.sendMailCalls).toHaveLength(1)

    // run again at +30s
    state.loggerEvents.length = 0
    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [{ rowid: 2, guid: "g2", text: "ping", is_from_me: 0, handle: "+14155551212", unix_ms: 2 }]
      }
    }

    const exitCode = await runServeForPolls(1, new Date("2026-01-01T00:00:30.000Z"))
    expect(exitCode).toBe(0)

    // auto-reply again, but email not resent due to cooldown
    expect(state.sendIMessageCalls.length).toBeGreaterThanOrEqual(2)
    expect(state.sendMailCalls).toHaveLength(1)
  })

  it("reissues codes after cooldown, overwriting previous; correct code reply persists 24h session (AC-FR-005)", async () => {
    const db = openDbAndMigrate()
    db.prepare(
      "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
    ).run("+14155551212", "a@example.com", "Alice")
    db.close()

    state.authCodeQueue.push("ABC123", "DEF456")

    const messages: ChatDbMsg[] = [
      { rowid: 1, guid: "g1", text: "hello", is_from_me: 0, handle: "+14155551212", unix_ms: 1 },
      { rowid: 2, guid: "g2", text: "again", is_from_me: 0, handle: "+14155551212", unix_ms: 2 },
      { rowid: 3, guid: "g3", text: "DEF456", is_from_me: 0, handle: "+14155551212", unix_ms: 3 }
    ]

    let idx = 0
    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: (_lastRowId: number) => {
          idx++
          if (idx === 1) return [messages[0]]
          if (idx === 2) return [messages[1]]
          if (idx === 3) return [messages[2]]
          return []
        }
      }
    }

    // first run at t0: issues ABC123
    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))
    expect(state.sendMailCalls).toHaveLength(1)

    let db1 = openDbAndMigrate()
    const rowA = db1
      .prepare("select code_hash, code_salt, issued_at, expires_at, last_sent_at, attempt_count from auth_codes where phone_e164 = ?")
      .get("+14155551212") as any
    expect(rowA.attempt_count).toBe(0)
    expect(rowA.expires_at - rowA.issued_at).toBe(5 * 60 * 1000)
    expect(verifyAuthCode("ABC123", { hashHex: rowA.code_hash, saltHex: rowA.code_salt })).toBe(true)
    db1.close()

    // second run at +61s: reissues DEF456
    state.sendMailCalls.length = 0
    await runServeForPolls(1, new Date("2026-01-01T00:01:01.000Z"))
    expect(state.sendMailCalls).toHaveLength(1)

    db1 = openDbAndMigrate()
    const rowB = db1
      .prepare("select code_hash, code_salt, issued_at, expires_at, last_sent_at, attempt_count from auth_codes where phone_e164 = ?")
      .get("+14155551212") as any
    expect(verifyAuthCode("ABC123", { hashHex: rowB.code_hash, saltHex: rowB.code_salt })).toBe(false)
    expect(verifyAuthCode("DEF456", { hashHex: rowB.code_hash, saltHex: rowB.code_salt })).toBe(true)
    db1.close()

    // third run at +65s: reply with correct code creates session
    state.sendIMessageCalls.length = 0
    await runServeForPolls(1, new Date("2026-01-01T00:01:05.000Z"))

    const authSuccess = state.loggerEvents.find((e) => e.type === "auth_success")
    expect(authSuccess).toBeTruthy()

    const db2 = openDbAndMigrate()
    const sess = db2.prepare("select session_expires_at, last_auth_at from sessions where phone_e164 = ?").get(
      "+14155551212"
    ) as any
    expect(sess.session_expires_at - sess.last_auth_at).toBe(24 * 60 * 60 * 1000)
    db2.close()
  })

  it("persists session across restart and suppresses auth workflow (AC-FR-005)", async () => {
    const db = openDbAndMigrate()
    db.prepare(
      "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
    ).run("+14155551212", "a@example.com", "Alice")
    db.close()

    state.authCodeQueue.push("ABC123")

    // run 1: issue code
    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [{ rowid: 1, guid: "g1", text: "hello", is_from_me: 0, handle: "+14155551212", unix_ms: 1 }]
      }
    }
    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))

    // run 2: reply with correct code activates session
    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [{ rowid: 2, guid: "g2", text: "ABC123", is_from_me: 0, handle: "+14155551212", unix_ms: 2 }]
      }
    }
    await runServeForPolls(1, new Date("2026-01-01T00:00:05.000Z"))

    const db2 = openDbAndMigrate()
    const sess = db2.prepare("select session_expires_at, last_auth_at from sessions where phone_e164 = ?").get(
      "+14155551212"
    ) as any
    expect(sess).toBeTruthy()
    db2.close()

    // run 3: subsequent inbound is authenticated and triggers no email/auto-reply
    state.sendIMessageCalls.length = 0
    state.sendMailCalls.length = 0
    state.loggerEvents.length = 0
    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: () => [{ rowid: 3, guid: "g3", text: "hi", is_from_me: 0, handle: "+14155551212", unix_ms: 3 }]
      }
    }
    await runServeForPolls(1, new Date("2026-01-01T00:00:10.000Z"))

    expect(state.sendMailCalls).toHaveLength(0)

    const inbound = state.loggerEvents.find((e) => e.type === "imessage_inbound")
    expect(inbound?.data.allowlisted).toBe(true)
    expect(inbound?.data.authenticated).toBe(true)
  })

  it("caps auth attempts at 10 (AC-FR-005)", async () => {
    const db = openDbAndMigrate()
    db.prepare(
      "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, 0, 0)"
    ).run("+14155551212", "a@example.com", "Alice")
    db.close()

    state.authCodeQueue.push("ABC123")

    const msgs: ChatDbMsg[] = [{ rowid: 1, guid: "g1", text: "hello", is_from_me: 0, handle: "+14155551212", unix_ms: 1 }]
    for (let i = 0; i < 11; i++) {
      msgs.push({
        rowid: 2 + i,
        guid: `g${2 + i}`,
        text: "ZZZZZZ",
        is_from_me: 0,
        handle: "+14155551212",
        unix_ms: 2 + i
      })
    }

    state.chatDbFactory = () => {
      return {
        close: () => {},
        getMaxRowId: () => 0,
        readSinceRowId: (lastRowId: number, limit: number) => msgs.filter((m) => m.rowid > lastRowId).slice(0, limit)
      }
    }

    await runServeForPolls(1, new Date("2026-01-01T00:00:00.000Z"))

    const db2 = openDbAndMigrate()
    const row = db2.prepare("select attempt_count from auth_codes where phone_e164 = ?").get("+14155551212") as any
    expect(row.attempt_count).toBe(10)
    db2.close()
  })
})
