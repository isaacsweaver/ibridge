import fs from "node:fs"

function errnoCodeOrUndefined(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined
  if (!("code" in err)) return undefined
  const code = (err as { code?: unknown }).code
  return typeof code === "string" ? code : undefined
}

function fsConstantOrZero(name: string): number {
  const constants = fs.constants as unknown as Record<string, unknown>
  const v = constants[name]
  return typeof v === "number" ? v : 0
}

function isIgnorableChmodError(err: unknown): boolean {
  const code = errnoCodeOrUndefined(err)
  return code === "EPERM" || code === "EACCES" || code === "ENOSYS" || code === "EINVAL"
}

function allowInsecurePerms(): boolean {
  const v = process.env.IBRIDGE_ALLOW_INSECURE_PERMS
  if (v === undefined) return false
  const s = v.trim().toLowerCase()
  return s === "1" || s === "true" || s === "yes" || s === "on"
}

let didWarnInsecurePerms = false
function warnInsecurePermsOnce(): void {
  if (didWarnInsecurePerms) return
  if (process.platform === "win32") return
  if (!allowInsecurePerms()) return
  didWarnInsecurePerms = true
  try {
    process.stderr.write(
      "private-fs: WARNING: IBRIDGE_ALLOW_INSECURE_PERMS=1 is set; private-fs may allow non-private file/dir permissions.\n"
    )
  } catch {
    // best-effort warning
  }
}

let didSetUmask = false
function ensureOwnerOnlyUmask(): void {
  if (didSetUmask) return
  didSetUmask = true
  if (process.platform === "win32") return
  try {
    process.umask(0o077)
  } catch {
    // ignore
  }
}

function formatModeOct(mode: number): string {
  return (mode & 0o777).toString(8).padStart(3, "0")
}

function throwInsecurePerms(kind: "file" | "dir", p: string, actualMode: number): never {
  const hint = allowInsecurePerms() ? "" : " (set IBRIDGE_ALLOW_INSECURE_PERMS=1 to override)"
  throw new Error(`refusing to use non-private ${kind} permissions for ${p} (mode ${formatModeOct(actualMode)})${hint}`)
}

export type EnsurePrivateDirOpts = { recursive?: boolean }

export function ensurePrivateDir(dirPath: string, mode: number = 0o700, opts: EnsurePrivateDirOpts = {}): void {
  warnInsecurePermsOnce()
  ensureOwnerOnlyUmask()
  const recursive = opts.recursive ?? true
  if (recursive) {
    fs.mkdirSync(dirPath, { recursive: true })
  } else {
    if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: false })
  }

  // Best-effort: on some filesystems/platforms chmod may be unsupported.
  if (process.platform === "win32") return

  const lst = fs.lstatSync(dirPath)
  if (lst.isSymbolicLink()) {
    throw new Error(`refusing to use symlink as directory: ${dirPath}`)
  }
  if (!lst.isDirectory()) {
    throw new Error(`refusing to use non-directory path as directory: ${dirPath}`)
  }

  try {
    fs.chmodSync(dirPath, mode)
  } catch (err) {
    if (!isIgnorableChmodError(err)) throw err
  }

  const actual = fs.statSync(dirPath).mode & 0o777
  if ((actual & 0o077) !== 0 || (actual & 0o700) !== 0o700) {
    if (allowInsecurePerms()) return
    throwInsecurePerms("dir", dirPath, actual)
  }
}

export function ensurePrivateFile(filePath: string, mode: number = 0o600): void {
  warnInsecurePermsOnce()
  if (process.platform === "win32") return

  ensureOwnerOnlyUmask()

  const O_NOFOLLOW = fsConstantOrZero("O_NOFOLLOW")
  const flags =
    fs.constants.O_CREAT |
    fs.constants.O_APPEND |
    fs.constants.O_WRONLY |
    O_NOFOLLOW

  let fd: number | null = null
  try {
    fd = fs.openSync(filePath, flags, mode)
  } catch (err) {
    const code = errnoCodeOrUndefined(err)
    if (code === "ELOOP") {
      throw new Error(`refusing to follow symlink for file: ${filePath}`)
    }
    throw err
  }

  try {
    const st0 = fs.fstatSync(fd)
    if (!st0.isFile()) {
      throw new Error(`refusing to use non-regular file: ${filePath}`)
    }

    try {
      fs.fchmodSync(fd, mode)
    } catch (err) {
      if (!isIgnorableChmodError(err)) throw err
    }

    const actual = fs.fstatSync(fd).mode & 0o777
    if ((actual & 0o077) !== 0) {
      if (allowInsecurePerms()) return
      throwInsecurePerms("file", filePath, actual)
    }
    if ((actual & 0o600) !== 0o600) {
      throw new Error(
        `refusing to use unreadable/unwritable file permissions for ${filePath} (mode ${formatModeOct(actual)})`
      )
    }
  } finally {
    try {
      fs.closeSync(fd)
    } catch {
      // ignore
    }
  }
}

export function openPrivateWriteStream(filePath: string, mode: number = 0o600): fs.WriteStream {
  warnInsecurePermsOnce()
  if (process.platform === "win32") {
    return fs.createWriteStream(filePath, { flags: "a", mode })
  }

  ensureOwnerOnlyUmask()

  const O_NOFOLLOW = fsConstantOrZero("O_NOFOLLOW")
  const flags =
    fs.constants.O_CREAT |
    fs.constants.O_APPEND |
    fs.constants.O_WRONLY |
    O_NOFOLLOW

  let fd: number | null = null
  try {
    fd = fs.openSync(filePath, flags, mode)
  } catch (err) {
    const code = errnoCodeOrUndefined(err)
    if (code === "ELOOP") {
      throw new Error(`refusing to follow symlink for file: ${filePath}`)
    }
    throw err
  }

  try {
    const st0 = fs.fstatSync(fd)
    if (!st0.isFile()) {
      throw new Error(`refusing to use non-regular file: ${filePath}`)
    }
    try {
      fs.fchmodSync(fd, mode)
    } catch (err) {
      if (!isIgnorableChmodError(err)) throw err
    }

    const actual = fs.fstatSync(fd).mode & 0o777
    if ((actual & 0o077) !== 0) {
      if (!allowInsecurePerms()) throwInsecurePerms("file", filePath, actual)
    }
    if ((actual & 0o600) !== 0o600) {
      throw new Error(
        `refusing to use unreadable/unwritable file permissions for ${filePath} (mode ${formatModeOct(actual)})`
      )
    }

    return fs.createWriteStream(filePath, { fd, autoClose: true })
  } catch (err) {
    try {
      fs.closeSync(fd)
    } catch {
      // ignore
    }
    throw err
  }
}
