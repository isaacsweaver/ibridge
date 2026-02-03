import { spawnSync } from "node:child_process"

export type OsaResult = {
  ok: boolean
  stdout: string
  stderr: string
  status: number | null
}

export type RunOsaScriptOptions = {
  timeoutMs?: number
  spawnSync?: typeof spawnSync
}

export function isOsaScriptDebugEnabled(): boolean {
  return process.env.IBRIDGE_DEBUG_OSASCRIPT === "1"
}

export function appleScriptStringExpression(value: string): string {
  if (value.length === 0) return '""'

  const parts: string[] = []
  let buf = ""

  function flushBuf(): void {
    if (buf.length === 0) return
    parts.push(`"${buf}"`)
    buf = ""
  }

  for (const ch of value) {
    if (ch === "\u2028" || ch === "\u2029") {
      flushBuf()
      const code = ch.codePointAt(0)
      if (code === undefined) throw new Error("unreachable: missing code point")
      parts.push(`character id ${code}`)
      continue
    }

    if (ch === '"') {
      flushBuf()
      parts.push("quote")
      continue
    }

    if (ch === "\\") {
      flushBuf()
      parts.push("ASCII character 92")
      continue
    }

    if (ch === "\n") {
      flushBuf()
      parts.push("linefeed")
      continue
    }

    if (ch === "\r") {
      flushBuf()
      parts.push("return")
      continue
    }

    const code = ch.codePointAt(0)
    if (code !== undefined && ((code >= 0 && code < 32) || code === 127)) {
      flushBuf()
      parts.push(`ASCII character ${code}`)
      continue
    }

    buf += ch
  }

  flushBuf()

  if (parts.length === 0) return '""'
  if (parts.length === 1) return parts[0]
  return `(${parts.join(" & ")})`
}

export function formatAutomationPermissionError(appName: "Messages" | "Mail", underlying: string): Error {
  const detail = underlying.trim()
  const includeUnderlying = isOsaScriptDebugEnabled()

  const underlyingLine = includeUnderlying
    ? `Underlying: ${detail.length > 0 ? detail : "(no details)"}`
    : "Underlying: (redacted; set IBRIDGE_DEBUG_OSASCRIPT=1 to include)"
  const lines = [
    `${appName}.app Automation permission required.`,
    `Grant Automation access so your terminal/daemon can control ${appName}.app:`,
    `System Settings -> Privacy & Security -> Automation`,
    `Then enable ${appName} for Terminal (or whichever app runs iBridge).`,
    underlyingLine
  ]
  return new Error(lines.join("\n"))
}

export function runOsaScript(script: string, opts: RunOsaScriptOptions = {}): OsaResult {
  const timeoutMs = opts.timeoutMs ?? 15_000
  const spawn = opts.spawnSync ?? spawnSync

  const res = spawn("/usr/bin/osascript", ["-"], {
    input: script,
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL"
  })

  const stdout = (res.stdout ?? "").toString()
  const baseStderr = (res.stderr ?? "").toString()

  let stderr = baseStderr
  if (res.error !== undefined) {
    const e = res.error as Error & { code?: unknown }
    const code = typeof e.code === "string" ? e.code : undefined
    const label = code ? `osascript error (${code})` : "osascript error"
    const timeoutHint = code === "ETIMEDOUT" ? ` (timeout ${timeoutMs}ms)` : ""
    const detail = `${label}: ${e.message}${timeoutHint}`
    stderr = stderr.length > 0 ? `${stderr.trimEnd()}\n${detail}` : detail
  }

  return {
    ok: res.status === 0,
    stdout,
    stderr,
    status: res.status
  }
}
