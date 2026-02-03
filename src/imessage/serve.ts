import { Command } from "commander"
import os from "node:os"
import type { Logger } from "./logging"
import { createLogger } from "./logging"
import { nowIso } from "./time"
import { checkMailAutomationOrThrow } from "./mail"
import { checkMessagesAutomationOrThrow } from "./messages"
import { macMessagesChatDbPath, repoVarDir } from "./paths"
import { openChatDbOrThrow } from "./chatdb"
import type { IBridgeDb } from "./db"
import { sendMailOrThrow } from "./mail"
import { sendIMessageOrThrow } from "./messages"
import { ResendCooldownTracker } from "./resendCooldown"
import type { IMessageEngineInternalError } from "../library-api/imessageEngine"
import { createIMessageBridge } from "../library-api/imessageBridge"
import { maybeIssueAndEmailNewCode as maybeIssueAndEmailNewCodeCore } from "./messageHandling"

// Cooldown is persisted in SQLite (auth_email_attempts) so it is strict across restarts;
// keep an in-memory tracker too to reduce DB churn within one process.
const lastAuthCodeEmailAttemptAtMsByPhone = new ResendCooldownTracker()

export type ServeCommandDeps = {
  runServe?: (opts: { stdout: boolean; debugErrors: boolean }) => void
}

export function serveCommand(deps: ServeCommandDeps = {}): Command {
  const cmd = new Command("serve")
  cmd.description("Run the iMessage daemon")

  cmd.option("--no-stdout", "Disable JSONL emission to stdout (still writes ./var/log/imessage.jsonl)")

  cmd.action((opts: { stdout: boolean }) => {
    const run = deps.runServe ?? runServe

    const onErr = (err: unknown): void => {
      const msg = err instanceof Error ? err.message : String(err)
      process.stderr.write(msg.trimEnd() + "\n")
      process.exitCode = 1
    }

    try {
      const maybePromise = run({ stdout: opts.stdout, debugErrors: defaultDebugErrorsEnabled() })
      void Promise.resolve(maybePromise).catch((err) => onErr(err))
    } catch (err) {
      onErr(err)
    }
  })
  return cmd
}

function defaultDebugErrorsEnabled(): boolean {
  const v = process.env.IBRIDGE_DEBUG_ERRORS
  if (v === undefined) return false
  const s = v.trim().toLowerCase()
  if (s === "1" || s === "true" || s === "yes" || s === "on") return true
  if (s === "0" || s === "false" || s === "no" || s === "off") return false
  return false
}

function errorCodeOrNull(err: unknown): string | null {
  if (!err || typeof err !== "object") return null
  if (!("code" in err)) return null
  const code = (err as { code?: unknown }).code
  if (typeof code === "string" && code.length > 0) return code
  if (typeof code === "number" && Number.isFinite(code)) return String(code)
  return null
}

function formatErrorPublic(err: unknown): string {
  if (err instanceof Error) {
    const code = errorCodeOrNull(err)
    const codePart = code ? ` code=${code}` : ""
    return `${err.name}${codePart} (redacted)`
  }

  const t = typeof err
  if (t === "string" || t === "number" || t === "boolean" || t === "bigint" || t === "symbol") {
    return `NonErrorThrown (${t})`
  }
  return "NonErrorThrown"
}

function formatErrorDebug(err: unknown): string {
  if (err instanceof Error) return err.message.length > 0 ? err.message : err.name
  return String(err)
}

function selectFormatError(debugErrors: boolean): (err: unknown) => string {
  return debugErrors ? formatErrorDebug : formatErrorPublic
}

function sanitizeLogValue(s: string, maxLen: number): string {
  const singleLine = s.replace(/[\r\n]+/g, " ").trim()
  if (singleLine.length <= maxLen) return singleLine
  return singleLine.slice(0, Math.max(0, maxLen - 3)) + "..."
}

