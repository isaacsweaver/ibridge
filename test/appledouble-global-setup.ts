import { cleanAppleDoubleAndDsStore, listAppleDoubleAndDsStore } from "../scripts/clean-appledouble"

export default async function appledoubleGlobalSetup(): Promise<() => Promise<void>> {
  const repoRoot = process.cwd()

  return async () => {
    await cleanAppleDoubleAndDsStore(repoRoot)

    const remaining = await listAppleDoubleAndDsStore(repoRoot)
    if (remaining.length > 0) {
      const sample = remaining.slice(0, 25).map((p) => p.replace(`${repoRoot}/`, ""))
      throw new Error(
        `AppleDouble/.DS_Store artifacts remain after cleanup (count=${remaining.length}):\n${sample.join("\n")}`
      )
    }
  }
}
