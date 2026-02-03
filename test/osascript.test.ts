import { describe, expect, it } from "vitest"
import { appleScriptStringExpression, runOsaScript } from "../src/imessage/osascript"

describe("appleScriptStringExpression", () => {
  it("returns a simple quoted literal for plain strings", () => {
    expect(appleScriptStringExpression("hello")).toBe('"hello"')
    expect(appleScriptStringExpression("")).toBe('""')
  })

  it("encodes quotes/backslashes/newlines without relying on escapes", () => {
    const expr = appleScriptStringExpression('a"b\\c\n\rd')
    expect(expr).toContain("quote")
    expect(expr).toContain("ASCII character 92")
    expect(expr).toContain("linefeed")
    expect(expr).toContain("return")
    expect(expr).not.toContain('\\"')
    expect(expr).not.toContain("\\\\")
  })

  it("encodes control characters via ASCII character N", () => {
    expect(appleScriptStringExpression("a\u0000b")).toContain("ASCII character 0")
    expect(appleScriptStringExpression("a\u001Fb")).toContain("ASCII character 31")
    expect(appleScriptStringExpression("a\u007Fb")).toContain("ASCII character 127")
  })

  it("encodes Unicode line separators U+2028/U+2029 to avoid AppleScript parse errors", () => {
    const expr = appleScriptStringExpression(`a\u2028b\u2029c`)
    expect(expr).toContain("character id 8232")
    expect(expr).toContain("character id 8233")
    expect(expr).not.toContain("\u2028")
    expect(expr).not.toContain("\u2029")
  })
})

describe("runOsaScript", () => {
  it("uses /usr/bin/osascript and sets timeout/killSignal", () => {
    let seenCmd: string | null = null
    let seenTimeout: number | undefined
    let seenKillSignal: string | number | undefined

    const res = runOsaScript("return 1", {
      timeoutMs: 1234,
      spawnSync: (cmd, args, options) => {
        seenCmd = cmd
        seenTimeout = options.timeout
        seenKillSignal = options.killSignal
        return { status: 0, stdout: "ok", stderr: "" } as any
      }
    })

    expect(seenCmd).toBe("/usr/bin/osascript")
    expect(seenTimeout).toBe(1234)
    expect(seenKillSignal).toBe("SIGKILL")
    expect(res.ok).toBe(true)
    expect(res.stdout).toBe("ok")
  })

  it("includes spawn errors in stderr", () => {
    const err = Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })
    const res = runOsaScript("return 1", {
      timeoutMs: 10,
      spawnSync: () => ({ status: null, stdout: "", stderr: "", error: err }) as any
    })

    expect(res.ok).toBe(false)
    expect(res.status).toBeNull()
    expect(res.stderr).toContain("ETIMEDOUT")
    expect(res.stderr).toContain("timed out")
  })
})
