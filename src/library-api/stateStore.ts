import fs from "node:fs"
import path from "node:path"

import Database from "better-sqlite3"
import type { IBridgeDb } from "../imessage/bridgeDbSchema"
import { migrateBridgeDb } from "../imessage/bridgeDbSchema"

import { ensurePrivateDir, ensurePrivateFile } from "../imessage/private-fs"

export type { IBridgeDb } from "../imessage/bridgeDbSchema"

export type StateStore = {
  start: () => void
  stop: () => void
  getDb: () => IBridgeDb
  stateDir: () => string
}

function assertNoSymlinkPathComponentsOrThrow(absPath: string, label: string): void {
  const resolved = path.resolve(absPath)
  const parsed = path.parse(resolved)
  let cur = parsed.root
  const parts = resolved.slice(parsed.root.length).split(path.sep).filter((p) => p.length > 0)

  for (const part of parts) {
    cur = path.join(cur, part)
    if (!fs.existsSync(cur)) return
    const lst = fs.lstatSync(cur)
    if (lst.isSymbolicLink()) {
      throw new Error(`refusing to use ${label}: path component is a symlink: ${cur}`)
    }
  }
}

function wrapDbStartErrorWithPaths(step: string, stateDir: string, dbFile: string, cause: unknown): Error {
  const msg = cause instanceof Error ? cause.message : String(cause)
  return new Error(
    `StateStore start failed (step=${step}, stateDir=${stateDir}, dbFile=${dbFile}): ${msg}`,
    { cause }
  )
}

function isContainedPath(rootDir: string, candidatePath: string): boolean {
  const root = path.resolve(rootDir)
  const candidate = path.resolve(candidatePath)
  const rel = path.relative(root, candidate)
  if (rel === "") return true
  if (rel === "..") return false
  if (rel.startsWith(`..${path.sep}`)) return false
  return !path.isAbsolute(rel)
}

function assertRealpathContainedOrThrow(rootDir: string, candidateDir: string, rootLabel: string, candidateLabel: string): void {
  const rootReal = fs.realpathSync(rootDir)
  const candidateReal = fs.realpathSync(candidateDir)
  if (!isContainedPath(rootReal, candidateReal)) {
    throw new Error(
      `refusing to use ${candidateLabel}: realpath escapes ${rootLabel} (root=${rootReal}, candidate=${candidateReal})`
    )
  }
}

function validateStateDirOrThrow(stateDir: string): string {
  if (typeof stateDir !== "string") throw new Error("stateDir must be a string")
  const trimmed = stateDir.trim()
  if (trimmed.length === 0) throw new Error("stateDir must be a non-empty string")

  // Library mode: avoid implicit cwd coupling by requiring an absolute path.
  if (!path.isAbsolute(trimmed)) {
    throw new Error("stateDir must be an absolute path")
  }

  const resolved = path.resolve(trimmed)

  if (resolved === path.resolve("/")) {
    throw new Error(`Refusing to use system directory as stateDir: ${resolved}`)
  }

  const forbiddenRoots = ["/var", "/tmp", "/private/var", "/private/tmp"]
  for (const root of forbiddenRoots) {
    if (isContainedPath(root, resolved)) {
      throw new Error(`Refusing to use system directory as stateDir: ${resolved}`)
    }
  }

  // Best-effort early checks; must not create/modify filesystem.
  const parent = path.dirname(resolved)
  if (fs.existsSync(parent)) {
    try {
      fs.accessSync(parent, fs.constants.W_OK)
    } catch {
      throw new Error(`State dir parent is not writable: ${parent}`)
    }
  }

  if (fs.existsSync(resolved)) {
    const lst = fs.lstatSync(resolved)
    if (lst.isSymbolicLink()) throw new Error(`refusing to use symlink as stateDir: ${resolved}`)
    if (!lst.isDirectory()) throw new Error(`refusing to use non-directory path as stateDir: ${resolved}`)
  }

  return resolved
}

function dbFilePath(stateDir: string): string {
  return path.join(stateDir, "db", "ibridge.sqlite")
}

export function createStateStore(opts: { stateDir: string }): StateStore {
  const resolvedStateDir = validateStateDirOrThrow(opts.stateDir)
  let db: IBridgeDb | null = null

  const start = (): void => {
    if (db !== null) return

    const parent = path.dirname(resolvedStateDir)
    if (!fs.existsSync(parent)) {
      throw new Error(
        `State dir parent does not exist: ${parent}. Create it before calling start() (stateDir=${resolvedStateDir}).`
      )
    }

    assertNoSymlinkPathComponentsOrThrow(resolvedStateDir, "stateDir")

    try {
      fs.accessSync(parent, fs.constants.W_OK)
    } catch {
      throw new Error(`State dir parent is not writable: ${parent} (stateDir=${resolvedStateDir})`)
    }

    const dbFile = dbFilePath(resolvedStateDir)
    const dbDir = path.dirname(dbFile)

    try {
      ensurePrivateDir(resolvedStateDir, 0o700, { recursive: false })
      ensurePrivateDir(dbDir, 0o700)
      // JIT containment check: reduce TOCTOU risk if dbDir is swapped to a symlink.
      assertRealpathContainedOrThrow(resolvedStateDir, dbDir, "stateDir", "dbDir")
      ensurePrivateFile(dbFile, 0o600)
    } catch (err) {
      throw wrapDbStartErrorWithPaths("fs-init", resolvedStateDir, dbFile, err)
    }

    const opened = (() => {
      try {
        return new Database(dbFile)
      } catch (err) {
        throw wrapDbStartErrorWithPaths("open", resolvedStateDir, dbFile, err)
      }
    })()

      try {
        try {
          opened.pragma("journal_mode = DELETE")
        } catch (err) {
          throw wrapDbStartErrorWithPaths("pragma", resolvedStateDir, dbFile, err)
        }

      // If older runs left sidecars behind, harden them without creating new ones.
      for (const suffix of ["-wal", "-shm", "-journal"]) {
        const p = dbFile + suffix
        if (fs.existsSync(p)) ensurePrivateFile(p, 0o600)
      }

      try {
        migrateBridgeDb(opened)
      } catch (err) {
        throw wrapDbStartErrorWithPaths("migrate", resolvedStateDir, dbFile, err)
      }

      db = opened
    } catch (err) {
      try {
        opened.close()
      } catch {
        // ignore close errors during start failure
      }
      throw err
    }
  }

  const stop = (): void => {
    if (db === null) return
    try {
      db.close()
    } finally {
      db = null
    }
  }

  const getDb = (): IBridgeDb => {
    if (db === null) throw new Error("StateStore not started")
    return db
  }

  return {
    start,
    stop,
    getDb,
    stateDir: () => resolvedStateDir
  }
}
