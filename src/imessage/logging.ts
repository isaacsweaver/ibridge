import fs from "node:fs"
import path from "node:path"
import { IMessageEvent } from "./types"
import { repoVarLogFile } from "./paths"
import { ensurePrivateDir, openPrivateWriteStream } from "./private-fs"

function openLogFile(logFilePath: string): fs.WriteStream {
  const dir = path.dirname(logFilePath)
  ensurePrivateDir(dir, 0o700)
  return openPrivateWriteStream(logFilePath, 0o600)
}

export type Logger = {
  logEvent: (evt: IMessageEvent) => void
  close: () => Promise<void>
}

let didWarnStdoutPii = false

let stdoutWriteEnabled = true
const kStdoutErrorHandlerAttached = Symbol.for("ibridge.imessage.stdoutErrorHandlerAttached")
const kStderrErrorHandlerAttached = Symbol.for("ibridge.imessage.stderrErrorHandlerAttached")

type SymbolFlagged = { [k: symbol]: boolean | undefined }

function isEpipeError(err: unknown): boolean {
  if (err && typeof err === "object" && "code" in err) {
    const code = (err as { code?: unknown }).code
    if (code === "EPIPE") return true
  }
  if (err instanceof Error && err.message.includes("EPIPE")) return true
  return false
}

function ensureStdoutErrorHandler(): void {
  const s = process.stdout as unknown as SymbolFlagged
  if (s[kStdoutErrorHandlerAttached]) return
  s[kStdoutErrorHandlerAttached] = true
  process.stdout.on("error", (err) => {
    if (isEpipeError(err)) stdoutWriteEnabled = false
  })
}

function ensureStderrErrorHandler(): void {
  const s = process.stderr as unknown as SymbolFlagged
  if (s[kStderrErrorHandlerAttached]) return
  s[kStderrErrorHandlerAttached] = true
  process.stderr.on("error", () => {
    // best-effort: do not crash on closed stderr
  })
}

function safeStderrWrite(msg: string): void {
  try {
    ensureStderrErrorHandler()
    process.stderr.write(msg)
  } catch {
    // best-effort warning
  }
}

function safeStdoutWrite(line: string): void {
  if (!stdoutWriteEnabled) return
  try {
    ensureStdoutErrorHandler()
    process.stdout.write(line)
  } catch (err) {
    if (isEpipeError(err)) stdoutWriteEnabled = false
  }
}

function warnStdoutPiiOnce(): void {
  if (didWarnStdoutPii) return
  didWarnStdoutPii = true
  safeStderrWrite(
    "imessage logger: WARNING: stdout JSON events include message bodies and phone numbers. Treat stdout capture as sensitive.\n"
  )
}

export function createLogger(opts?: { stdout?: boolean }): Logger {
  const logFile = repoVarLogFile()
  const stream = openLogFile(logFile)
  const emitStdout = opts?.stdout ?? true
  if (emitStdout) warnStdoutPiiOnce()

  let fileWriteEnabled = true
  let didReportStreamError = false
  let closePromise: Promise<void> | null = null

  const markStreamError = (err: unknown): void => {
    const e = err instanceof Error ? err : new Error(String(err))
    fileWriteEnabled = false
    if (didReportStreamError) return
    didReportStreamError = true
    safeStderrWrite(`imessage logger file stream error: ${e.message}\n`)
  }

  // Prevent unhandled stream error events from crashing the process.
  stream.on("error", (err) => {
    markStreamError(err)
  })

  function logEvent(evt: IMessageEvent): void {
    const line = JSON.stringify(evt) + "\n"
    if (emitStdout) safeStdoutWrite(line)
    if (!fileWriteEnabled) return
    try {
      stream.write(line, (err) => {
        if (err) markStreamError(err)
      })
    } catch (err) {
      markStreamError(err)
    }
  }

  function close(): Promise<void> {
    if (closePromise !== null) return closePromise

    closePromise = new Promise((resolve) => {
      if (!fileWriteEnabled) {
        try {
          stream.destroy()
        } catch {
          // best-effort close
        }
        resolve()
        return
      }

      let settled = false
      function settle(): void {
        if (settled) return
        settled = true
        stream.removeListener("close", onClose)
        stream.removeListener("finish", onFinish)
        stream.removeListener("error", onError)
        resolve()
      }

      function onClose(): void {
        settle()
      }

      function onFinish(): void {
        settle()
      }

      function onError(err: unknown): void {
        markStreamError(err)
        settle()
      }

      stream.once("close", onClose)
      stream.once("finish", onFinish)
      stream.once("error", onError)

      try {
        stream.end(() => settle())
      } catch (err) {
        markStreamError(err)
        settle()
      }
    })

    return closePromise
  }

  return { logEvent, close }
}
