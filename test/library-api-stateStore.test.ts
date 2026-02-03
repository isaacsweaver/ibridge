import fs from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => {
  return {
    ioCalls: [] as string[],
    dirCalls: [] as Array<{ dirPath: string; recursive: boolean }>,
    openedDbFiles: [] as string[],
    migratedCount: 0,
    closedCount: 0,
    openThrow: null as null | Error,
    migrateThrow: null as null | Error,
    fsInitThrow: null as null | { kind: "dir" | "file"; p: string; err: Error },
    swapDirToSymlink: null as null | { from: string; to: string },
    createdRoots: new Set<string>()
  }
})

vi.mock("../src/imessage/private-fs", () => {
  return {
    ensurePrivateDir: (dirPath: string, _mode?: number, opts?: { recursive?: boolean }) => {
      state.dirCalls.push({ dirPath, recursive: opts?.recursive ?? true })
      state.ioCalls.push(`dir:${dirPath}`)

      if (state.fsInitThrow && state.fsInitThrow.kind === "dir" && state.fsInitThrow.p === dirPath) {
        throw state.fsInitThrow.err
      }

      if (opts?.recursive === false) state.createdRoots.add(dirPath)
      fs.mkdirSync(dirPath, { recursive: opts?.recursive ?? true })

      if (state.swapDirToSymlink && state.swapDirToSymlink.from === dirPath) {
        fs.rmSync(dirPath, { recursive: true, force: true })
        fs.symlinkSync(state.swapDirToSymlink.to, dirPath)
      }
    },
    ensurePrivateFile: (filePath: string) => {
      state.ioCalls.push(`file:${filePath}`)

      if (state.fsInitThrow && state.fsInitThrow.kind === "file" && state.fsInitThrow.p === filePath) {
        throw state.fsInitThrow.err
      }

      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, "", { flag: "a" })
    }
  }
})

vi.mock("better-sqlite3", () => {
  class FakeDb {
    constructor(filePath: string) {
      if (state.openThrow) throw state.openThrow
      state.openedDbFiles.push(filePath)
    }

    pragma(): void {}

    exec(): void {
      if (state.migrateThrow) throw state.migrateThrow
      state.migratedCount++
    }

    close(): void {
      state.closedCount++
    }
  }

  return { default: FakeDb }
})

import { createStateStore } from "../src/library-api/stateStore"

