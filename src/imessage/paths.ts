import path from "node:path"
import fs from "node:fs"

function isContainedPath(rootDir: string, candidatePath: string): boolean {
  const root = path.resolve(rootDir)
  const candidate = path.resolve(candidatePath)
  const rel = path.relative(root, candidate)
  if (rel === "") return true
  if (rel === "..") return false
  if (rel.startsWith(`..${path.sep}`)) return false
  return !path.isAbsolute(rel)
}

function resolveStateDir(): string {
  const resolved = path.resolve(path.join(process.cwd(), "var"))

  // Avoid surprising writes to system locations when the process is started from a system directory.
  if (resolved === path.resolve("/")) {
    throw new Error(
      [
        `Refusing to use system directory as state dir: ${resolved}`,
        "Run iBridge from your project directory (so state lands in ./var)."
      ].join("\n")
    )
  }

  const forbiddenRoots = ["/var", "/tmp", "/private/var", "/private/tmp"]
  for (const root of forbiddenRoots) {
    if (isContainedPath(root, resolved)) {
      throw new Error(
        [
          `Refusing to use system directory as state dir: ${resolved}`,
          `Detected state dir under system root: ${path.resolve(root)}`,
          "Run iBridge from your project directory (so state lands in ./var)."
        ].join("\n")
      )
    }
  }

  // Best-effort early check: if parent exists but isn't writable, fail with a helpful message.
  const parent = path.dirname(resolved)
  if (fs.existsSync(parent)) {
    try {
      fs.accessSync(parent, fs.constants.W_OK)
    } catch {
      throw new Error(
        [
          `State dir is not writable: ${resolved}`,
          `Parent is not writable: ${parent}`,
          "Run iBridge from a writable working directory."
        ].join("\n")
      )
    }
  }

  return resolved
}

export function repoVarDir(): string {
  return resolveStateDir()
}

export function repoVarLogFile(): string {
  return path.join(repoVarDir(), "log", "imessage.jsonl")
}

export function repoVarDbFile(): string {
  return path.join(repoVarDir(), "db", "ibridge.sqlite")
}

export function macMessagesChatDbPath(homeDir: string): string {
  return path.join(homeDir, "Library", "Messages", "chat.db")
}
