import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { sendCommand } from "../src/imessage/send"
import { serveCommand } from "../src/imessage/serve"

describe("stdout JSONL is optional (default on)", () => {
  it("serve defaults stdout=true and accepts --no-stdout", () => {
    let seen: boolean | null = null
    const cmd = serveCommand({ runServe: (opts) => (seen = opts.stdout) })
    cmd.exitOverride()
    cmd.parse([], { from: "user" })
    expect(seen).toBe(true)

    let seen2: boolean | null = null
    const cmd2 = serveCommand({ runServe: (opts) => (seen2 = opts.stdout) })
    cmd2.exitOverride()
    cmd2.parse(["--no-stdout"], { from: "user" })
    expect(seen2).toBe(false)
  })

  it("send defaults stdout=true and accepts --no-stdout", async () => {
    let seen: boolean | null = null
    const cmd = sendCommand({
      runSend: async (opts) => {
        seen = opts.stdout
      }
    })
    cmd.exitOverride()
    await cmd.parseAsync(["--to", "+14155551212", "--text", "hi"], { from: "user" })
    expect(seen).toBe(true)

    let seen2: boolean | null = null
    const cmd2 = sendCommand({
      runSend: async (opts) => {
        seen2 = opts.stdout
      }
    })
    cmd2.exitOverride()
    await cmd2.parseAsync(["--to", "+14155551212", "--text", "hi", "--no-stdout"], { from: "user" })
    expect(seen2).toBe(false)
  })
})
