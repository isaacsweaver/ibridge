import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

import {
  IMessageBridgeConfigError,
  IMessageBridgeStartError,
  IMessageBridgeUsersError,
  createIMessageBridge
} from "../src/library-api/imessageBridge"

function once<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolveFn: ((v: T) => void) | null = null
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve
  })
  return {
    promise,
    resolve: (v: T) => {
      const fn = resolveFn
      if (fn === null) return
      resolveFn = null
      fn(v)
    }
  }
}

describe("library-api/imessageBridge (LA-010)", () => {
  it("requires stateDir (STATE_DIR_REQUIRED)", () => {
    try {
      createIMessageBridge({} as any)
      throw new Error("expected createIMessageBridge() to throw")
    } catch (err) {
      expect(err).toBeInstanceOf(IMessageBridgeConfigError)
      expect(err).toMatchObject({ code: "STATE_DIR_REQUIRED" })
    }

    try {
      createIMessageBridge({ stateDir: "" } as any)
      throw new Error("expected createIMessageBridge() to throw")
    } catch (err) {
      expect(err).toBeInstanceOf(IMessageBridgeConfigError)
      expect(err).toMatchObject({ code: "STATE_DIR_REQUIRED" })
    }
  })

  it("fans out events to configured transports", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const t1: any[] = []
    const t2: any[] = []

    const t1First = once<any>()
    const t2First = once<any>()

    const bridge = createIMessageBridge({
      stateDir,
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      transports: [
        {
          logEvent: (evt) => {
            t1.push(evt)
            t1First.resolve(evt)
          }
        },
        {
          logEvent: (evt) => {
            t2.push(evt)
            t2First.resolve(evt)
          }
        }
      ]
    })

    const iter = bridge.events()[Symbol.asyncIterator]()

    await bridge.start()
    const first = await iter.next()
    expect(first.done).toBe(false)
    expect(first.value.type).toBe("service_started")

    // Transport dispatch is best-effort and async; make deterministic.
    await Promise.all([t1First.promise, t2First.promise])

    expect(t1).toHaveLength(1)
    expect(t2).toHaveLength(1)
    expect(t1[0]).toMatchObject({ type: "service_started", at: "2026-01-01T00:00:00.000Z" })
    expect(t2[0]).toMatchObject({ type: "service_started", at: "2026-01-01T00:00:00.000Z" })

    await bridge.stop()
    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("contains transport failures and emits receive_error (action=transport_logEvent)", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    let throwOnce = true
    const tOk: any[] = []

    const okSawTwo = once<number>()

    const bridge = createIMessageBridge({
      stateDir,
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      transports: [
        {
          logEvent: () => {
            if (!throwOnce) return
            throwOnce = false
            throw new Error("transport boom")
          }
        },
        {
          logEvent: (evt) => {
            tOk.push(evt)
            if (tOk.length >= 2) okSawTwo.resolve(tOk.length)
          }
        }
      ]
    })

    const iter = bridge.events()[Symbol.asyncIterator]()
    await bridge.start()

    const started = await iter.next()
    expect(started.done).toBe(false)
    expect(started.value.type).toBe("service_started")

    const errEvt = await iter.next()
    expect(errEvt.done).toBe(false)
    expect(errEvt.value.type).toBe("receive_error")
    expect(errEvt.value.data).toMatchObject({
      action: "transport_logEvent",
      transport_index: 0,
      event_type: "service_started",
      error: "Error (redacted)"
    })

    await okSawTwo.promise

    expect(tOk).toHaveLength(2)
    expect(tOk[0]).toMatchObject({ type: "service_started" })
    expect(tOk[1]).toMatchObject({ type: "receive_error" })

    await bridge.stop()
    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("requires absolute stateDir (STATE_DIR_INVALID)", () => {
    try {
      createIMessageBridge({ stateDir: "./var" } as any)
      throw new Error("expected createIMessageBridge() to throw")
    } catch (err) {
      expect(err).toBeInstanceOf(IMessageBridgeConfigError)
      expect(err).toMatchObject({ code: "STATE_DIR_INVALID" })
    }
  })

  it("stop() does not close transports if start() was never called", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    let closed = 0
    const bridge = createIMessageBridge({
      stateDir,
      transports: [
        {
          logEvent: () => {},
          close: () => {
            closed++
          }
        }
      ]
    })

    await bridge.stop()
    expect(closed).toBe(0)
  })

  it("stop() closes transports after a start() attempt (even if start fails)", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    let closed = 0
    const bridge = createIMessageBridge({
      stateDir,
      scheduler: {
        setInterval: () => {
          throw new Error("setInterval failed")
        }
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      transports: [
        {
          logEvent: () => {},
          close: () => {
            closed++
          }
        }
      ]
    })

    await expect(bridge.start()).rejects.toMatchObject({ code: "ENGINE_START_FAILED" })
    await bridge.stop()
    expect(closed).toBe(1)
  })

  it("performs no filesystem writes before start()", () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    expect(fs.existsSync(stateDir)).toBe(false)
    createIMessageBridge({
      stateDir,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      }
    })
    expect(fs.existsSync(stateDir)).toBe(false)
  })

  it("start/stop are idempotent; events() completes on stop", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const bridge = createIMessageBridge({
      stateDir,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      }
    })

    await bridge.start()
    await bridge.start()

    const iter = bridge.events()[Symbol.asyncIterator]()
    const first = await iter.next()
    expect(first.done).toBe(false)
    expect(first.value.type).toBe("service_started")

    await bridge.stop()
    await bridge.stop()

    const done = await iter.next()
    expect(done.done).toBe(true)

    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("service_started.chat_db_path is configurable (omit by default)", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const bridge = createIMessageBridge({
      stateDir,
      chatDbPath: "~/Library/Messages/chat.db",
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      }
    })

    const iter = bridge.events()[Symbol.asyncIterator]()
    await bridge.start()
    const first = await iter.next()
    expect(first.done).toBe(false)
    expect(first.value.type).toBe("service_started")
    expect(first.value.data.chat_db_path).toBe("~/Library/Messages/chat.db")

    await bridge.stop()
    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("stop() synchronizes with an in-flight start() (no started-after-stop race)", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    let scheduledFn: null | (() => void) = null
    const bridge = createIMessageBridge({
      stateDir,
      scheduler: {
        setInterval: (fn) => {
          scheduledFn = fn
          return { clear: () => {} }
        }
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      }
    })

    const startP = bridge.start()
    const stopP = bridge.stop()

    await stopP
    await expect(startP).rejects.toMatchObject({ code: "BRIDGE_STOPPED" })
    await expect(bridge.start()).rejects.toBeInstanceOf(IMessageBridgeStartError)
    await expect(bridge.start()).rejects.toMatchObject({ code: "BRIDGE_STOPPED" })

    // Avoid unused variable lint in case scheduler behavior changes.
    void scheduledFn

    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("polling emits observed imessage_inbound/imessage_outbound and runs auth email flow", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    let scheduledFn: null | (() => void) = null

    type ChatDbMsg = {
      rowid: number
      guid: string | null
      text: string | null
      is_from_me: number
      handle: string | null
      unix_ms: number
    }

    let chatRows: ChatDbMsg[] = []

    const sends: Array<{ to: string; text: string }> = []
    const mails: Array<{ to: string; subject: string; body: string }> = []
    let lastCode: string | null = null

    const bridge = createIMessageBridge({
      stateDir,
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: (fn) => {
          scheduledFn = fn
          return { clear: () => {} }
        }
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: (lastRowId) => chatRows.filter((r) => r.rowid > lastRowId),
        close: () => {}
      },
      messagesSender: async (to, text) => {
        sends.push({ to, text })
      },
      mailSender: async (to, subject, body) => {
        mails.push({ to, subject, body })
        const m = body.match(/Your code is: ([A-Z0-9]{6})/)
        if (m) lastCode = m[1]
      }
    })

    const iter = bridge.events()[Symbol.asyncIterator]()
    await bridge.start()

    const started = await iter.next()
    expect(started.done).toBe(false)
    expect(started.value.type).toBe("service_started")
    expect("chat_db_path" in started.value.data).toBe(false)

    bridge.users.add({ phoneE164: "+14155551212", email: "a@example.com", displayName: "A" })

    const inboundAt1 = "2026-01-01T00:00:00.111Z"
    const inboundAt2 = "2026-01-01T00:00:00.222Z"
    const outboundAt3 = "2026-01-01T00:00:00.333Z"

    chatRows = [
      {
        rowid: 1,
        guid: "g1",
        text: "hello",
        is_from_me: 0,
        handle: "+14155551212",
        unix_ms: Date.parse(inboundAt1)
      }
    ]
    if (scheduledFn === null) throw new Error("test misconfigured: expected scheduler wiring")
    ;(scheduledFn as unknown as () => void)()
    await Promise.resolve()
    await Promise.resolve()

    const inbound1 = await iter.next()
    expect(inbound1.done).toBe(false)
    expect(inbound1.value.type).toBe("imessage_inbound")
    expect(inbound1.value.at).toBe(inboundAt1)
    expect(inbound1.value.data.phase).toBe("observed")
    expect(inbound1.value.data.from_phone_e164).toBe("+14155551212")
    expect(inbound1.value.data.allowlisted).toBe(true)
    expect(inbound1.value.data.authenticated).toBe(false)

    const codeSent = await iter.next()
    expect(codeSent.done).toBe(false)
    expect(codeSent.value.type).toBe("auth_code_sent")

    // Auto-reply send occurs after auth_code_sent emission.
    for (let i = 0; i < 10 && sends.length === 0; i++) {
      await Promise.resolve()
    }

    expect(sends).toEqual([
      {
        to: "+14155551212",
        text: "You need to authenticate. Check your email for a code and reply here with it."
      }
    ])
    expect(mails).toHaveLength(1)
    expect(mails[0].to).toBe("a@example.com")
    expect(mails[0].subject).toBe("iMessage authentication code")
    expect(lastCode).toMatch(/^[A-Z0-9]{6}$/)

    chatRows = [
      {
        rowid: 2,
        guid: "g2",
        text: String(lastCode),
        is_from_me: 0,
        handle: "+14155551212",
        unix_ms: Date.parse(inboundAt2)
      },
      {
        rowid: 3,
        guid: "g3",
        text: "outbound",
        is_from_me: 1,
        handle: "+14155551212",
        unix_ms: Date.parse(outboundAt3)
      }
    ]

    ;(scheduledFn as unknown as () => void)()
    await Promise.resolve()
    await Promise.resolve()

    const inbound2 = await iter.next()
    expect(inbound2.done).toBe(false)
    expect(inbound2.value.type).toBe("imessage_inbound")
    expect(inbound2.value.at).toBe(inboundAt2)
    expect(inbound2.value.data.body_is_auth_code).toBe(true)

    const authSuccess = await iter.next()
    expect(authSuccess.done).toBe(false)
    expect(authSuccess.value.type).toBe("auth_success")

    const outboundObserved = await iter.next()
    expect(outboundObserved.done).toBe(false)
    expect(outboundObserved.value.type).toBe("imessage_outbound")
    expect(outboundObserved.value.at).toBe(outboundAt3)
    expect(outboundObserved.value.data.phase).toBe("observed")
    expect(outboundObserved.value.data.from_phone_e164).toBe(null)
    expect(outboundObserved.value.data.to_phone_e164).toBe("+14155551212")
    expect(outboundObserved.value.data.allowlisted).toBe(null)
    expect(outboundObserved.value.data.authenticated).toBe(null)

    expect(sends).toEqual([
      {
        to: "+14155551212",
        text: "You need to authenticate. Check your email for a code and reply here with it."
      },
      {
        to: "+14155551212",
        text: "Authenticated. Session active for 24h."
      }
    ])

    await bridge.stop()
    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("polling does not trigger auth workflow for non-text rows (message.text=null)", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    let scheduledFn: null | (() => void) = null

    type ChatDbMsg = {
      rowid: number
      guid: string | null
      text: string | null
      is_from_me: number
      handle: string | null
      unix_ms: number
    }

    let chatRows: ChatDbMsg[] = []

    const sends: Array<{ to: string; text: string }> = []
    const mails: Array<{ to: string; subject: string; body: string }> = []

    const bridge = createIMessageBridge({
      stateDir,
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: (fn) => {
          scheduledFn = fn
          return { clear: () => {} }
        }
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: (lastRowId) => chatRows.filter((r) => r.rowid > lastRowId),
        close: () => {}
      },
      messagesSender: async (to, text) => {
        sends.push({ to, text })
      },
      mailSender: async (to, subject, body) => {
        mails.push({ to, subject, body })
      }
    })

    const iter = bridge.events()[Symbol.asyncIterator]()
    await bridge.start()
    await iter.next() // service_started

    bridge.users.add({ phoneE164: "+14155551212", email: "a@example.com", displayName: "A" })

    const inboundAt = "2026-01-01T00:00:00.111Z"
    chatRows = [
      {
        rowid: 1,
        guid: "g1",
        text: null,
        is_from_me: 0,
        handle: "+14155551212",
        unix_ms: Date.parse(inboundAt)
      }
    ]

    if (scheduledFn === null) throw new Error("test misconfigured: expected scheduler wiring")
    ;(scheduledFn as unknown as () => void)()
    await Promise.resolve()
    await Promise.resolve()

    const inbound = await iter.next()
    expect(inbound.done).toBe(false)
    expect(inbound.value.type).toBe("imessage_inbound")
    expect(inbound.value.at).toBe(inboundAt)
    expect(inbound.value.data.phase).toBe("observed")
    expect(inbound.value.data.from_phone_e164).toBe("+14155551212")
    expect(inbound.value.data.allowlisted).toBe(true)
    expect(inbound.value.data.authenticated).toBe(false)

    // No auth_required auto-reply and no auth code email for non-text rows.
    expect(sends).toEqual([])
    expect(mails).toEqual([])

    await bridge.stop()
    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("users.add validates email/displayName (INVALID_EMAIL/INVALID_DISPLAY_NAME)", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const bridge = createIMessageBridge({
      stateDir,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      }
    })

    await bridge.start()

    try {
      bridge.users.add({ phoneE164: "+14155551212", email: "", displayName: "A" })
      throw new Error("expected users.add to throw")
    } catch (err) {
      expect(err).toBeInstanceOf(IMessageBridgeUsersError)
      expect(err).toMatchObject({ code: "INVALID_EMAIL" })
    }

    try {
      bridge.users.add({ phoneE164: "+14155551212", email: "a@example.com", displayName: "" })
      throw new Error("expected users.add to throw")
    } catch (err) {
      expect(err).toBeInstanceOf(IMessageBridgeUsersError)
      expect(err).toMatchObject({ code: "INVALID_DISPLAY_NAME" })
    }

    await bridge.stop()
    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("send() delegates to messagesSender and emits requested outbound event", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const sends: Array<{ to: string; text: string }> = []
    const bridge = createIMessageBridge({
      stateDir,
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      messagesSender: async (to, text) => {
        sends.push({ to, text })
      }
    })

    const iter = bridge.events()[Symbol.asyncIterator]()

    await bridge.start()
    const started = await iter.next()
    expect(started.done).toBe(false)
    expect(started.value.type).toBe("service_started")

    await bridge.send({ to: "+14155551212", text: "hello", requestId: "r1" })

    expect(sends).toEqual([{ to: "+14155551212", text: "hello" }])

    const evt = await iter.next()
    expect(evt.done).toBe(false)
    expect(evt.value.type).toBe("imessage_outbound")
    expect(evt.value.at).toBe("2026-01-01T00:00:00.000Z")
    expect(evt.value.data.phase).toBe("requested")
    expect(evt.value.data.request_id).toBe("r1")
    expect(evt.value.data.to_phone_e164).toBe("+14155551212")
    expect(evt.value.data.body).toBe("hello")

    await bridge.stop()
    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("send() requires start() (NOT_STARTED)", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const bridge = createIMessageBridge({
      stateDir,
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      messagesSender: async () => {}
    })

    await expect(bridge.send({ to: "+14155551212", text: "hi" })).rejects.toMatchObject({ code: "NOT_STARTED" })
  })

  it("send() rejects invalid recipient with INVALID_RECIPIENT", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const bridge = createIMessageBridge({
      stateDir,
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      messagesSender: async () => {}
    })
    await bridge.start()
    await expect(bridge.send({ to: "not-a-phone", text: "hi" })).rejects.toMatchObject({ code: "INVALID_RECIPIENT" })
    await bridge.stop()
    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("send() emits send_error on sender failure and rejects with SEND_FAILED", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const bridge = createIMessageBridge({
      stateDir,
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      messagesSender: async () => {
        throw new Error("send boom")
      }
    })

    const iter = bridge.events()[Symbol.asyncIterator]()

    await bridge.start()
    const started = await iter.next()
    expect(started.done).toBe(false)
    expect(started.value.type).toBe("service_started")

    try {
      await bridge.send({ to: "+14155551212", text: "hello", requestId: "r1" })
      throw new Error("expected send() to reject")
    } catch (err) {
      expect(err).toMatchObject({ code: "SEND_FAILED" })
      expect((err as any).cause).toBeUndefined()
    }

    const first = await iter.next()
    expect(first.done).toBe(false)
    expect(first.value.type).toBe("imessage_outbound")

    const second = await iter.next()
    expect(second.done).toBe(false)
    expect(second.value.type).toBe("send_error")
    expect(second.value.data.request_id).toBe("r1")
    expect(second.value.data.to_phone_e164).toBe("+14155551212")
    expect(String(second.value.data.error)).toBe("Error (redacted)")
    expect(String(second.value.data.error)).not.toContain("send boom")

    await bridge.stop()
    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("send() validates request shape at runtime (INVALID_MESSAGE_BODY)", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const bridge = createIMessageBridge({
      stateDir,
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      messagesSender: async () => {}
    })

    await bridge.start()

    await expect((bridge.send as any)(null)).rejects.toMatchObject({ code: "INVALID_MESSAGE_BODY" })
    await expect((bridge.send as any)({ to: "+14155551212", text: 123 })).rejects.toMatchObject({
      code: "INVALID_MESSAGE_BODY"
    })
    await expect((bridge.send as any)({ to: "+14155551212", text: "" })).rejects.toMatchObject({
      code: "INVALID_MESSAGE_BODY"
    })
    await expect((bridge.send as any)({ to: "+14155551212", text: "   " })).rejects.toMatchObject({
      code: "INVALID_MESSAGE_BODY"
    })
    await expect((bridge.send as any)({ to: "+14155551212", text: "hi", requestId: 7 })).rejects.toMatchObject({
      code: "INVALID_MESSAGE_BODY"
    })

    await bridge.stop()
    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("send_error includes raw error strings only when debugErrors=true", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const raw = "send boom: body=hello phone=+15551234567 email=test@example.com"

    const bridge = createIMessageBridge({
      stateDir,
      debugErrors: true,
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: () => ({ clear: () => {} })
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      messagesSender: async () => {
        throw new Error(raw)
      }
    })

    const iter = bridge.events()[Symbol.asyncIterator]()
    await bridge.start()
    await iter.next() // service_started

    await expect(bridge.send({ to: "+14155551212", text: "hello", requestId: "r1" })).rejects.toMatchObject({
      code: "SEND_FAILED"
    })

    await iter.next() // outbound
    const errEvt = await iter.next()
    expect(errEvt.done).toBe(false)
    expect(errEvt.value.type).toBe("send_error")
    expect(String(errEvt.value.data.error)).toContain(raw)

    await bridge.stop()
    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("users.* delegates to StateStore-backed DB deterministically", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const bridge = createIMessageBridge({
      stateDir,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      clock: {
        nowMs: () => 123,
        nowIso: () => "2026-01-01T00:00:00.123Z"
      }
    })

    await bridge.start()

    bridge.users.add({ phoneE164: "+14155551212", email: "a@example.com", displayName: "A" })
    expect(bridge.users.list()).toMatchObject([
      {
        phoneE164: "+14155551212",
        email: "a@example.com",
        displayName: "A",
        enabled: true,
        createdAtMs: 123,
        updatedAtMs: 123
      }
    ])

    bridge.users.disable("+14155551212")
    expect(bridge.users.list()).toMatchObject([
      {
        phoneE164: "+14155551212",
        enabled: false,
        updatedAtMs: 123
      }
    ])

    bridge.users.enable("+14155551212")
    expect(bridge.users.list()).toMatchObject([
      {
        phoneE164: "+14155551212",
        enabled: true,
        updatedAtMs: 123
      }
    ])

    bridge.users.remove("+14155551212")
    expect(bridge.users.list()).toEqual([])

    await bridge.stop()

    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("users.* requires start() (NOT_STARTED) and throws IMessageBridgeUsersError", () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const bridge = createIMessageBridge({ stateDir })
    try {
      bridge.users.list()
      throw new Error("expected users.list() to throw")
    } catch (err) {
      expect(err).toBeInstanceOf(IMessageBridgeUsersError)
      expect(err).toMatchObject({ code: "NOT_STARTED" })
    }
  })

  it("start() maps engine start failures to ENGINE_START_FAILED (not CHAT_DB_OPEN_FAILED)", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const bridge = createIMessageBridge({
      stateDir,
      scheduler: {
        setInterval: () => {
          throw new Error("setInterval failed")
        }
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      }
    })

    try {
      await bridge.start()
      throw new Error("expected start() to reject")
    } catch (err) {
      expect(err).toBeInstanceOf(IMessageBridgeStartError)
      expect(err).toMatchObject({ code: "ENGINE_START_FAILED" })
      expect((err as any).cause).toBeUndefined()
    }

    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("does not attach raw cause to public errors when debugErrors=false", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const bridge = createIMessageBridge({
      stateDir,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      clock: {
        nowMs: () => {
          throw new Error("clock boom: email=test@example.com")
        },
        nowIso: () => "2026-01-01T00:00:00.000Z"
      }
    })

    await bridge.start()

    try {
      bridge.users.add({ phoneE164: "+14155551212", email: "a@example.com", displayName: "A" })
      throw new Error("expected users.add() to throw")
    } catch (err) {
      expect(err).toMatchObject({ code: "USERS_DB_FAILED" })
      expect((err as any).cause).toBeUndefined()
    }

    await bridge.stop()
    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("attaches raw cause to public errors when debugErrors=true", async () => {
    const stateDir = path.resolve(
      `${process.cwd()}/tmp/vitest-library-api-bridge-${Math.random().toString(16).slice(2)}`
    )

    const raw = new Error("clock boom: email=test@example.com")
    const bridge = createIMessageBridge({
      stateDir,
      debugErrors: true,
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      clock: {
        nowMs: () => {
          throw raw
        },
        nowIso: () => "2026-01-01T00:00:00.000Z"
      }
    })

    await bridge.start()

    try {
      bridge.users.add({ phoneE164: "+14155551212", email: "a@example.com", displayName: "A" })
      throw new Error("expected users.add() to throw")
    } catch (err) {
      expect(err).toMatchObject({ code: "USERS_DB_FAILED" })
      expect((err as any).cause).toBe(raw)
    }

    await bridge.stop()
    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("config errors do not expose raw messages by default (STATE_DIR_UNSAFE)", () => {
    try {
      createIMessageBridge({ stateDir: path.resolve("/") } as any)
      throw new Error("expected createIMessageBridge() to throw")
    } catch (err) {
      expect(err).toBeInstanceOf(IMessageBridgeConfigError)
      expect(err).toMatchObject({ code: "STATE_DIR_UNSAFE" })
      expect(String((err as any).message)).toBe("stateDir is unsafe")
      expect(String((err as any).message)).not.toContain("Refusing to use system directory")
      expect((err as any).cause).toBeUndefined()
    }
  })

  it("config errors are STATE_DIR_UNSAFE for /private/var", () => {
    try {
      createIMessageBridge({ stateDir: path.resolve("/private/var") } as any)
      throw new Error("expected createIMessageBridge() to throw")
    } catch (err) {
      expect(err).toBeInstanceOf(IMessageBridgeConfigError)
      expect(err).toMatchObject({ code: "STATE_DIR_UNSAFE" })
      expect(String((err as any).message)).toBe("stateDir is unsafe")
    }
  })

  it("config errors attach raw cause when debugErrors=true (STATE_DIR_UNSAFE)", () => {
    try {
      createIMessageBridge({ stateDir: path.resolve("/"), debugErrors: true } as any)
      throw new Error("expected createIMessageBridge() to throw")
    } catch (err) {
      expect(err).toBeInstanceOf(IMessageBridgeConfigError)
      expect(err).toMatchObject({ code: "STATE_DIR_UNSAFE" })
      expect(String((err as any).message)).toContain("Refusing to use system directory")
      expect((err as any).cause).toBeInstanceOf(Error)
    }
  })
})
