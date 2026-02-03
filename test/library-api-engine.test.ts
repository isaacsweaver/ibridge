import { describe, expect, it } from "vitest"

import { EventBus } from "../src/library-api/eventBus"
import type { IMessageEvent } from "../src/imessage/types"
import { IMessageEngineError, createIMessageEngine } from "../src/library-api/imessageEngine"

type ChatDbMsg = {
  rowid: number
  guid: string | null
  text: string | null
  is_from_me: number
  handle: string | null
  unix_ms: number
}

describe("library-api/imessageEngine", () => {
  it("start wires polling and emits service_started; stop clears polling", async () => {
    const bus = new EventBus<IMessageEvent>({ capacity: 10 })

    let scheduledFn: null | (() => void) = null
    let scheduledMs: null | number = null
    let cleared = false

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      cursors: {
        get: () => undefined,
        set: () => {}
      },
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: (fn, ms) => {
          scheduledFn = fn
          scheduledMs = ms
          return { clear: () => (cleared = true) }
        }
      },
      emit: (evt) => bus.emit(evt),
      onInternalError: () => {},
      serviceStartedEventData: { chat_db_path: "~/Library/Messages/chat.db" },
      handleMessage: async () => {}
    })

    await engine.start()

    expect(scheduledMs).toBe(1000)
    expect(typeof scheduledFn).toBe("function")

    const itEvents = bus.events()[Symbol.asyncIterator]()
    const first = await itEvents.next()
    expect(first.done).toBe(false)
    expect(first.value.type).toBe("service_started")
    expect(first.value.at).toBe("2026-01-01T00:00:00.000Z")

    await engine.stop()
    expect(cleared).toBe(true)
  })

  it("contains chatDb runtime errors and emits receive_error (no throw)", async () => {
    const bus = new EventBus<IMessageEvent>({ capacity: 10 })
    let scheduledFn: null | (() => void) = null

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => {
          throw new Error("read failed")
        },
        close: () => {}
      },
      cursors: {
        get: () => "0",
        set: () => {}
      },
      clock: {
        nowMs: () => 123,
        nowIso: () => "2026-01-01T00:00:00.123Z"
      },
      scheduler: {
        setInterval: (fn) => {
          scheduledFn = fn
          return { clear: () => {} }
        }
      },
      emit: (evt) => bus.emit(evt),
      onInternalError: () => {},
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {}
    })

    await engine.start()
    if (!scheduledFn) throw new Error("test misconfigured: expected scheduler wiring")

    scheduledFn()
    await Promise.resolve()
    await Promise.resolve()

    const got: IMessageEvent[] = []
    const iter = bus.events()[Symbol.asyncIterator]()
    for (let i = 0; i < 2; i++) {
      const n = await iter.next()
      if (!n.done) got.push(n.value)
    }

    expect(got.map((e) => e.type)).toEqual(["service_started", "receive_error"])
    const errEvt = got.find((e) => e.type === "receive_error")
    expect(errEvt?.data.error).toBe("Error (redacted)")
    expect(errEvt?.data.error).not.toContain("read failed")
    expect(errEvt?.data.action).toBe("chatdb_read")
  })

  it("emits receive_error action=handle_message when handler throws", async () => {
    const bus = new EventBus<IMessageEvent>({ capacity: 10 })
    const msg: ChatDbMsg = { rowid: 7, guid: "g7", text: "hi", is_from_me: 0, handle: "+1", unix_ms: 1 }

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [msg],
        close: () => {}
      },
      cursors: {
        get: () => "0",
        set: () => {}
      },
      clock: {
        nowMs: () => 123,
        nowIso: () => "2026-01-01T00:00:00.123Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      emit: (evt) => bus.emit(evt),
      onInternalError: () => {},
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {
        throw new Error("boom")
      }
    })

    await engine.start()
    await engine.tick()

    const got: IMessageEvent[] = []
    const iter = bus.events()[Symbol.asyncIterator]()
    for (let i = 0; i < 2; i++) {
      const n = await iter.next()
      if (!n.done) got.push(n.value)
    }

    expect(got.map((e) => e.type)).toEqual(["service_started", "receive_error"])
    const errEvt = got.find((e) => e.type === "receive_error")
    expect(errEvt?.data.action).toBe("handle_message")
    expect(errEvt?.data.attempt_count).toBe(1)
    expect(errEvt?.data.message_rowid).toBe(7)
  })

  it("sanitizes receive_error error strings by default (no message/body/phone/email)", async () => {
    const bus = new EventBus<IMessageEvent>({ capacity: 10 })
    const msg: ChatDbMsg = { rowid: 7, guid: "g7", text: "hello secret body", is_from_me: 0, handle: "+15551234567", unix_ms: 1 }

    const piiEmail = "test@example.com"
    const piiPhone = "+15551234567"
    const piiBody = msg.text ?? ""

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [msg],
        close: () => {}
      },
      cursors: {
        get: () => "0",
        set: () => {}
      },
      clock: {
        nowMs: () => 123,
        nowIso: () => "2026-01-01T00:00:00.123Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      emit: (evt) => bus.emit(evt),
      onInternalError: () => {},
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {
        throw new Error(`handler failed: body=${piiBody} phone=${piiPhone} email=${piiEmail}`)
      }
    })

    await engine.start()
    await engine.tick()

    const got: IMessageEvent[] = []
    const iter = bus.events()[Symbol.asyncIterator]()
    for (let i = 0; i < 2; i++) {
      const n = await iter.next()
      if (!n.done) got.push(n.value)
    }

    const errEvt = got.find((e) => e.type === "receive_error")
    expect(errEvt?.data.error).toBe("Error (redacted)")
    expect(errEvt?.data.error).not.toContain(piiBody)
    expect(errEvt?.data.error).not.toContain(piiPhone)
    expect(errEvt?.data.error).not.toContain(piiEmail)
  })

  it("allows opt-in raw error messages via debugErrors", async () => {
    const bus = new EventBus<IMessageEvent>({ capacity: 10 })
    const msg: ChatDbMsg = { rowid: 7, guid: "g7", text: "hello secret body", is_from_me: 0, handle: "+15551234567", unix_ms: 1 }

    const raw = "read failed: body=hello secret body phone=+15551234567 email=test@example.com"

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      debugErrors: true,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [msg],
        close: () => {}
      },
      cursors: {
        get: () => "0",
        set: () => {}
      },
      clock: {
        nowMs: () => 123,
        nowIso: () => "2026-01-01T00:00:00.123Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      emit: (evt) => bus.emit(evt),
      onInternalError: () => {},
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {
        throw new Error(raw)
      }
    })

    await engine.start()
    await engine.tick()

    const got: IMessageEvent[] = []
    const iter = bus.events()[Symbol.asyncIterator]()
    for (let i = 0; i < 2; i++) {
      const n = await iter.next()
      if (!n.done) got.push(n.value)
    }

    const errEvt = got.find((e) => e.type === "receive_error")
    expect(errEvt?.data.error).toContain(raw)
  })

  it("sanitizes internal engine error messages routed to onInternalError by default", async () => {
    const internalErrors: unknown[] = []

    const piiBody = "hello secret body"
    const piiPhone = "+15551234567"
    const piiEmail = "test@example.com"
    const emitFailMsg = `emit failed: body=${piiBody} phone=${piiPhone} email=${piiEmail}`

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => {
          throw new Error("chatdb read boom")
        },
        close: () => {}
      },
      cursors: {
        get: () => "0",
        set: () => {}
      },
      clock: {
        nowMs: () => 123,
        nowIso: () => "2026-01-01T00:00:00.123Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      emit: async (evt) => {
        if (evt.type === "service_started") return
        throw new Error(emitFailMsg)
      },
      onInternalError: (err) => internalErrors.push(err),
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {}
    })

    await engine.start()
    await engine.tick()

    expect(internalErrors.length).toBe(1)
    const err = internalErrors[0] as { message?: unknown; action?: unknown; code?: unknown }

    expect(String(err.action)).toBe("emit")
    expect(String(err.code)).toBe("IMESSAGE_ENGINE_INTERNAL_ERROR")

    const msg = String(err.message)
    expect(msg).toBe("Error (redacted)")
    expect(msg).not.toContain(piiBody)
    expect(msg).not.toContain(piiPhone)
    expect(msg).not.toContain(piiEmail)
    expect(msg).not.toContain(emitFailMsg)
  })

  it("requires poisonMaxAttempts >= 2", () => {
    expect(() => {
      createIMessageEngine({
        cursorName: "chatdb_last_rowid",
        pollIntervalMs: 1000,
        pollLimit: 100,
        poisonMaxAttempts: 1,
        chatDb: {
          getMaxRowId: () => 0,
          readSinceRowId: () => [],
          close: () => {}
        },
        cursors: {
          get: () => "0",
          set: () => {}
        },
        clock: {
          nowMs: () => 0,
          nowIso: () => "2026-01-01T00:00:00.000Z"
        },
        scheduler: {
          setInterval: () => ({ clear: () => {} })
        },
        emit: async () => {},
        onInternalError: () => {},
        serviceStartedEventData: { chat_db_path: "x" },
        handleMessage: async () => {}
      })
    }).toThrow(/poisonMaxAttempts must be an integer >= 2/)
  })

  it("stop() is terminal and start() rejects with ENGINE_STOPPED", async () => {
    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      cursors: {
        get: () => undefined,
        set: () => {}
      },
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      emit: async () => {},
      onInternalError: () => {},
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {}
    })

    await engine.start()
    await engine.stop()

    await expect(engine.start()).rejects.toBeInstanceOf(IMessageEngineError)
    await expect(engine.start()).rejects.toMatchObject({ code: "ENGINE_STOPPED" })
  })

  it("stop() awaits an in-flight start() and leaves no interval running", async () => {
    let setIntervalCount = 0
    let clearedCount = 0
    let closeCount = 0

    let releaseEmit: (() => void) | null = null
    const emitGate = new Promise<void>((resolve) => {
      releaseEmit = resolve
    })

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {
          closeCount++
        }
      },
      cursors: {
        get: () => undefined,
        set: () => {}
      },
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => {
          setIntervalCount++
          return { clear: () => clearedCount++ }
        }
      },
      emit: async () => {
        await emitGate
      },
      onInternalError: () => {},
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {}
    })

    const startP = engine.start()
    await Promise.resolve()
    await Promise.resolve()
    expect(setIntervalCount).toBe(1)

    let stopSettled = false
    const stopP = engine.stop().finally(() => {
      stopSettled = true
    })

    await Promise.resolve()
    await Promise.resolve()
    expect(stopSettled).toBe(false)

    if (!releaseEmit) throw new Error("test misconfigured: expected emit resolver")
    releaseEmit()

    await expect(startP).rejects.toMatchObject({ code: "ENGINE_STOPPED" })
    await stopP

    expect(clearedCount).toBe(1)
    expect(closeCount).toBe(1)
  })

  it("start() is idempotent with concurrent calls (single interval + single service_started)", async () => {
    const bus = new EventBus<IMessageEvent>({ capacity: 10 })
    let setIntervalCount = 0
    let emitCount = 0

    let releaseEmit: (() => void) | null = null
    const emitGate = new Promise<void>((resolve) => {
      releaseEmit = resolve
    })

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      cursors: {
        get: () => undefined,
        set: () => {}
      },
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => {
          setIntervalCount++
          return { clear: () => {} }
        }
      },
      emit: async (evt) => {
        emitCount++
        await emitGate
        await bus.emit(evt)
      },
      onInternalError: () => {},
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {}
    })

    const p1 = engine.start()
    const p2 = engine.start()
    const p3 = engine.start()

    await Promise.resolve()
    await Promise.resolve()

    expect(setIntervalCount).toBe(1)
    expect(emitCount).toBe(1)

    if (!releaseEmit) throw new Error("test misconfigured: expected emit resolver")
    releaseEmit()

    await Promise.all([p1, p2, p3])

    const iter = bus.events()[Symbol.asyncIterator]()
    const first = await iter.next()
    expect(first.done).toBe(false)
    expect(first.value.type).toBe("service_started")

    bus.stop()
    const second = await iter.next()
    expect(second.done).toBe(true)
  })


  it("start is atomic if scheduler.setInterval throws (no cursor persisted)", async () => {
    const internalErrors: unknown[] = []
    const cursorWrites: string[] = []

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 123,
        readSinceRowId: () => [],
        close: () => {}
      },
      cursors: {
        get: () => undefined,
        set: (_name, value) => cursorWrites.push(value)
      },
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => {
          throw new Error("setInterval failed")
        }
      },
      emit: async () => {},
      onInternalError: (err) => internalErrors.push(err),
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {}
    })

    await expect(engine.start()).rejects.toBeInstanceOf(Error)
    expect(cursorWrites).toEqual([])
    expect(internalErrors.length).toBe(1)
  })

  it("start is atomic if cursor persistence throws (interval cleared)", async () => {
    let cleared = false
    const internalErrors: unknown[] = []

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 123,
        readSinceRowId: () => [],
        close: () => {}
      },
      cursors: {
        get: () => undefined,
        set: () => {
          throw new Error("cursor write failed")
        }
      },
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => (cleared = true) })
      },
      emit: async () => {},
      onInternalError: (err) => internalErrors.push(err),
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {}
    })

    await expect(engine.start()).rejects.toBeInstanceOf(Error)
    expect(cleared).toBe(true)
    expect(internalErrors.length).toBe(1)
  })

  it("service_started emit failure leaves engine not-started + restartable and does not persist cursor", async () => {
    const cursorWrites: string[] = []
    let clearedCount = 0
    let emitAttempts = 0

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 123,
        readSinceRowId: () => [],
        close: () => {}
      },
      cursors: {
        get: () => undefined,
        set: (_name, value) => cursorWrites.push(value)
      },
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => clearedCount++ })
      },
      emit: async () => {
        emitAttempts++
        if (emitAttempts === 1) throw new Error("emit failed")
      },
      onInternalError: () => {},
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {}
    })

    await expect(engine.start()).rejects.toBeInstanceOf(Error)
    expect(cursorWrites).toEqual([])
    expect(clearedCount).toBe(1)

    await expect(engine.start()).resolves.toBeUndefined()
    expect(cursorWrites).toEqual(["123"])
  })

  it("tick() invoked during start does not process until start completes", async () => {
    const msg: ChatDbMsg = { rowid: 1, guid: "g", text: "hi", is_from_me: 0, handle: "+1", unix_ms: 1 }

    let resolveEmit: (() => void) | null = null
    const emitGate = new Promise<void>((resolve) => {
      resolveEmit = resolve
    })

    let handled = 0

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [msg],
        close: () => {}
      },
      cursors: {
        get: () => "0",
        set: () => {}
      },
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      emit: async () => {
        await emitGate
      },
      onInternalError: () => {},
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {
        handled++
      }
    })

    const startP = engine.start()
    const tickP = engine.tick()

    await Promise.resolve()
    await Promise.resolve()
    expect(handled).toBe(0)

    if (!resolveEmit) throw new Error("test misconfigured: expected emit resolver")
    resolveEmit()

    await startP
    await tickP
    expect(handled).toBe(1)
  })

  it("start() called after fatal stop rejects with stored fatal error", async () => {
    const internalErrors: unknown[] = []
    const msg: ChatDbMsg = { rowid: 1, guid: "g", text: "hi", is_from_me: 0, handle: "+1", unix_ms: 1 }

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [msg],
        close: () => {}
      },
      cursors: {
        get: () => "0",
        set: () => {
          throw new Error("cursor write failed")
        }
      },
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      emit: async () => {},
      onInternalError: (err) => internalErrors.push(err),
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {}
    })

    await engine.start()
    await engine.tick()

    expect(internalErrors.length).toBe(1)
    await expect(engine.start()).rejects.toBe(internalErrors[0])
  })

  it("skips poison messages after N failures and advances cursor", async () => {
    const bus = new EventBus<IMessageEvent>({ capacity: 100 })

    const msg1: ChatDbMsg = { rowid: 1, guid: "g1", text: "a", is_from_me: 0, handle: "+1", unix_ms: 1 }
    const msg2: ChatDbMsg = { rowid: 2, guid: "g2", text: "b", is_from_me: 0, handle: "+1", unix_ms: 2 }

    let nowMs = 0
    const cursorWrites: string[] = []
    let handled2 = 0

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      poisonMaxAttempts: 3,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: (lastRowId) => {
          if (lastRowId < 1) return [msg1, msg2]
          if (lastRowId < 2) return [msg2]
          return []
        },
        close: () => {}
      },
      cursors: {
        get: () => "0",
        set: (_name, value) => cursorWrites.push(value)
      },
      clock: {
        nowMs: () => nowMs,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      emit: (evt) => bus.emit(evt),
      onInternalError: () => {},
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async (m) => {
        if (m.rowid === 1) throw new Error("boom")
        if (m.rowid === 2) handled2++
      }
    })

    await engine.start()

    for (let i = 0; i < 3; i++) {
      nowMs = 1_000_000_000 + i * 100_000
      await engine.tick()
    }

    expect(handled2).toBe(1)
    expect(cursorWrites).toContain("1")
    expect(cursorWrites).toContain("2")

    const events: IMessageEvent[] = []
    const iter = bus.events()[Symbol.asyncIterator]()
    for (let i = 0; i < 4; i++) {
      const n = await iter.next()
      if (!n.done) events.push(n.value)
    }

    const poison = events.find((e) => e.type === "receive_error" && e.data.action === "poison_skip")
    expect(poison?.data.attempt_count).toBe(3)
    expect(poison?.data.message_rowid).toBe(1)
  })

  it("does not drop first tick when scheduler invokes callback immediately", async () => {
    let handled = 0
    const msg: ChatDbMsg = { rowid: 1, guid: "g", text: "hi", is_from_me: 0, handle: "+1", unix_ms: 1 }

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [msg],
        close: () => {}
      },
      cursors: {
        get: () => "0",
        set: () => {}
      },
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: (fn) => {
          fn()
          return { clear: () => {} }
        }
      },
      emit: async () => {},
      onInternalError: () => {},
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async () => {
        handled++
      }
    })

    await engine.start()
    await Promise.resolve()
    await Promise.resolve()
    expect(handled).toBe(1)
  })

  it("treats cursor persistence failure as fatal and does not advance in-memory cursor", async () => {
    let cleared = false
    const internalErrors: unknown[] = []

    const msg1: ChatDbMsg = { rowid: 1, guid: "g1", text: "a", is_from_me: 0, handle: "+1", unix_ms: 1 }
    const msg2: ChatDbMsg = { rowid: 2, guid: "g2", text: "b", is_from_me: 0, handle: "+1", unix_ms: 2 }

    let handled1 = 0
    let handled2 = 0

    const engine = createIMessageEngine({
      cursorName: "chatdb_last_rowid",
      pollIntervalMs: 1000,
      pollLimit: 100,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [msg1, msg2],
        close: () => {}
      },
      cursors: {
        get: () => "0",
        set: (_name, value) => {
          if (value === "1") throw new Error("cursor write failed")
        }
      },
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => (cleared = true) })
      },
      emit: async () => {},
      onInternalError: (err) => internalErrors.push(err),
      serviceStartedEventData: { chat_db_path: "x" },
      handleMessage: async (m) => {
        if (m.rowid === 1) handled1++
        if (m.rowid === 2) handled2++
      }
    })

    await engine.start()
    await engine.tick()

    expect(handled1).toBe(1)
    expect(handled2).toBe(0)
    expect(cleared).toBe(true)
    expect(internalErrors.length).toBe(1)
  })
})