function runServe(opts: { stdout: boolean; debugErrors: boolean }): void {
  if (process.platform !== "darwin") {
    throw new Error("imessage serve requires macOS (darwin)")
  }

  const home = os.homedir()
  if (home.length === 0) {
    throw new Error("Cannot determine home directory")
  }

  const chatDbPath = macMessagesChatDbPath(home)

  const stateDir = repoVarDir()

  const { chatDb, logger } = initServeOrThrow({ chatDbPath, stdout: opts.stdout })

  let shuttingDown = false

  // Explicitly drain the SDK AsyncIterable to prevent internal backpressure from stalling the daemon.
  const startDrain = (bridge: ReturnType<typeof createIMessageBridge>): void => {
    void (async () => {
      try {
        for await (const _evt of bridge.events()) {
          // Daemon output is handled via transports (logger); this consumer prevents queue buildup.
        }
      } catch {
        // best-effort containment
      }
    })()
  }

  let bridge: ReturnType<typeof createIMessageBridge> | null = null

  const shutdown = async (exitCode: number): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true

    const b = bridge
    try {
      await b?.stop()
    } catch {
      // best-effort stop
    }

    try {
      await logger.close()
    } finally {
      process.exit(exitCode)
    }
  }

  const onInternalError = (err: IMessageEngineInternalError): void => {
    if (!opts.debugErrors) {
      process.stderr.write(`Internal engine error: action=${err.action} code=${err.code}\n`)
      return
    }

    let details = ""
    const detailsObj = err.details ?? {}
    if (Object.keys(detailsObj).length > 0) {
      let detailsJson = ""
      try {
        detailsJson = JSON.stringify(detailsObj)
      } catch {
        detailsJson = "[unstringifiable]"
      }
      details = ` details=${sanitizeLogValue(detailsJson, 2048)}`
    }
    const safeMsg = sanitizeLogValue(err.message, 1024)
    process.stderr.write(`Internal engine error: action=${err.action} code=${err.code} message=${safeMsg}${details}\n`)
  }

  try {
    bridge = createIMessageBridge({
      stateDir,
      debugErrors: opts.debugErrors,
      chatDbPath,
      chatDb,
      transports: [
        {
          logEvent: (evt) => {
            logger.logEvent(evt)
          }
        }
      ],
      messagesSender: async (to, text) => {
        sendIMessageOrThrow(to, text)
      },
      mailSender: async (to, subject, body) => {
        sendMailOrThrow(to, subject, body)
      },
      onInternalError: async (err) => {
        onInternalError(err)
        await shutdown(1)
      }
    })
  } catch (err) {
    try {
      chatDb.close()
    } catch {
      // best-effort close
    }
    void logger.close().catch(() => {
      // best-effort close
    })
    throw err
  }

  startDrain(bridge)

  void bridge.start().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err)
    process.stderr.write(msg.trimEnd() + "\n")
    void shutdown(1)
  })

  process.on("SIGINT", () => {
    void shutdown(0)
  })

  process.on("SIGTERM", () => {
    void shutdown(0)
  })
}

function initServeOrThrow(opts: { chatDbPath: string; stdout: boolean }): { chatDb: ReturnType<typeof openChatDbOrThrow>; logger: Logger } {
  let chatDb: ReturnType<typeof openChatDbOrThrow> | undefined
  let logger: Logger | undefined

  try {
    checkMessagesAutomationOrThrow()
    checkMailAutomationOrThrow()
    chatDb = openChatDbOrThrow(opts.chatDbPath)
    logger = createLogger({ stdout: opts.stdout })
    return { chatDb, logger }
  } catch (err) {
    try {
      chatDb?.close()
    } catch {
      // best-effort close
    }
    if (logger !== undefined) {
      void logger.close().catch(() => {
        // best-effort close
      })
    }
    throw err
  }
}

export async function maybeIssueAndEmailNewCode(
  db: IBridgeDb,
  logger: Logger,
  phoneE164: string,
  nowMs: number
): Promise<void> {
  const formatError = selectFormatError(defaultDebugErrorsEnabled())
  await maybeIssueAndEmailNewCodeCore({
    db,
    nowMs: () => nowMs,
    nowIso,
    emit: (evt) => logger.logEvent(evt),
    sendIMessage: (to, text) => sendIMessageOrThrow(to, text),
    sendMail: (to, subject, body) => sendMailOrThrow(to, subject, body),
    resendCooldown: lastAuthCodeEmailAttemptAtMsByPhone,
    formatError
  }, phoneE164)
}
