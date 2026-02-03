import { describe, expect, it } from "vitest"

import { ResendCooldownTracker } from "../src/imessage/resendCooldown"

describe("ResendCooldownTracker", () => {
  it("evicts entries older than evictAfterMs during periodic cleanup", () => {
    const t = new ResendCooldownTracker({ evictAfterMs: 1000, cleanupIntervalMs: 0, maxEntries: 10 })
    t.markAttempt("+100", 0)
    expect(t.size()).toBe(1)

    // cleanup runs during markAttempt when cleanupIntervalMs=0
    t.markAttempt("+200", 1001)
    expect(t.size()).toBe(1)
    expect(t.getLastAttemptMs("+100")).toBe(null)
    expect(t.getLastAttemptMs("+200")).toBe(1001)
  })

  it("caps size at maxEntries by dropping oldest", () => {
    const t = new ResendCooldownTracker({ evictAfterMs: 60_000, cleanupIntervalMs: 0, maxEntries: 3 })
    t.markAttempt("+101", 1)
    t.markAttempt("+102", 2)
    t.markAttempt("+103", 3)
    expect(t.size()).toBe(3)

    t.markAttempt("+104", 4)
    expect(t.size()).toBe(3)
    expect(t.getLastAttemptMs("+101")).toBe(null)
    expect(t.getLastAttemptMs("+102")).toBe(2)
    expect(t.getLastAttemptMs("+103")).toBe(3)
    expect(t.getLastAttemptMs("+104")).toBe(4)
  })
})
