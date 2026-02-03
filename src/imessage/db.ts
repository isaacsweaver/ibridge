import fs from "node:fs"
import path from "node:path"
import Database from "better-sqlite3"
import type { IBridgeDb } from "./bridgeDbSchema"
import { repoVarDbFile } from "./paths"
import { ensurePrivateDir, ensurePrivateFile } from "./private-fs"

export type { IBridgeDb } from "./bridgeDbSchema"
export { migrateBridgeDb } from "./bridgeDbSchema"

export function openBridgeDb(): IBridgeDb {
  const dbFile = repoVarDbFile()
  const dir = path.dirname(dbFile)
  ensurePrivateDir(dir, 0o700)
  ensurePrivateFile(dbFile, 0o600)
  const db = new Database(dbFile)

  // Avoid WAL sidecars by default; use umask+private dir for any transient journal files.
  db.pragma("journal_mode = DELETE")

  // If older runs left sidecars behind, harden them without creating new ones.
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const p = dbFile + suffix
    if (fs.existsSync(p)) ensurePrivateFile(p, 0o600)
  }
  return db
}
