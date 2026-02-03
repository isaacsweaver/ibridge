import { describe, expect, it } from "vitest"
import { isStrictE164, normalizeStrictE164OrNull } from "../src/imessage/phone"

describe("phone", () => {
  it("accepts strict E.164", () => {
    expect(isStrictE164("+14155551212")).toBe(true)
    expect(isStrictE164("14155551212")).toBe(false)
    expect(isStrictE164("+1 415 555 1212")).toBe(false)
    expect(isStrictE164("+abc")).toBe(false)
  })

  it("normalizes strict E.164 or null", () => {
    expect(normalizeStrictE164OrNull(" +14155551212 ")).toBe("+14155551212")
    expect(normalizeStrictE164OrNull("4155551212")).toBeNull()
    expect(normalizeStrictE164OrNull(null)).toBeNull()
  })
})
