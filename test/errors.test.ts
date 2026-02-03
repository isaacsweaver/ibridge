import { describe, expect, it } from "vitest"

import { IMessageBridgeError } from "../src/library-api/errors"

describe("IMessageBridgeError", () => {
  it("preserves prototype chain for reliable instanceof", () => {
    const err = new IMessageBridgeError("EVENT_BUS_STOPPED", "boom")
    expect(err).toBeInstanceOf(IMessageBridgeError)
    expect(err).toBeInstanceOf(Error)
    expect(err).toMatchObject({ name: "IMessageBridgeError", code: "EVENT_BUS_STOPPED" })
  })

  it("captures a stack trace", () => {
    const err = new IMessageBridgeError("EVENT_BUS_STOPPED", "boom")
    expect(typeof err.stack).toBe("string")
    expect(err.stack).toContain("boom")
  })
})
