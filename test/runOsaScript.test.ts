import { describe, expect, it } from "vitest"

describe("runOsaScript", () => {
  it("uses /usr/bin/osascript and sets a timeout (review-changes)", async () => {
    const { runOsaScript } = await import("../src/imessage/osascript")

    const calls: Array<{ cmd: string; args: string[]; opts: any }> = []
    const fakeSpawnSync = ((cmd: string, args?: unknown, opts?: unknown) => {
      const argv = Array.isArray(args) ? (args as string[]) : []
      const options = Array.isArray(args) ? opts : args
      calls.push({ cmd, args: argv, opts: options })
      return { status: 0, stdout: "ok\n", stderr: "" }
    }) as unknown as typeof import("node:child_process").spawnSync

    const res = runOsaScript("return 1", { spawnSync: fakeSpawnSync, timeoutMs: 1234 })
    expect(res.ok).toBe(true)

    expect(calls).toHaveLength(1)
    const call = calls[0]
    expect(call.cmd).toBe("/usr/bin/osascript")
    expect(call.args).toEqual(["-"])
    expect(call.opts?.encoding).toBe("utf8")
    expect(call.opts?.input).toBe("return 1")
    expect(typeof call.opts?.timeout).toBe("number")
    expect(call.opts.timeout).toBe(1234)
  })

  it("defaults timeout to a finite value (review-changes)", async () => {
    const { runOsaScript } = await import("../src/imessage/osascript")

    const calls: Array<{ cmd: string; args: string[]; opts: any }> = []
    const fakeSpawnSync = ((cmd: string, args?: unknown, opts?: unknown) => {
      const argv = Array.isArray(args) ? (args as string[]) : []
      const options = Array.isArray(args) ? opts : args
      calls.push({ cmd, args: argv, opts: options })
      return { status: 0, stdout: "", stderr: "" }
    }) as unknown as typeof import("node:child_process").spawnSync

    runOsaScript("return 1", { spawnSync: fakeSpawnSync })
    expect(calls).toHaveLength(1)
    expect(typeof calls[0].opts?.timeout).toBe("number")
    expect(calls[0].opts.timeout).toBeGreaterThan(0)
  })
})
