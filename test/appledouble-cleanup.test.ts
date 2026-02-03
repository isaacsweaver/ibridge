import crypto from "node:crypto"
import { access, mkdir, rm, writeFile } from "node:fs/promises"
import path from "node:path"

import { describe, expect, it } from "vitest"

import { cleanAppleDoubleAndDsStore } from "../scripts/clean-appledouble"

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch (err) {
    if (err && typeof err === "object" && "code" in err) {
      const code = (err as { code?: unknown }).code
      if (code === "ENOENT") return false
    }
    throw err
  }
}

describe("AppleDouble cleanup", () => {
  it("removes AppleDouble/.DS_Store under dist/tmp/var", async () => {
    const repoRoot = process.cwd()
    const id = crypto.randomUUID()

    const bases = ["dist", "tmp", "var"].map((dir) => path.join(repoRoot, dir, `vitest-appledouble-${id}`))
    const shouldDelete: string[] = []
    const shouldKeep: string[] = []

    try {
      for (const base of bases) {
        await mkdir(base, { recursive: true })

        const appleDouble = path.join(base, "._sentinel")
        const dsStore = path.join(base, ".DS_Store")
        const keep = path.join(base, "keep.txt")

        await writeFile(appleDouble, "x")
        await writeFile(dsStore, "x")
        await writeFile(keep, "x")

        shouldDelete.push(appleDouble, dsStore)
        shouldKeep.push(keep)
      }

      await cleanAppleDoubleAndDsStore(repoRoot)

      for (const filePath of shouldDelete) {
        expect(await fileExists(filePath)).toBe(false)
      }
      for (const filePath of shouldKeep) {
        expect(await fileExists(filePath)).toBe(true)
      }
    } finally {
      for (const base of bases) {
        await rm(base, { recursive: true, force: true })
      }
    }
  })
})
