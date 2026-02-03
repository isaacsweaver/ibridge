import fs from "node:fs"
import { afterEach, describe, expect, it, vi } from "vitest"

const ENV_KEY = "IBRIDGE_ALLOW_INSECURE_PERMS"

describe("private-fs insecure perms override warning", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it("emits a one-time stderr warning when insecure perms override is enabled", async () => {
    if (process.platform === "win32") return

    const prev = process.env[ENV_KEY]
    process.env[ENV_KEY] = "1"

    const base = `${process.cwd()}/tmp/vitest-insecure-perms-${Math.random().toString(16).slice(2)}`
    fs.rmSync(base, { recursive: true, force: true })

    try {
      const stderrWrites: string[] = []
      vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
        stderrWrites.push(String(chunk))
        return true
      })

      const { ensurePrivateDir } = await import("../src/imessage/private-fs")

      ensurePrivateDir(`${base}/a`)
      ensurePrivateDir(`${base}/b`)

      expect(stderrWrites.length).toBe(1)
      const combined = stderrWrites.join("")
      expect(combined).toContain("IBRIDGE_ALLOW_INSECURE_PERMS=1")
      expect(combined).toContain("non-private")
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
      if (prev === undefined) delete process.env[ENV_KEY]
      else process.env[ENV_KEY] = prev
    }
  })

  it("does not warn when insecure perms override is disabled", async () => {
    if (process.platform === "win32") return

    const prev = process.env[ENV_KEY]
    delete process.env[ENV_KEY]

    const base = `${process.cwd()}/tmp/vitest-insecure-perms-${Math.random().toString(16).slice(2)}`
    fs.rmSync(base, { recursive: true, force: true })

    try {
      const stderrWrites: string[] = []
      vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
        stderrWrites.push(String(chunk))
        return true
      })

      const { ensurePrivateDir } = await import("../src/imessage/private-fs")
      ensurePrivateDir(`${base}/a`)

      expect(stderrWrites.join("")).toBe("")
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
      if (prev === undefined) delete process.env[ENV_KEY]
      else process.env[ENV_KEY] = prev
    }
  })
})
