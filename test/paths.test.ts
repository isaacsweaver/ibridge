import { describe, expect, it, vi } from "vitest"

import * as paths from "../src/imessage/paths"

describe("paths state dir", () => {
  it("throws if cwd is / (to avoid writing /var)", () => {
    const cwdSpy = vi.spyOn(process, "cwd").mockImplementation(() => "/")
    const env = process.env.IBRIDGE_STATE_DIR
    process.env.IBRIDGE_STATE_DIR = "./var-test"
    try {
      expect(() => paths.repoVarDir()).toThrow(/Refusing to use system directory/)
      expect(() => paths.repoVarDbFile()).toThrow(/Refusing to use system directory/)
      expect(() => paths.repoVarLogFile()).toThrow(/Refusing to use system directory/)
    } finally {
      cwdSpy.mockRestore()
      if (env === undefined) delete process.env.IBRIDGE_STATE_DIR
      else process.env.IBRIDGE_STATE_DIR = env
    }
  })

  it("always uses ./var under cwd (ignores IBRIDGE_STATE_DIR)", () => {
    const cwdSpy = vi.spyOn(process, "cwd").mockImplementation(() => "/Users/foundry/cwd-for-test")
    const env = process.env.IBRIDGE_STATE_DIR
    process.env.IBRIDGE_STATE_DIR = "/some/other/place"
    try {
      expect(paths.repoVarDir()).toBe("/Users/foundry/cwd-for-test/var")
      expect(paths.repoVarDbFile()).toBe("/Users/foundry/cwd-for-test/var/db/ibridge.sqlite")
      expect(paths.repoVarLogFile()).toBe("/Users/foundry/cwd-for-test/var/log/imessage.jsonl")
    } finally {
      cwdSpy.mockRestore()
      if (env === undefined) delete process.env.IBRIDGE_STATE_DIR
      else process.env.IBRIDGE_STATE_DIR = env
    }
  })

  it("throws if cwd is under a system directory (/private/var)", () => {
    const cwdSpy = vi.spyOn(process, "cwd").mockImplementation(() => "/private/var")
    try {
      expect(() => paths.repoVarDir()).toThrow(/system root/i)
    } finally {
      cwdSpy.mockRestore()
    }
  })
})
