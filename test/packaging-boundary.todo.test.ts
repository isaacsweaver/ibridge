import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"

import { afterAll, describe, expect, it } from "vitest"

let built = false
let packedTmpDir: string | null = null

function repoRoot(): string {
  return process.cwd()
}

function unwrapCjsNamespace(mod: unknown): unknown {
  if (!mod || typeof mod !== "object") return mod
  if (!("default" in mod)) return mod
  return (mod as { default: unknown }).default
}

function execOrThrow(cmd: string, args: readonly string[], opts: { cwd: string }): string {
  try {
    return execFileSync(cmd, [...args], { cwd: opts.cwd, stdio: "pipe", encoding: "utf8" })
  } catch (err) {
    const e = err as { stdout?: unknown; stderr?: unknown; message?: unknown }
    const msg = typeof e.message === "string" ? e.message : String(e.message ?? "")
    const stdout = typeof e.stdout === "string" ? e.stdout : String(e.stdout ?? "")
    const stderr = typeof e.stderr === "string" ? e.stderr : String(e.stderr ?? "")
    throw new Error([`${cmd} ${args.join(" ")} failed`, msg, stdout, stderr].filter((s) => s.trim().length > 0).join("\n\n"))
  }
}

function ensureBuilt(): void {
  if (built) return
  execFileSync("yarn", ["build"], { cwd: repoRoot(), stdio: "inherit" })
  built = true
}

function ensurePacked(): {
  tgzPath: string
  files: readonly string[]
  extractedPackageDir: string
} {
  if (packedTmpDir !== null) {
    const tgzPath = path.resolve(packedTmpDir, "ibridge.tgz")
    const files = execOrThrow("tar", ["-tf", tgzPath], { cwd: repoRoot() })
      .split("\n")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
    return {
      tgzPath,
      files,
      extractedPackageDir: path.resolve(packedTmpDir, "extract", "package")
    }
  }

  packedTmpDir = path.resolve(`${repoRoot()}/tmp/vitest-la017-pack-${Math.random().toString(16).slice(2)}`)
  fs.mkdirSync(packedTmpDir, { recursive: true })

  const tgzPath = path.resolve(packedTmpDir, "ibridge.tgz")
  execOrThrow("yarn", ["pack", "--out", tgzPath], { cwd: repoRoot() })

  const files = execOrThrow("tar", ["-tf", tgzPath], { cwd: repoRoot() })
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  const extractDir = path.resolve(packedTmpDir, "extract")
  fs.mkdirSync(extractDir, { recursive: true })
  execOrThrow("tar", ["-xzf", tgzPath, "-C", extractDir], { cwd: repoRoot() })

  return {
    tgzPath,
    files,
    extractedPackageDir: path.resolve(extractDir, "package")
  }
}

afterAll(() => {
  if (packedTmpDir === null) return
  try {
    fs.rmSync(packedTmpDir, { recursive: true, force: true })
  } catch {
    // best-effort cleanup
  }
})

describe("packaging boundary (LA-017)", () => {
  it("exports ibridge/imessage at runtime (require + import)", async () => {
    ensureBuilt()

    const req = createRequire(import.meta.url)
    const mod = req("ibridge/imessage")

    expect(mod).toBeTruthy()
    expect(typeof mod.createIMessageBridge).toBe("function")

    const imported = (await import("ibridge/imessage")) as unknown
    const api = unwrapCjsNamespace(imported)
    const create = (api as { createIMessageBridge?: unknown }).createIMessageBridge
    expect(typeof create).toBe("function")
  })

  it("emits .d.ts and resolves types for ibridge/imessage", () => {
    ensureBuilt()

    expect(fs.existsSync(path.resolve(repoRoot(), "dist/imessage.js"))).toBe(true)
    expect(fs.existsSync(path.resolve(repoRoot(), "dist/imessage.d.ts"))).toBe(true)

    const tmpDir = path.resolve(
      `${repoRoot()}/tmp/vitest-la016-types-${Math.random().toString(16).slice(2)}`
    )
    const tmpNodeModules = path.resolve(tmpDir, "node_modules")
    fs.mkdirSync(tmpNodeModules, { recursive: true })
    fs.symlinkSync(repoRoot(), path.resolve(tmpNodeModules, "ibridge"), "dir")

    const entry = path.resolve(tmpDir, "index.ts")
    fs.writeFileSync(
      entry,
      [
        "import { createIMessageBridge, type IMessageBridgeConfig } from 'ibridge/imessage'",
        "const cfg: IMessageBridgeConfig = { stateDir: '/abs' }",
        "void createIMessageBridge(cfg)",
        "",
      ].join("\n"),
      "utf8"
    )

    const tsconfigPath = path.resolve(tmpDir, "tsconfig.json")
    fs.writeFileSync(
      tsconfigPath,
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "CommonJS",
            strict: true,
            skipLibCheck: false,
          },
          include: ["index.ts"],
        },
        null,
        2
      ) + "\n",
      "utf8"
    )

    const tscBin = path.resolve(repoRoot(), "node_modules/.bin/tsc")

    try {
      execFileSync(tscBin, ["-p", tsconfigPath, "--noEmit", "--pretty", "false"], {
        cwd: tmpDir,
        stdio: "pipe",
      })
    } catch (err) {
      const e = err as { stdout?: unknown; stderr?: unknown }
      const stdout = typeof e.stdout === "string" ? e.stdout : String(e.stdout ?? "")
      const stderr = typeof e.stderr === "string" ? e.stderr : String(e.stderr ?? "")
      throw new Error(["tsc failed", stdout, stderr].filter((s) => s.trim().length > 0).join("\n\n"))
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      } catch {
        // best-effort cleanup
      }
    }
  })

  it("packed artifact includes dist outputs and resolves at runtime", () => {
    const packed = ensurePacked()

    expect(packed.files.includes("package/dist/imessage.js")).toBe(true)
    expect(packed.files.includes("package/dist/imessage.d.ts")).toBe(true)

    const runtimeDir = path.resolve(packedTmpDir as string, "runtime")
    const runtimeNodeModules = path.resolve(runtimeDir, "node_modules")
    fs.mkdirSync(runtimeNodeModules, { recursive: true })

    const installedPkgDir = path.resolve(runtimeNodeModules, "ibridge")
    try {
      fs.rmSync(installedPkgDir, { recursive: true, force: true })
    } catch {
      // best-effort
    }
    fs.symlinkSync(packed.extractedPackageDir, installedPkgDir, "dir")

    execOrThrow(
      process.execPath,
      [
        "-e",
        [
          "const m = require('ibridge/imessage')",
          "if (typeof m.createIMessageBridge !== 'function') throw new Error('missing createIMessageBridge')"
        ].join("; ")
      ],
      { cwd: runtimeDir }
    )

    execOrThrow(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          "const ns = await import('ibridge/imessage')",
          "const m = (ns && typeof ns === 'object' && 'default' in ns) ? ns.default : ns",
          "if (!m || typeof m.createIMessageBridge !== 'function') throw new Error('missing createIMessageBridge')"
        ].join("; ")
      ],
      { cwd: runtimeDir }
    )
  })
})
