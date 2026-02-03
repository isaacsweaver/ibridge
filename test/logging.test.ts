import fs from "node:fs"
import { EventEmitter } from "node:events"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

describe("logger close", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it("flushes log file writes before resolving close", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true)
    vi.spyOn(process.stderr, "write").mockImplementation(() => true)

    const { repoVarLogFile } = await import("../src/imessage/paths")
    const { createLogger } = await import("../src/imessage/logging")

    const logFile = repoVarLogFile()
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    const before = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : ""

    const logger = createLogger()
    logger.logEvent({ type: "service_started", at: "2026-01-01T00:00:00.000Z", data: { chat_db_path: "x" } })
    await logger.close()

    const after = fs.readFileSync(logFile, "utf8")
    expect(after.length).toBeGreaterThan(before.length)
    expect(after).toContain('"type":"service_started"')
  })

  it("resolves close even if the file stream errors and end callback never fires", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true)
    vi.spyOn(process.stderr, "write").mockImplementation(() => true)

    class FakeWriteStream extends EventEmitter {
      write(_chunk: string | Uint8Array, cb?: (err?: Error | null) => void): boolean {
        cb?.(null)
        return true
      }

      end(_cb?: () => void): this {
        this.emit("error", new Error("boom"))
        return this
      }

      destroy(): this {
        this.emit("close")
        return this
      }
    }

    vi.doMock("../src/imessage/private-fs", () => {
      return {
        ensurePrivateDir: vi.fn(),
        openPrivateWriteStream: vi.fn(() => new FakeWriteStream() as unknown as fs.WriteStream)
      }
    })

    const { createLogger } = await import("../src/imessage/logging")
    const logger = createLogger({ stdout: false })

    const result = await Promise.race([
      logger.close().then(() => "closed" as const),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 50))
    ])

    expect(result).toBe("closed")
  })

  it("does not crash on stdout EPIPE and disables further stdout logging", async () => {
    vi.doMock("../src/imessage/paths", () => {
      return {
        repoVarLogFile: () => `${process.cwd()}/tmp/vitest-stdout-epipe/imessage.jsonl`
      }
    })

    class FakeWriteStream extends EventEmitter {
      write(_chunk: string | Uint8Array, cb?: (err?: Error | null) => void): boolean {
        cb?.(null)
        return true
      }

      end(cb?: () => void): this {
        cb?.()
        this.emit("finish")
        this.emit("close")
        return this
      }

      destroy(): this {
        this.emit("close")
        return this
      }
    }

    vi.doMock("../src/imessage/private-fs", () => {
      return {
        ensurePrivateDir: vi.fn(),
        openPrivateWriteStream: vi.fn(() => new FakeWriteStream() as unknown as fs.WriteStream)
      }
    })

    vi.spyOn(process.stderr, "write").mockImplementation(() => true)

    const epipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" as const })
    let stdoutCalls = 0
    const stdoutWrite = vi.spyOn(process.stdout, "write").mockImplementation((..._args: Parameters<typeof process.stdout.write>) => {
      stdoutCalls += 1
      if (stdoutCalls === 1) throw epipe
      return true
    })

    const { createLogger } = await import("../src/imessage/logging")
    const logger = createLogger({ stdout: true })

    expect(() => {
      logger.logEvent({ type: "service_started", at: "2026-01-01T00:00:00.000Z", data: { chat_db_path: "x" } })
    }).not.toThrow()
    expect(() => {
      logger.logEvent({ type: "service_started", at: "2026-01-01T00:00:00.000Z", data: { chat_db_path: "y" } })
    }).not.toThrow()

    expect(stdoutWrite).toHaveBeenCalledTimes(1)
    await logger.close()
  })
})
