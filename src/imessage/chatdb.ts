import fs from "node:fs"
import Database from "better-sqlite3"
import { appleDateToUnixMs } from "./time"

export function formatChatDbFullDiskAccessError(chatDbPath: string, err: unknown): Error {
  const underlying = err instanceof Error ? err.message : String(err)
  const code =
    typeof (err as { code?: unknown } | null)?.code === "string" ? ((err as { code: string }).code as string) : null

  const lines =
    code === "ENOENT"
      ? [
          "Messages chat.db not found.",
          "Ensure Messages.app has been opened at least once and iMessage is configured.",
          `Path: ${chatDbPath}`,
          `Underlying: ${underlying}`
        ]
      : [
          "Full Disk Access required to read Messages chat.db.",
          "Grant Full Disk Access to Terminal (or the app running iBridge), then re-run.",
          "System Settings -> Privacy & Security -> Full Disk Access",
          `Path: ${chatDbPath}`,
          `Underlying: ${underlying}`
        ]
  return new Error(lines.join("\n"))
}

export type ChatDbMessage = {
  rowid: number
  guid: string | null
  text: string | null
  is_from_me: number
  handle: string | null
  date: number
  unix_ms: number
}

export type ChatDb = {
  close: () => void
  getMaxRowId: () => number
  readSinceRowId: (lastRowId: number, limit: number) => ChatDbMessage[]
}

function getMessageTableColumns(db: Database.Database): string[] {
  const rows = db.prepare("select name from pragma_table_info('message')").all() as Array<{ name: string | null }>
  return rows.map((r) => r.name).filter((n): n is string => typeof n === "string" && n.length > 0)
}

function assertMessageServiceColumnOrThrow(db: Database.Database): void {
  const columns = getMessageTableColumns(db)
  if (!columns.includes("service")) {
    const lines = [
      "Messages chat.db schema mismatch.",
      "This build requires the column `message.service` to enforce iMessage-only reads (exclude SMS).",
      "Expected: table `message` has column `service`.",
      `Found columns: ${columns.length > 0 ? columns.join(", ") : "(none; table missing or unreadable)"}`,
      "Fix: upgrade macOS / Messages.app so chat.db includes `message.service`, or use a compatible iBridge build."
    ]
    throw new Error(lines.join("\n"))
  }
}

export function openChatDbOrThrow(chatDbPath: string): ChatDb {
  let db: Database.Database
  try {
    fs.accessSync(chatDbPath, fs.constants.R_OK)
    db = new Database(chatDbPath, { readonly: true, fileMustExist: true })
  } catch (err) {
    throw formatChatDbFullDiskAccessError(chatDbPath, err)
  }

  try {
    assertMessageServiceColumnOrThrow(db)
  } catch (err) {
    try {
      db.close()
    } catch {
      // ignore close errors on startup failure
    }
    throw err
  }

  const stmtMaxRowId = db.prepare("select max(message.ROWID) as max_rowid from message")
  const stmt = db.prepare(`
    select
      message.ROWID as rowid,
      message.guid as guid,
      message.text as text,
      message.is_from_me as is_from_me,
      handle.id as handle,
      message.date as date
    from message
    left join handle on message.handle_id = handle.ROWID
    where message.ROWID > ?
      and message.service = 'iMessage'
    order by message.ROWID asc
    limit ?
  `)

  function getMaxRowId(): number {
    const row = stmtMaxRowId.get() as { max_rowid: number | null }
    return row.max_rowid ?? 0
  }

  function readSinceRowId(lastRowId: number, limit: number): ChatDbMessage[] {
    const rows = stmt.all(lastRowId, limit) as Array<{
      rowid: number
      guid: string | null
      text: string | null
      is_from_me: number
      handle: string | null
      date: number
    }>

    return rows.map((r) => ({
      ...r,
      unix_ms: appleDateToUnixMs(r.date)
    }))
  }

  function close(): void {
    db.close()
  }

  return { close, getMaxRowId, readSinceRowId }
}
