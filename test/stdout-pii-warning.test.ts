import { EventEmitter } from "node:events"
import { afterEach, describe, expect, it, vi } from "vitest"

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

function chunkToString(chunk: string | Uint8Array): string {
  return typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
}

describe("stdout PII warning", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it("emits a one-time stderr warning when stdout is enabled, before the first stdout JSON line", async () => {
    vi.doMock("../src/imessage/paths", () => {
      return {
        repoVarLogFile: () => `${process.cwd()}/tmp/vitest-stdout-pii/imessage.jsonl`
      }
    })

    vi.doMock("../src/imessage/private-fs", () => {
      return {
        ensurePrivateDir: vi.fn(),
        openPrivateWriteStream: vi.fn(() => new FakeWriteStream() as unknown as import("node:fs").WriteStream)
      }
    })

    const writes: Array<{ stream: "stderr" | "stdout"; chunk: string }> = []
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      writes.push({ stream: "stderr", chunk: chunkToString(chunk) })
      return true
    })
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      writes.push({ stream: "stdout", chunk: chunkToString(chunk) })
      return true
    })

    const { createLogger } = await import("../src/imessage/logging")

    const logger1 = createLogger()
    expect(writes).toHaveLength(1)
    expect(writes[0]?.stream).toBe("stderr")
    expect(writes[0]?.chunk).toContain("WARNING")
    expect(writes[0]?.chunk).toContain("stdout")
    expect(writes[0]?.chunk).toContain("message bodies")
    expect(writes[0]?.chunk).toContain("phone")
    expect(writes[0]?.chunk).not.toContain("imessage serve")

    logger1.logEvent({ type: "service_started", at: "2026-01-01T00:00:00.000Z", data: { chat_db_path: "x" } })
    expect(writes).toHaveLength(2)
    expect(writes[1]?.stream).toBe("stdout")
    expect(writes[1]?.chunk).toContain("\"type\":\"service_started\"")

    const logger2 = createLogger()
    logger2.logEvent({ type: "service_started", at: "2026-01-01T00:00:00.000Z", data: { chat_db_path: "y" } })
    const warnings = writes.filter((w) => w.stream === "stderr" && w.chunk.includes("stdout JSON events"))
    expect(warnings).toHaveLength(1)
    await logger1.close()
    await logger2.close()
  })

  it("does not warn or write to stdout when stdout is disabled", async () => {
    vi.doMock("../src/imessage/paths", () => {
      return {
        repoVarLogFile: () => `${process.cwd()}/tmp/vitest-stdout-pii-off/imessage.jsonl`
      }
    })

    vi.doMock("../src/imessage/private-fs", () => {
      return {
        ensurePrivateDir: vi.fn(),
        openPrivateWriteStream: vi.fn(() => new FakeWriteStream() as unknown as import("node:fs").WriteStream)
      }
    })

    const stderrWrites: string[] = []
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      stderrWrites.push(chunkToString(chunk))
      return true
    })

    const stdoutWrites: string[] = []
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      stdoutWrites.push(chunkToString(chunk))
      return true
    })

    const { createLogger } = await import("../src/imessage/logging")

    const logger = createLogger({ stdout: false })
    logger.logEvent({ type: "service_started", at: "2026-01-01T00:00:00.000Z", data: { chat_db_path: "x" } })
    await logger.close()

    expect(stderrWrites.join("")).not.toContain("WARNING")
    expect(stdoutWrites.join("")).toBe("")
  })

  it("does not crash if the one-time stderr warning write throws", async () => {
    vi.doMock("../src/imessage/paths", () => {
      return {
        repoVarLogFile: () => `${process.cwd()}/tmp/vitest-stdout-pii-stderr-throws/imessage.jsonl`
      }
    })

    vi.doMock("../src/imessage/private-fs", () => {
      return {
        ensurePrivateDir: vi.fn(),
        openPrivateWriteStream: vi.fn(() => new FakeWriteStream() as unknown as import("node:fs").WriteStream)
      }
    })

    vi.spyOn(process.stderr, "write").mockImplementation(() => {
      throw new Error("stderr closed")
    })
    const stdoutWrites: string[] = []
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      stdoutWrites.push(chunkToString(chunk))
      return true
    })

    const { createLogger } = await import("../src/imessage/logging")
    const logger = createLogger()
    logger.logEvent({ type: "service_started", at: "2026-01-01T00:00:00.000Z", data: { chat_db_path: "x" } })
    await logger.close()
    expect(stdoutWrites.join("")).toContain('"type":"service_started"')
  })
})
