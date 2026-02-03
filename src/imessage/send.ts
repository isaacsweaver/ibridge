import { Command } from "commander"
import { createLogger } from "./logging"
import { isStrictE164 } from "./phone"
import { sendIMessageOrThrow } from "./messages"
import { repoVarDir } from "./paths"
import type { IMessageEvent } from "./types"

import { IMessageBridgeSendError, createIMessageBridge } from "../library-api/imessageBridge"

export type SendCommandDeps = {
  runSend?: (opts: { to: string; text: string; stdout: boolean }) => Promise<void>
}

export function sendCommand(deps: SendCommandDeps = {}): Command {
  const cmd = new Command("send")
  cmd.description("Send an iMessage")

  cmd
    .requiredOption("--to <e164>")
    .requiredOption("--text <text>")

  cmd.option("--no-stdout", "Disable JSONL emission to stdout (still writes ./var/log/imessage.jsonl)")

  cmd.action((opts: { to: string; text: string; stdout: boolean }) => {
      const run = deps.runSend ?? runSend
      return Promise.resolve()
        .then(() => run({ to: opts.to, text: opts.text, stdout: opts.stdout }))
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err)
          process.stderr.write(msg.trimEnd() + "\n")
          process.exitCode = 1
        })
    })

  return cmd
}

async function runSend(opts: { to: string; text: string; stdout: boolean }): Promise<void> {
  if (process.platform !== "darwin") {
    throw new Error("imessage send requires macOS (darwin)")
  }

  if (!isStrictE164(opts.to)) {
    throw new Error("--to must be strict E.164 like +14155551212")
  }

  const logger = createLogger({ stdout: opts.stdout })
  const stateDir = repoVarDir()

  const transport = {
    logEvent: (evt: IMessageEvent) => {
      // send CLI should not emit daemon lifecycle events.
      if (evt.type === "service_started") return
      logger.logEvent(evt)
    }
  }

  let bridge: ReturnType<typeof createIMessageBridge> | null = null
  let sendErr: unknown = null

  try {
    bridge = createIMessageBridge({
      stateDir,
      scheduler: {
        // No background timers for one-shot send.
        setInterval: () => ({ clear: () => {} })
      },
      chatDb: {
        getMaxRowId: () => 0,
        readSinceRowId: () => [],
        close: () => {}
      },
      transports: [transport],
      formatError: (err) => {
        return err instanceof Error ? err.message : String(err)
      },
      messagesSender: async (to, text) => {
        try {
          sendIMessageOrThrow(to, text)
        } catch (err) {
          throw new IMessageBridgeSendError("SEND_FAILED", err instanceof Error ? err.message : String(err))
        }
      }
    })

    await bridge.start()
    await bridge.send({ to: opts.to, text: opts.text })
  } catch (err) {
    sendErr = err
    throw err
  } finally {
    try {
      await bridge?.stop()
    } catch {
      // best-effort stop
    }
    try {
      await logger.close()
    } catch (closeErr) {
      if (sendErr === null) throw closeErr
    }
  }
}
