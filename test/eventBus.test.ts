import { describe, expect, it } from "vitest"

import { EventBus } from "../src/library-api/eventBus"

describe("EventBus", () => {
  it("yields events in order", async () => {
    const bus = new EventBus<number>({ capacity: 10 })
    const it = bus.events()[Symbol.asyncIterator]()

    await bus.emit(1)
    await bus.emit(2)
    await bus.emit(3)

    await expect(it.next()).resolves.toEqual({ value: 1, done: false })
    await expect(it.next()).resolves.toEqual({ value: 2, done: false })
    await expect(it.next()).resolves.toEqual({ value: 3, done: false })

    bus.stop()
    await expect(it.next()).resolves.toEqual({ value: undefined, done: true })
  })

  it("blocks producer when queue is full (no drops)", async () => {
    const bus = new EventBus<number>({ capacity: 1 })
    const it = bus.events()[Symbol.asyncIterator]()

    await bus.emit(1)

    let emit2Resolved = false
    const emit2 = bus.emit(2).then(() => {
      emit2Resolved = true
    })

    // Deterministically assert the producer is blocked at least through the next microtask.
    await Promise.resolve()
    expect(emit2Resolved).toBe(false)

    await expect(it.next()).resolves.toEqual({ value: 1, done: false })
    await emit2
    expect(emit2Resolved).toBe(true)
    await expect(it.next()).resolves.toEqual({ value: 2, done: false })

    bus.stop()
    await expect(it.next()).resolves.toEqual({ value: undefined, done: true })
  })

  it("rejects emit() when maxBlockedProducers is exceeded", async () => {
    const bus = new EventBus<number>({ capacity: 1, maxBlockedProducers: 2 })
    const it = bus.events()[Symbol.asyncIterator]()

    await bus.emit(1)

    const emit2 = bus.emit(2)
    const emit3 = bus.emit(3)

    // Allow blocked producers to register.
    await Promise.resolve()

    await expect(bus.emit(4)).rejects.toMatchObject({ code: "EVENT_BUS_OVERLOADED" })

    await expect(it.next()).resolves.toEqual({ value: 1, done: false })
    await expect(emit2).resolves.toBeUndefined()
    await expect(it.next()).resolves.toEqual({ value: 2, done: false })
    await expect(emit3).resolves.toBeUndefined()
    await expect(it.next()).resolves.toEqual({ value: 3, done: false })

    bus.stop()
    await expect(it.next()).resolves.toEqual({ value: undefined, done: true })
  })

  it("throws MULTIPLE_EVENT_CONSUMERS for a second concurrent iterator", async () => {
    const bus = new EventBus<number>({ capacity: 1 })

    const it1 = bus.events()[Symbol.asyncIterator]()
    expect(it1).toBeDefined()

    let err: unknown
    try {
      bus.events()[Symbol.asyncIterator]()
    } catch (e) {
      err = e
    }
    expect(err).toMatchObject({ code: "MULTIPLE_EVENT_CONSUMERS" })
  })

  it("releases the consumer lock when the iterator is canceled", async () => {
    const bus = new EventBus<number>({ capacity: 1 })

    const it1 = bus.events()[Symbol.asyncIterator]()
    await it1.return?.()

    expect(() => bus.events()[Symbol.asyncIterator]()).not.toThrow()
  })

  it("stop() completes an active iterator that is waiting for the next event", async () => {
    const bus = new EventBus<number>({ capacity: 1 })
    const it = bus.events()[Symbol.asyncIterator]()

    const next = it.next()
    bus.stop()

    await expect(next).resolves.toEqual({ value: undefined, done: true })
  })

  it("stop() unblocks a blocked producer", async () => {
    const bus = new EventBus<number>({ capacity: 1 })
    const it = bus.events()[Symbol.asyncIterator]()

    await bus.emit(1)
    const emit2 = bus.emit(2)

    bus.stop()

    await expect(emit2).rejects.toMatchObject({ code: "EVENT_BUS_STOPPED" })
    await expect(it.next()).resolves.toEqual({ value: 1, done: false })
    await expect(it.next()).resolves.toEqual({ value: undefined, done: true })
  })

  it("does not buffer more than capacity values under concurrent emit() calls", async () => {
    const bus = new EventBus<{ n: number }>({ capacity: 1 })
    const it = bus.events()[Symbol.asyncIterator]()

    await bus.emit({ n: 1 })

    const emits: Array<Promise<void>> = []
    for (let n = 2; n <= 25; n++) emits.push(bus.emit({ n }))

    // Allow blocked producers to register.
    await Promise.resolve()

    const busInternal = bus as unknown as {
      queue: Array<{ n: number }>
      blockedProducers: Array<unknown>
    }
    expect(busInternal.queue.length).toBe(1)
    expect(busInternal.queue.length).toBeLessThanOrEqual(1)
    expect(busInternal.blockedProducers.length).toBe(24)
    expect(busInternal.blockedProducers[0]).not.toHaveProperty("value")

    const out: number[] = []
    for (let i = 0; i < 25; i++) {
      const r = await it.next()
      expect(r.done).toBe(false)
      out.push((r.value as { n: number }).n)
    }
    expect(out).toEqual(Array.from({ length: 25 }, (_, i) => i + 1))
    await Promise.all(emits)

    bus.stop()
    await expect(it.next()).resolves.toEqual({ value: undefined, done: true })
  })

  it("rejects a concurrent next() call with a structured error (recoverable)", async () => {
    const bus = new EventBus<number>({ capacity: 1 })
    const it = bus.events()[Symbol.asyncIterator]()

    const p1 = it.next()

    let p2: Promise<IteratorResult<number>> | undefined
    expect(() => {
      p2 = it.next()
    }).not.toThrow()
    await expect(p2!).rejects.toMatchObject({ code: "EVENT_BUS_CONCURRENT_NEXT" })

    await bus.emit(1)
    await expect(p1).resolves.toEqual({ value: 1, done: false })

    bus.stop()
    await expect(it.next()).resolves.toEqual({ value: undefined, done: true })
  })

  it("rejects emit() after stop()", async () => {
    const bus = new EventBus<number>({ capacity: 1 })
    bus.stop()
    await expect(bus.emit(1)).rejects.toMatchObject({ code: "EVENT_BUS_STOPPED" })
  })

  it("return() resolves a pending next() and releases the consumer lock", async () => {
    const bus = new EventBus<number>({ capacity: 1 })
    const it1 = bus.events()[Symbol.asyncIterator]()

    const pending = it1.next()
    await expect(it1.return?.()).resolves.toEqual({ value: undefined, done: true })
    await expect(pending).resolves.toEqual({ value: undefined, done: true })

    expect(() => bus.events()[Symbol.asyncIterator]()).not.toThrow()
  })

  it("stop() drains queued items and then completes", async () => {
    const bus = new EventBus<number>({ capacity: 10 })
    const it = bus.events()[Symbol.asyncIterator]()

    await bus.emit(1)
    await bus.emit(2)
    await bus.emit(3)
    bus.stop()

    await expect(it.next()).resolves.toEqual({ value: 1, done: false })
    await expect(it.next()).resolves.toEqual({ value: 2, done: false })
    await expect(it.next()).resolves.toEqual({ value: 3, done: false })
    await expect(it.next()).resolves.toEqual({ value: undefined, done: true })
  })
})
