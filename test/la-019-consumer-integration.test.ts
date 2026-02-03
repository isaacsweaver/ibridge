import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

import { createIMessageBridge } from "../src/library-api/imessageBridge"
import type { IMessageEvent } from "../src/imessage/types"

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

function tmpStateDir(testName: string): string {
  return path.resolve(`${process.cwd()}/tmp/vitest-${testName}-${Math.random().toString(16).slice(2)}`)
}

function startConsumer(bridge: { events: () => AsyncIterable<IMessageEvent> }, opts: { when: (evt: IMessageEvent) => void }) {
  const events: IMessageEvent[] = []
  const done = once<{ events: IMessageEvent[]; err: unknown }>()

  void (async () => {
    let err: unknown = null
    try {
      for await (const evt of bridge.events()) {
        events.push(evt)
        opts.when(evt)
      }
    } catch (e) {
      err = e
    } finally {
      done.resolve({ events, err })
    }
  })()

  return { events, done: done.promise }
}

type ChatDbMsg = {
  rowid: number
  guid: string | null
  text: string | null
  is_from_me: number
  handle: string | null
  unix_ms: number
}

describe("LA-019 consumer integration", () => {
  it("starts idempotently, observes inbound via for-await, send() emits outbound, and stop ends iteration", async () => {
    const stateDir = tmpStateDir("la-019-consumer")

    let scheduledFn: null | (() => void) = null
    let chatRows: ChatDbMsg[] = []
    const sends: Array<{ to: string; text: string }> = []

    const sawInbound = once<void>()
    const sawOutboundRequested = once<void>()

    const bridge = createIMessageBridge({
      stateDir,
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: (fn, _intervalMs) => {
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
      }
    })

    const consumer = startConsumer(bridge, {
      when: (evt) => {
        if (evt.type === "imessage_inbound") sawInbound.resolve()
        if (evt.type === "imessage_outbound" && evt.data.phase === "requested") sawOutboundRequested.resolve()
      }
    })

    await bridge.start()
    await bridge.start()

    const msgAt = "2026-01-01T00:00:00.111Z"
    chatRows = [
      { rowid: 1, guid: "g1", text: "hello", is_from_me: 0, handle: "+14155551212", unix_ms: Date.parse(msgAt) }
    ]
    if (scheduledFn === null) throw new Error("test misconfigured: expected scheduler wiring")
    ;(scheduledFn as unknown as () => void)()
    await sawInbound.promise

    await bridge.send({ to: "+14155551212", text: "outbound", requestId: "r1" })
    await sawOutboundRequested.promise

    expect(sends).toEqual([{ to: "+14155551212", text: "outbound" }])

    await bridge.stop()
    await bridge.stop()

    const { events, err } = await consumer.done
    expect(err).toBe(null)

    expect(events[0]?.type).toBe("service_started")
    expect(events.filter((e) => e.type === "service_started")).toHaveLength(1)

    const inbound = events.find((e) => e.type === "imessage_inbound")
    expect(inbound).toMatchObject({
      type: "imessage_inbound",
      at: msgAt,
      data: {
        phase: "observed",
        from_phone_e164: "+14155551212",
        to_phone_e164: null,
        body: "hello",
        allowlisted: false,
        authenticated: false
      }
    })

    const outbound = events.find((e) => e.type === "imessage_outbound" && e.data.phase === "requested")
    expect(outbound).toMatchObject({
      type: "imessage_outbound",
      at: "2026-01-01T00:00:00.000Z",
      data: {
        phase: "requested",
        request_id: "r1",
        to_phone_e164: "+14155551212",
        body: "outbound",
        allowlisted: null,
        authenticated: null
      }
    })

    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })

  it("contains runtime chatDb errors (receive_error) and continues processing", async () => {
    const stateDir = tmpStateDir("la-019-consumer-chatdb-error")

    let scheduledFn: null | (() => void) = null
    let throwOnce = true
    const chatRows: ChatDbMsg[] = [{ rowid: 1, guid: "g1", text: "hello", is_from_me: 0, handle: "+14155551212", unix_ms: 111 }]

    const sawReceiveError = once<void>()
    const sawInbound = once<void>()

    const bridge = createIMessageBridge({
      stateDir,
      clock: {
        nowMs: () => 0,
        nowIso: () => "2026-01-01T00:00:00.000Z"
      },
      scheduler: {
        setInterval: (fn, _intervalMs) => {
          scheduledFn = fn
          return { clear: () => {} }
        }
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => {
          if (throwOnce) {
            throwOnce = false
            throw new Error("read failed")
          }
          return chatRows
        },
        close: () => {}
      },
      messagesSender: async () => {}
    })

    const consumer = startConsumer(bridge, {
      when: (evt) => {
        if (evt.type === "receive_error" && evt.data.action === "chatdb_read") sawReceiveError.resolve()
        if (evt.type === "imessage_inbound") sawInbound.resolve()
      }
    })

    await bridge.start()
    if (scheduledFn === null) throw new Error("test misconfigured: expected scheduler wiring")

    ;(scheduledFn as unknown as () => void)()
    await sawReceiveError.promise

    ;(scheduledFn as unknown as () => void)()
    await sawInbound.promise

    await bridge.stop()

    const { events, err } = await consumer.done
    expect(err).toBe(null)

    const receiveError = events.find((e) => e.type === "receive_error" && e.data.action === "chatdb_read")
    expect(receiveError).toBeTruthy()
    expect(String((receiveError as any).data.error)).toBe("Error (redacted)")
    expect(String((receiveError as any).data.error)).not.toContain("read failed")

    expect(events.some((e) => e.type === "imessage_inbound")).toBe(true)

    try {
      fs.rmSync(stateDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  })
})
