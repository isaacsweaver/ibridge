import crypto from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"

function legacyHashAuthCodeSha256SaltPlusCode(code: string, saltHex: string): { saltHex: string; hashHex: string } {
  const salt = Buffer.from(saltHex, "hex")
  const hashHex = crypto.createHash("sha256").update(salt).update(code, "utf8").digest("hex")
  return { saltHex, hashHex }
}

describe("auth code", () => {
  let auth: typeof import("../src/imessage/auth")

  beforeEach(async () => {
    vi.resetModules()
    vi.unmock("../src/imessage/auth")
    auth = await import("../src/imessage/auth")
  })

  it("generates 6 chars A-Z0-9", () => {
    const code = auth.generateAuthCode()
    expect(code).toMatch(/^[A-Z0-9]{6}$/)
  })

  it("parses only exact 6 chars A-Z0-9", () => {
    expect(auth.parseAuthCodeOrNull(" ABC123 \n")).toBe("ABC123")
    expect(auth.parseAuthCodeOrNull("abc123")).toBe("ABC123")
    expect(auth.parseAuthCodeOrNull("ABC12")).toBeNull()
    expect(auth.parseAuthCodeOrNull("ABC1234")).toBeNull()
    expect(auth.parseAuthCodeOrNull("ABC!23")).toBeNull()
  })

  it("hash/verify roundtrip", () => {
    const code = "ABC123"
    const hashed = auth.hashAuthCode(code)
    expect(auth.verifyAuthCode(code, hashed)).toBe(true)
    expect(auth.verifyAuthCode("ZZZZZZ", hashed)).toBe(false)
  })

  it("uses a KDF distinct from legacy sha256(salt||code) (review-changes)", () => {
    const code = "ABC123"
    const saltHex = "000102030405060708090a0b0c0d0e0f"

    const legacy = legacyHashAuthCodeSha256SaltPlusCode(code, saltHex)
    const next = auth.hashAuthCode(code, saltHex)

    expect(next.hashHex).not.toBe(legacy.hashHex)
    expect(auth.verifyAuthCode(code, next)).toBe(true)
  })

  it("verifies legacy sha256(salt||code) stored format (review-changes)", () => {
    const code = "ABC123"
    const saltHex = crypto.randomBytes(16).toString("hex")
    const legacy = legacyHashAuthCodeSha256SaltPlusCode(code, saltHex)
    expect(auth.verifyAuthCode(code, legacy)).toBe(true)
    expect(auth.verifyAuthCode("ZZZZZZ", legacy)).toBe(false)
  })

  it("fails closed on empty/short saltHex (review-engineer)", () => {
    const code = "ABC123"
    const emptySalt = legacyHashAuthCodeSha256SaltPlusCode(code, "")
    expect(auth.verifyAuthCode(code, emptySalt)).toBe(false)

    const shortSalt = legacyHashAuthCodeSha256SaltPlusCode(code, "00")
    expect(auth.verifyAuthCode(code, shortSalt)).toBe(false)
  })

  it("verifyAuthCode never throws on malformed stored values (review-changes)", () => {
    const code = "ABC123"
    const cases = [
      { saltHex: "", hashHex: "" },
      { saltHex: "00", hashHex: "" },
      { saltHex: "", hashHex: "00" },
      { saltHex: "zz", hashHex: "00" },
      { saltHex: "00", hashHex: "zz" },
      { saltHex: "0".repeat(31), hashHex: "0".repeat(64) },
      { saltHex: "0".repeat(32), hashHex: "0".repeat(63) },
      { saltHex: "0".repeat(32), hashHex: "0".repeat(66) },
      { saltHex: "0".repeat(64), hashHex: "0".repeat(64) },
      { saltHex: "not-hex", hashHex: "also-not-hex" },
      { saltHex: "000102030405060708090a0b0c0d0e0f", hashHex: "v2:" },
      { saltHex: "000102030405060708090a0b0c0d0e0f", hashHex: "kdf:" },
      { saltHex: "00", hashHex: "scrypt$bad$format" }
    ]

    for (const hashed of cases) {
      expect(() => auth.verifyAuthCode(code, hashed)).not.toThrow()
      expect(auth.verifyAuthCode(code, hashed)).toBe(false)
    }
  })
})
