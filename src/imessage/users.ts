import { Command } from "commander"
import { isStrictE164 } from "./phone"
import { repoVarDir } from "./paths"

import { createIMessageBridge } from "../library-api/imessageBridge"

function errnoCodeOrUndefined(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined
  if (!("code" in err)) return undefined
  const code = (err as { code?: unknown }).code
  return typeof code === "string" ? code : undefined
}

function writeStderrBestEffort(text: string): void {
  try {
    process.stderr.write(text)
  } catch {
    // best-effort warning
  }
}

function writeStdoutOrIgnoreEpipe(text: string): void {
  try {
    process.stdout.write(text)
  } catch (err) {
    if (errnoCodeOrUndefined(err) === "EPIPE") return
    throw err
  }
}

function writeCliError(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err)
  writeStderrBestEffort(msg.trimEnd() + "\n")
  process.exitCode = 1
}

async function withBridge<T>(fn: (bridge: ReturnType<typeof createIMessageBridge>) => T | Promise<T>): Promise<T> {
  const stateDir = repoVarDir()
  const bridge = createIMessageBridge({
    stateDir,
    // Avoid background timers for one-shot CLI operations.
    scheduler: {
      setInterval: () => ({ clear: () => {} })
    },
    chatDb: {
      getMaxRowId: () => 0,
      readSinceRowId: () => [],
      close: () => {}
    }
  })

  try {
    await bridge.start()
    return await fn(bridge)
  } finally {
    try {
      await bridge.stop()
    } catch {
      // Best-effort close for CLI paths.
    }
  }
}

async function runAction(fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn()
  } catch (err) {
    writeCliError(err)
  }
}

export function usersCommand(): Command {
  const cmd = new Command("users")
  cmd.description("Manage iMessage allowlist")

  cmd
    .command("add")
    .requiredOption("--phone <e164>")
    .requiredOption("--email <email>")
    .requiredOption("--name <displayName>")
    .action((opts: { phone: string; email: string; name: string }) => {
      return runAction(async () => {
        if (!isStrictE164(opts.phone)) {
          throw new Error("--phone must be strict E.164 like +14155551212")
        }

        await withBridge((bridge) => {
          bridge.users.add({ phoneE164: opts.phone, email: opts.email, displayName: opts.name })
        })
      })
    })

  cmd
    .command("remove")
    .requiredOption("--phone <e164>")
    .action((opts: { phone: string }) => {
      return runAction(async () => {
        if (!isStrictE164(opts.phone)) {
          throw new Error("--phone must be strict E.164 like +14155551212")
        }

        await withBridge((bridge) => {
          bridge.users.remove(opts.phone)
        })
      })
    })

  cmd
    .command("enable")
    .requiredOption("--phone <e164>")
    .action((opts: { phone: string }) => {
      return runAction(async () => {
        if (!isStrictE164(opts.phone)) {
          throw new Error("--phone must be strict E.164 like +14155551212")
        }

        await withBridge((bridge) => {
          bridge.users.enable(opts.phone)
        })
      })
    })

  cmd
    .command("disable")
    .requiredOption("--phone <e164>")
    .action((opts: { phone: string }) => {
      return runAction(async () => {
        if (!isStrictE164(opts.phone)) {
          throw new Error("--phone must be strict E.164 like +14155551212")
        }

        await withBridge((bridge) => {
          bridge.users.disable(opts.phone)
        })
      })
    })

  cmd.command("list").action(() => {
    return runAction(async () => {
      const rows = await withBridge((bridge) => {
        return bridge.users.list().map((u) => {
          return {
            phone_e164: u.phoneE164,
            email: u.email,
            display_name: u.displayName,
            enabled: u.enabled ? 1 : 0,
            created_at: u.createdAtMs,
            updated_at: u.updatedAtMs
          }
        })
      })

      writeStderrBestEffort("imessage users list: WARNING: output contains PII (phone/email).\n")
      writeStdoutOrIgnoreEpipe(JSON.stringify(rows, null, 2) + "\n")
    })
  })

  return cmd
}
