export type ResendCooldownTrackerOpts = {
  evictAfterMs?: number
  cleanupIntervalMs?: number
  maxEntries?: number
}

type Entry = { lastAttemptMs: number }

export class ResendCooldownTracker {
  private readonly map = new Map<string, Entry>()
  private readonly evictAfterMs: number
  private readonly cleanupIntervalMs: number
  private readonly maxEntries: number
  private lastCleanupAtMs = 0

  constructor(opts: ResendCooldownTrackerOpts = {}) {
    this.evictAfterMs = opts.evictAfterMs ?? 10 * 60 * 1000
    this.cleanupIntervalMs = opts.cleanupIntervalMs ?? 60 * 1000
    this.maxEntries = opts.maxEntries ?? 10_000
  }

  size(): number {
    return this.map.size
  }

  getLastAttemptMs(key: string, nowMs?: number): number | null {
    if (nowMs !== undefined) this.cleanupIfDue(nowMs)
    const v = this.map.get(key)
    return v ? v.lastAttemptMs : null
  }

  markAttempt(key: string, nowMs: number): void {
    this.cleanupIfDue(nowMs)

    // Keep insertion order as oldest->newest, updating existing keys.
    if (this.map.has(key)) this.map.delete(key)
    this.map.set(key, { lastAttemptMs: nowMs })

    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value as string | undefined
      if (oldestKey === undefined) break
      this.map.delete(oldestKey)
    }
  }

  clear(key: string): void {
    this.map.delete(key)
  }

  private cleanupIfDue(nowMs: number): void {
    const due = this.cleanupIntervalMs === 0 || nowMs - this.lastCleanupAtMs >= this.cleanupIntervalMs
    if (!due) return
    this.lastCleanupAtMs = nowMs

    const cutoff = nowMs - this.evictAfterMs
    for (const [k, v] of this.map) {
      if (v.lastAttemptMs <= cutoff) this.map.delete(k)
    }
  }
}