afterEach(() => {
  state.ioCalls.length = 0
  state.dirCalls.length = 0
  state.openedDbFiles.length = 0
  state.migratedCount = 0
  state.closedCount = 0
  state.openThrow = null
  state.migrateThrow = null
  state.fsInitThrow = null
  state.swapDirToSymlink = null
  for (const root of state.createdRoots) {
    try {
      fs.rmSync(root, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  }
  state.createdRoots.clear()
  vi.restoreAllMocks()
})

function isContainedPath(rootDir: string, candidatePath: string): boolean {
  const root = path.resolve(rootDir)
  const candidate = path.resolve(candidatePath)
  const rel = path.relative(root, candidate)
  if (rel === "") return true
  if (rel === "..") return false
  if (rel.startsWith(`..${path.sep}`)) return false
  return !path.isAbsolute(rel)
}

describe("library-api/stateStore (LA-009)", () => {
  it("construction validates but performs zero filesystem writes", () => {
    const base = `${process.cwd()}/tmp/vitest-library-api-stateStore-${Math.random().toString(16).slice(2)}`
    const stateDir = path.resolve(base)

    expect(() => createStateStore({ stateDir })).not.toThrow()
    expect(state.ioCalls).toEqual([])
    expect(state.openedDbFiles).toEqual([])
    expect(state.migratedCount).toBe(0)
  })

  it("start() performs writes/migrations only under stateDir; stop() closes db", () => {
    const base = `${process.cwd()}/tmp/vitest-library-api-stateStore-${Math.random().toString(16).slice(2)}`
    const stateDir = path.resolve(base)

    const store = createStateStore({ stateDir })
    store.start()

    const expectedDbFile = path.join(stateDir, "db", "ibridge.sqlite")
    expect(state.ioCalls).toEqual([
      `dir:${stateDir}`,
      `dir:${path.dirname(expectedDbFile)}`,
      `file:${expectedDbFile}`
    ])

    for (const call of state.ioCalls) {
      const p = call.slice(call.indexOf(":") + 1)
      expect(isContainedPath(stateDir, p)).toBe(true)
    }

    const stateDirCall = state.dirCalls.find((c) => c.dirPath === stateDir)
    expect(stateDirCall?.recursive).toBe(false)

    expect(state.openedDbFiles).toEqual([expectedDbFile])
    expect(state.migratedCount).toBe(1)

    store.stop()
    expect(state.closedCount).toBe(1)
  })

  it("start() fails if stateDir parent does not exist (no recursive mkdir parents)", () => {
    const base = `${process.cwd()}/tmp/vitest-library-api-stateStore-${Math.random().toString(16).slice(2)}`
    const missingParent = path.join(path.resolve(base), "missing-parent")
    const stateDir = path.join(missingParent, "child")

    const store = createStateStore({ stateDir })
    expect(() => store.start()).toThrow(/parent.*does not exist/i)
    expect(state.ioCalls).toEqual([])
    expect(state.openedDbFiles).toEqual([])
  })

  it("start() rejects stateDir paths with symlink ancestor components", () => {
    const base = `${process.cwd()}/tmp/vitest-library-api-stateStore-${Math.random().toString(16).slice(2)}`
    const tmpRoot = path.resolve(base)
    const realParent = path.join(tmpRoot, "real-parent")
    const linkParent = path.join(tmpRoot, "link-parent")
    const stateDir = path.join(linkParent, "child")

    fs.mkdirSync(tmpRoot, { recursive: true })
    fs.mkdirSync(realParent, { recursive: true })
    fs.symlinkSync(realParent, linkParent)

    try {
      const store = createStateStore({ stateDir })
      expect(() => store.start()).toThrow(/symlink/i)
      expect(state.ioCalls).toEqual([])
      expect(state.openedDbFiles).toEqual([])
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("start() re-asserts dbDir realpath containment just-in-time (symlink swap)", () => {
    const base = `${process.cwd()}/tmp/vitest-library-api-stateStore-${Math.random().toString(16).slice(2)}`
    const stateDir = path.resolve(base)
    const parent = path.dirname(stateDir)
    const outside = path.join(parent, `outside-${Math.random().toString(16).slice(2)}`)

    fs.mkdirSync(parent, { recursive: true })
    fs.mkdirSync(outside, { recursive: true })

    const store = createStateStore({ stateDir })

    const expectedDbDir = path.join(stateDir, "db")
    state.swapDirToSymlink = { from: expectedDbDir, to: outside }

    expect(() => store.start()).toThrow(/dbDir|contain/i)
    expect(state.ioCalls).toEqual([`dir:${stateDir}`, `dir:${expectedDbDir}`])
    expect(state.openedDbFiles).toEqual([])
  })

  it("wraps fs-init errors with step, stateDir, dbFile and preserves cause", () => {
    const base = `${process.cwd()}/tmp/vitest-library-api-stateStore-${Math.random().toString(16).slice(2)}`
    const stateDir = path.resolve(base)
    fs.mkdirSync(path.dirname(stateDir), { recursive: true })

    const store = createStateStore({ stateDir })
    const expectedDbFile = path.join(stateDir, "db", "ibridge.sqlite")

    const cause = new Error("fs-init fail")
    state.fsInitThrow = { kind: "file", p: expectedDbFile, err: cause }

    try {
      store.start()
      throw new Error("expected store.start() to throw")
    } catch (err) {
      expect(err).toBeInstanceOf(Error)
      const e = err as Error
      expect(e.message).toMatch(/step=fs-init/i)
      expect(e.message).toMatch(/stateDir=/i)
      expect(e.message).toMatch(/dbFile=/i)
      expect((e as any).cause).toBe(cause)
    }

    expect(state.openedDbFiles).toEqual([])
  })

  it("wraps DB open errors with dbFile + step and preserves cause", () => {
    const base = `${process.cwd()}/tmp/vitest-library-api-stateStore-${Math.random().toString(16).slice(2)}`
    const stateDir = path.resolve(base)
    const store = createStateStore({ stateDir })

    state.openThrow = new Error("open fail")

    try {
      store.start()
      throw new Error("expected store.start() to throw")
    } catch (err) {
      expect(err).toBeInstanceOf(Error)
      const e = err as Error
      expect(e.message).toMatch(/dbFile/i)
      expect(e.message).toMatch(/step/i)
      expect(e.message).toMatch(/ibridge\.sqlite/i)
      expect((e as any).cause).toBe(state.openThrow)
    }
  })

  it("wraps DB migrate errors with dbFile + step, preserves cause, and closes DB", () => {
    const base = `${process.cwd()}/tmp/vitest-library-api-stateStore-${Math.random().toString(16).slice(2)}`
    const stateDir = path.resolve(base)
    const store = createStateStore({ stateDir })

    state.migrateThrow = new Error("migrate fail")

    try {
      store.start()
      throw new Error("expected store.start() to throw")
    } catch (err) {
      expect(err).toBeInstanceOf(Error)
      const e = err as Error
      expect(e.message).toMatch(/dbFile/i)
      expect(e.message).toMatch(/step/i)
      expect(e.message).toMatch(/ibridge\.sqlite/i)
      expect((e as any).cause).toBe(state.migrateThrow)
    }

    expect(state.closedCount).toBe(1)
  })

  it("rejects non-absolute stateDir (explicit policy)", () => {
    expect(() => createStateStore({ stateDir: "./var" })).toThrow(/stateDir must be an absolute path/i)
  })

  it("fails fast if stateDir parent exists but is not writable", () => {
    const base = `${process.cwd()}/tmp/vitest-library-api-stateStore-${Math.random().toString(16).slice(2)}`
    const parent = path.resolve(base)
    const stateDir = path.join(parent, "child")

    fs.mkdirSync(parent, { recursive: true })

    const accessSpy = vi.spyOn(fs, "accessSync").mockImplementation(((p: any) => {
      if (String(p) === parent) throw new Error("EACCES")
      return undefined
    }) as any)

    try {
      expect(() => createStateStore({ stateDir })).toThrow(/Parent is not writable/i)
    } finally {
      accessSpy.mockRestore()
      fs.rmSync(parent, { recursive: true, force: true })
    }
  })
})
