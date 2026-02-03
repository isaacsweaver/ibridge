import type { ChildProcess } from "node:child_process"
import { spawn } from "node:child_process"

import { cleanAppleDoubleAndDsStore } from "./clean-appledouble"

function parseCommandOrThrow(argv: readonly string[]): { cmd: string; args: string[] } {
  const idx = argv.indexOf("--")
  if (idx < 0 || idx === argv.length - 1) {
    throw new Error("usage: tsx scripts/run-with-cleanup.ts -- <cmd> [args...]")
  }

  const rest = argv.slice(idx + 1)
  const [cmd, ...args] = rest
  if (typeof cmd !== "string" || cmd.length === 0) {
    throw new Error("usage: tsx scripts/run-with-cleanup.ts -- <cmd> [args...]")
  }

  return { cmd, args }
}

function exitCodeForSignal(signal: NodeJS.Signals): number {
  if (signal === "SIGINT") return 130
  if (signal === "SIGTERM") return 143
  return 1
}

async function main(): Promise<void> {
  const { cmd, args } = parseCommandOrThrow(process.argv)
  const repoRoot = process.cwd()

  let child: ChildProcess | undefined
  let cleanupChain: Promise<void> = Promise.resolve()
  const cleanup = async (): Promise<void> => {
    cleanupChain = cleanupChain.then(() => cleanAppleDoubleAndDsStore(repoRoot).then(() => undefined))
    await cleanupChain
  }

  const runWithChild = async (): Promise<number> => {
    return await new Promise((resolve) => {
      child = spawn(cmd, [...args], { stdio: "inherit" })
      child.on("error", () => resolve(1))
      child.on("exit", (code, signal) => {
        if (signal) return resolve(1)
        return resolve(typeof code === "number" ? code : 1)
      })
    })
  }

  const onSignal = (signal: NodeJS.Signals): void => {
    if (child && !child.killed) {
      try {
        child.kill(signal)
      } catch {
        // best effort
      }
    }

    void (async () => {
      try {
        await cleanup()
      } finally {
        process.exit(exitCodeForSignal(signal))
      }
    })()
  }

  process.once("SIGINT", () => onSignal("SIGINT"))
  process.once("SIGTERM", () => onSignal("SIGTERM"))

  let exitCode = 1
  try {
    await cleanup()
    exitCode = await runWithChild()
  } finally {
    await cleanup()
  }

  process.exitCode = exitCode
}

void main()
