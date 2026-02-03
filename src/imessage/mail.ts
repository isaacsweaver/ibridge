import { appleScriptStringExpression, formatAutomationPermissionError, isOsaScriptDebugEnabled, runOsaScript } from "./osascript"

function looksLikeAutomationDenied(output: string): boolean {
  const s = output.toLowerCase()
  return (
    s.includes("not authorized to send apple events") ||
    s.includes("not authorised to send apple events") ||
    s.includes("automation") ||
    s.includes("apple events") ||
    s.includes("-1743") ||
    s.includes("appleevent")
  )
}

export function checkMailAutomationOrThrow(): void {
  const res = runOsaScript('tell application "Mail" to get version')
  if (!res.ok) {
    throw formatAutomationPermissionError("Mail", res.stderr.trim() || res.stdout.trim())
  }
}

export function sendMailOrThrow(toEmail: string, subject: string, body: string): void {
  const script = [
    'tell application "Mail"',
    `set newMessage to make new outgoing message with properties {subject:${appleScriptStringExpression(subject)}, content:${appleScriptStringExpression(body)}}`,
    "tell newMessage",
    `make new to recipient at end of to recipients with properties {address:${appleScriptStringExpression(toEmail)}}`,
    "send",
    "end tell",
    "end tell"
  ].join("\n")

  const res = runOsaScript(script)
  if (!res.ok) {
    const includeRaw = isOsaScriptDebugEnabled()
    const stdout = res.stdout.trimEnd()
    const stderr = res.stderr.trimEnd()
    const combined = `${stdout}\n${stderr}`
    const hint = looksLikeAutomationDenied(combined)
      ? [
          "If you see Automation/Apple events denied (for example: 'Not authorized to send Apple events'), grant Automation access:",
          "System Settings -> Privacy & Security -> Automation",
          "Then enable Mail for Terminal (or whichever app runs iBridge)."
        ].join("\n")
      : null

    const stdoutLine = includeRaw
      ? `stdout: ${stdout.length > 0 ? stdout : "(empty)"}`
      : `stdout: ${stdout.length > 0 ? "(redacted)" : "(empty)"}`
    const stderrLine = includeRaw
      ? `stderr: ${stderr.length > 0 ? stderr : "(empty)"}`
      : `stderr: ${stderr.length > 0 ? "(redacted)" : "(empty)"}`

    const debugLine = includeRaw
      ? "Debug: including raw osascript stdout/stderr (IBRIDGE_DEBUG_OSASCRIPT=1)."
      : "Debug: raw osascript stdout/stderr redacted by default; set IBRIDGE_DEBUG_OSASCRIPT=1 to include."

    const lines = [
      "Failed to send mail via Mail.app.",
      `osascript status: ${res.status === null ? "(null)" : String(res.status)}`,
      debugLine,
      stdoutLine,
      stderrLine
    ]
    if (hint) lines.push(hint)
    throw new Error(lines.join("\n"))
  }
}
