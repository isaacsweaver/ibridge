import { describe, expect, it, vi } from "vitest"
import fs from "node:fs"
import { EventEmitter } from "node:events"
import path from "node:path"
import { createLogger } from "../src/imessage/logging"
import type { IMessageEvent } from "../src/imessage/types"
import { repoVarLogFile } from "../src/imessage/paths"

class FakeWriteStream extends EventEmitter {
  public writes: string[] = []

  write(chunk: string, cb?: (err?: Error | null) => void): boolean {
    this.writes.push(chunk)
    cb?.(null)
    return true
  }

  end(cb?: () => void): this {
    cb?.()
    return this
  }
}

describe("AC-FR-001 logger", () => {
  it("writes JSONL to stdout and appends to ./var/log with mode 0600", async () => {
    const stdoutWrites: string[] = []
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: any) => {
      stdoutWrites.push(String(chunk))
      return true
    })

    vi.spyOn(process.stderr, "write").mockImplementation(() => true)

    const mkdirSpy = vi.spyOn(fs, "mkdirSync").mockImplementation(() => undefined as any)
    const chmodSpy = vi.spyOn(fs, "chmodSync").mockImplementation(() => undefined as any)
    vi.spyOn(fs, "lstatSync").mockReturnValue({ isSymbolicLink: () => false, isDirectory: () => true } as any)
    vi.spyOn(fs, "statSync").mockReturnValue({ mode: 0o40700 } as any)

    const openSpy = vi.spyOn(fs, "openSync").mockReturnValue(123 as any)
    vi.spyOn(fs, "fstatSync").mockReturnValue({ isFile: () => true, mode: 0o100600 } as any)
    vi.spyOn(fs, "fchmodSync").mockImplementation(() => undefined as any)
    const fakeStream = new FakeWriteStream()
    const createSpy = vi
      .spyOn(fs, "createWriteStream")
      .mockReturnValue(fakeStream as unknown as fs.WriteStream)

    const logger = createLogger()
    const evt: IMessageEvent = {
      type: "service_started",
      at: "2026-01-01T00:00:00.000Z",
      data: { chat_db_path: "x" }
    }
    logger.logEvent(evt)
    await logger.close()

    const expectedLogFile = repoVarLogFile()
    expect(mkdirSpy).toHaveBeenCalledWith(path.dirname(expectedLogFile), { recursive: true })
    expect(chmodSpy).toHaveBeenCalledWith(path.dirname(expectedLogFile), 0o700)
    expect(openSpy).toHaveBeenCalled()
    expect(typeof openSpy.mock.calls[0]?.[1]).toBe("number")
    expect(openSpy.mock.calls[0]?.[2]).toBe(0o600)
    expect(createSpy).toHaveBeenCalledWith(expectedLogFile, { fd: 123, autoClose: true })

    expect(stdoutWrites).toHaveLength(1)
    expect(fakeStream.writes).toHaveLength(1)
    expect(fakeStream.writes[0]).toBe(stdoutWrites[0])

    const parsed = JSON.parse(stdoutWrites[0])
    expect(parsed.type).toBe("service_started")
    expect(parsed.data.chat_db_path).toBe("x")
  })

  it("handles runtime stream errors without crashing and keeps stdout logging", async () => {
    const stdoutWrites: string[] = []
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: any) => {
      stdoutWrites.push(String(chunk))
      return true
    })

    const stderrWrites: string[] = []
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
      stderrWrites.push(String(chunk))
      return true
    })

    vi.spyOn(fs, "mkdirSync").mockImplementation(() => undefined as any)
    vi.spyOn(fs, "chmodSync").mockImplementation(() => undefined as any)
    vi.spyOn(fs, "lstatSync").mockReturnValue({ isSymbolicLink: () => false, isDirectory: () => true } as any)
    vi.spyOn(fs, "statSync").mockReturnValue({ mode: 0o40700 } as any)
    vi.spyOn(fs, "openSync").mockReturnValue(123 as any)
    vi.spyOn(fs, "fstatSync").mockReturnValue({ isFile: () => true, mode: 0o100600 } as any)
    vi.spyOn(fs, "fchmodSync").mockImplementation(() => undefined as any)

    const fakeStream = new FakeWriteStream()
    vi.spyOn(fs, "createWriteStream").mockReturnValue(fakeStream as unknown as fs.WriteStream)

    const logger = createLogger()

    // would throw if no error handler is attached
    expect(() => fakeStream.emit("error", new Error("disk full"))).not.toThrow()

    const evt: IMessageEvent = {
      type: "service_started",
      at: "2026-01-01T00:00:00.000Z",
      data: { chat_db_path: repoVarLogFile() }
    }

    expect(() => logger.logEvent(evt)).not.toThrow()
    await logger.close()

    expect(stdoutWrites).toHaveLength(1)
    expect(fakeStream.writes).toHaveLength(0)
    expect(stderrWrites.join("")).toContain("disk full")
  })
})
