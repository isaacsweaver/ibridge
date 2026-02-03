import { rm } from "node:fs/promises"
import path from "node:path"

import { glob } from "glob"

type CleanResult = {
  deleted: number
}

export async function listAppleDoubleAndDsStore(repoRoot: string): Promise<string[]> {
  const exclude = [
    "node_modules/**",
    ".git/**"
  ]

  const matches: string[] = []
  for (const pattern of ["._*", "**/._*", ".DS_Store", "**/.DS_Store"]) {
    matches.push(
      ...(await glob(pattern, {
        cwd: repoRoot,
        ignore: exclude,
        dot: true,
        nodir: true,
        absolute: true
      }))
    )
  }

  return Array.from(new Set(matches.map((p) => path.resolve(p)))).sort()
}

export async function cleanAppleDoubleAndDsStore(repoRoot: string): Promise<CleanResult> {
  const files = await listAppleDoubleAndDsStore(repoRoot)
  let deleted = 0

  for (const filePath of files) {
    try {
      await rm(filePath, { force: false })
      deleted += 1
    } catch (err) {
      if (err && typeof err === "object" && "code" in err) {
        const code = (err as { code?: unknown }).code
        if (code === "ENOENT") continue
      }
      throw err
    }
  }

  return { deleted }
}

async function main(): Promise<void> {
  const repoRoot = process.cwd()
  const { deleted } = await cleanAppleDoubleAndDsStore(repoRoot)
  if (deleted > 0) {
    process.stderr.write(`clean: removed ${deleted} AppleDouble/.DS_Store artifact(s)\n`)
  }
}

void main()
