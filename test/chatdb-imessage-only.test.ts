import fs from "node:fs"
import path from "node:path"
import Database from "better-sqlite3"
import { describe, expect, it } from "vitest"
import { openChatDbOrThrow } from "../src/imessage/chatdb"

function mkTmpDir(testName: string): string {
  const dir = path.resolve(`${process.cwd()}/tmp/vitest-${testName}-${Math.random().toString(16).slice(2)}`)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

describe("chat.db iMessage-only filtering", () => {
  it("readSinceRowId only returns iMessage rows (filters SMS)", () => {
    const tmpDir = mkTmpDir("chatdb-imessage-only")
    const chatDbPath = path.join(tmpDir, "chat.db")

    try {
      const seed = new Database(chatDbPath)
      seed.exec("create table handle (id text);")
      seed.exec("create table message (guid text, text text, is_from_me integer, handle_id integer, date integer, service text);")

      const handleRowId = Number(seed.prepare("insert into handle (id) values (?)").run("+15551234567").lastInsertRowid)
      const ins = seed.prepare(
        "insert into message (guid, text, is_from_me, handle_id, date, service) values (?, ?, ?, ?, ?, ?)"
      )
      ins.run("g-imessage", "hello", 0, handleRowId, 1, "iMessage")
      ins.run("g-sms", "hi", 0, handleRowId, 2, "SMS")
      seed.close()

      const chatDb = openChatDbOrThrow(chatDbPath)
      try {
        const rows = chatDb.readSinceRowId(0, 100)
        expect(rows.map((r) => r.guid)).toEqual(["g-imessage"])
      } finally {
        chatDb.close()
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("fails fast with actionable error if message.service column is missing", () => {
    const tmpDir = mkTmpDir("chatdb-missing-service")
    const chatDbPath = path.join(tmpDir, "chat.db")

    try {
      const seed = new Database(chatDbPath)
      seed.exec("create table handle (id text);")
      seed.exec("create table message (guid text, text text, is_from_me integer, handle_id integer, date integer);")
      seed.close()

      let err: unknown = null
      try {
        openChatDbOrThrow(chatDbPath)
      } catch (e) {
        err = e
      }

      expect(err).toBeInstanceOf(Error)
      expect((err as Error).message).toMatch(/schema mismatch/i)
      expect((err as Error).message).toMatch(/message\.service/)
      expect((err as Error).message).toMatch(/Expected:/)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
