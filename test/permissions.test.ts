import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => {
  const rand = Math.random().toString(16).slice(2)
  return {
    baseVarDir: `${process.cwd()}/tmp/vitest-perms-${rand}`
  }
})

vi.mock("../src/imessage/paths", () => {
  return {
    repoVarDir: () => state.baseVarDir,
    repoVarLogFile: () => `${state.baseVarDir}/log/imessage.jsonl`,
    repoVarDbFile: () => `${state.baseVarDir}/db/ibridge.sqlite`,
    macMessagesChatDbPath: (_homeDir: string) => `${state.baseVarDir}/chat.db`
  }
})

import { createLogger } from "../src/imessage/logging"
import { migrateBridgeDb, openBridgeDb } from "../src/imessage/db"
import { repoVarDbFile, repoVarLogFile } from "../src/imessage/paths"
import { ensurePrivateFile } from "../src/imessage/private-fs"

function modeBits(p: string): number {
  return fs.statSync(p).mode & 0o777
}

function isOwnerOnly(mode: number): boolean {
  return (mode & 0o077) === 0
}

function resetBaseDir(): void {
  fs.rmSync(state.baseVarDir, { recursive: true, force: true })
  fs.mkdirSync(state.baseVarDir, { recursive: true })
}

beforeEach(() => {
  resetBaseDir()
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(state.baseVarDir, { recursive: true, force: true })
})

describe("file permission hardening", () => {
  it("hardens ./var/log to 0700 and ./var/log/imessage.jsonl to 0600 even if pre-existing", async () => {
    if (process.platform === "win32") return

    const logFile = repoVarLogFile()
    const logDir = path.dirname(logFile)

    fs.mkdirSync(logDir, { recursive: true })
    fs.chmodSync(logDir, 0o755)
    fs.writeFileSync(logFile, "preexisting\n")
    fs.chmodSync(logFile, 0o644)

    const logger = createLogger({ stdout: false })
    logger.logEvent({ type: "service_started", at: "2026-01-01T00:00:00.000Z", data: { chat_db_path: "x" } })
    await logger.close()

    const logDirMode = modeBits(logDir)
    expect(isOwnerOnly(logDirMode)).toBe(true)
    expect(logDirMode & 0o700).toBe(0o700)
    expect(fs.statSync(logFile).isFile()).toBe(true)
    const logMode = modeBits(logFile)
    expect(isOwnerOnly(logMode)).toBe(true)
    expect(logMode & 0o600).toBe(0o600)
  })

  it("hardens ./var/db to 0700 and ./var/db/ibridge.sqlite to 0600 even if pre-existing", () => {
    if (process.platform === "win32") return

    const dbFile = repoVarDbFile()
    const dbDir = path.dirname(dbFile)

    fs.mkdirSync(dbDir, { recursive: true })
    fs.chmodSync(dbDir, 0o755)
    fs.writeFileSync(dbFile, "")
    fs.chmodSync(dbFile, 0o644)

    const db = openBridgeDb()
    db.close()

    const dbDirMode = modeBits(dbDir)
    expect(isOwnerOnly(dbDirMode)).toBe(true)
    expect(dbDirMode & 0o700).toBe(0o700)
    expect(fs.statSync(dbFile).isFile()).toBe(true)
    const dbMode = modeBits(dbFile)
    expect(isOwnerOnly(dbMode)).toBe(true)
    expect(dbMode & 0o600).toBe(0o600)
  })

  it("rejects symlink targets for ensurePrivateFile", () => {
    if (process.platform === "win32") return

    const dir = `${state.baseVarDir}/symlink`
    fs.mkdirSync(dir, { recursive: true })
    const target = `${dir}/target.txt`
    fs.writeFileSync(target, "x")
    fs.chmodSync(target, 0o644)

    const link = `${dir}/link.txt`
    fs.symlinkSync(target, link)

    expect(() => ensurePrivateFile(link, 0o600)).toThrow(/symlink/i)
  })

  it("creates the log stream from a verified fd (no path reopen)", async () => {
    if (process.platform === "win32") return

    const spy = vi.spyOn(fs, "createWriteStream")

    const logger = createLogger({ stdout: false })
    logger.logEvent({ type: "service_started", at: "2026-01-01T00:00:00.000Z", data: { chat_db_path: "x" } })
    await logger.close()

    expect(spy).toHaveBeenCalled()
    const call = spy.mock.calls[0]
    const opts = call[1] as any
    expect(typeof opts?.fd).toBe("number")
    spy.mockRestore()
  })

  it("does not create WAL sidecars; any leftover sidecars are owner-only", () => {
    if (process.platform === "win32") return

    const dbFile = repoVarDbFile()
    const db = openBridgeDb()
    migrateBridgeDb(db)
    db.close()

    const wal = dbFile + "-wal"
    const shm = dbFile + "-shm"
    const journal = dbFile + "-journal"

    expect(fs.existsSync(wal)).toBe(false)
    expect(fs.existsSync(shm)).toBe(false)

    if (fs.existsSync(journal)) {
      const m = modeBits(journal)
      expect(isOwnerOnly(m)).toBe(true)
      expect(m & 0o600).toBe(0o600)
    }
  })
})
