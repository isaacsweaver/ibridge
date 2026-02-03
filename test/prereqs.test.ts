import { describe, expect, it } from "vitest"
import { formatAutomationPermissionError } from "../src/imessage/osascript"
import { formatChatDbFullDiskAccessError } from "../src/imessage/chatdb"

describe("prereq error formatting", () => {
  it("formats actionable Full Disk Access guidance for chat.db", () => {
    const underlying = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" })
    const msg = formatChatDbFullDiskAccessError("/Users/me/Library/Messages/chat.db", underlying).message
    expect(msg).toContain("Full Disk Access")
    expect(msg).toContain("/Users/me/Library/Messages/chat.db")
    expect(msg).toContain("EACCES")
  })

  it("formats actionable missing chat.db guidance when not found", () => {
    const underlying = Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" })
    const msg = formatChatDbFullDiskAccessError("/Users/me/Library/Messages/chat.db", underlying).message
    expect(msg).toContain("chat.db not found")
    expect(msg).toContain("/Users/me/Library/Messages/chat.db")
    expect(msg).toContain("ENOENT")
  })

  it("redacts Automation underlying details by default (Messages + Mail)", () => {
    const prev = process.env.IBRIDGE_DEBUG_OSASCRIPT
    try {
      delete process.env.IBRIDGE_DEBUG_OSASCRIPT

      const messages = formatAutomationPermissionError("Messages", "Not authorized to send Apple events").message
      expect(messages).toContain("Automation")
      expect(messages).toContain("System Settings -> Privacy & Security -> Automation")
      expect(messages).toContain("Then enable Messages")
      expect(messages).toContain("Underlying:")
      expect(messages).not.toContain("Not authorized to send Apple events")

      const mail = formatAutomationPermissionError("Mail", "Not authorized to send Apple events").message
      expect(mail).toContain("Automation")
      expect(mail).toContain("System Settings -> Privacy & Security -> Automation")
      expect(mail).toContain("Then enable Mail")
      expect(mail).toContain("Underlying:")
      expect(mail).not.toContain("Not authorized to send Apple events")
    } finally {
      if (prev === undefined) delete process.env.IBRIDGE_DEBUG_OSASCRIPT
      else process.env.IBRIDGE_DEBUG_OSASCRIPT = prev
    }
  })

  it("includes Automation underlying details when debug enabled (Messages + Mail)", () => {
    const prev = process.env.IBRIDGE_DEBUG_OSASCRIPT
    try {
      process.env.IBRIDGE_DEBUG_OSASCRIPT = "1"

      const messages = formatAutomationPermissionError("Messages", "Not authorized to send Apple events").message
      expect(messages).toContain("Automation")
      expect(messages).toContain("System Settings -> Privacy & Security -> Automation")
      expect(messages).toContain("Then enable Messages")
      expect(messages).toContain("Underlying: Not authorized to send Apple events")

      const mail = formatAutomationPermissionError("Mail", "Not authorized to send Apple events").message
      expect(mail).toContain("Automation")
      expect(mail).toContain("System Settings -> Privacy & Security -> Automation")
      expect(mail).toContain("Then enable Mail")
      expect(mail).toContain("Underlying: Not authorized to send Apple events")
    } finally {
      if (prev === undefined) delete process.env.IBRIDGE_DEBUG_OSASCRIPT
      else process.env.IBRIDGE_DEBUG_OSASCRIPT = prev
    }
  })
})
