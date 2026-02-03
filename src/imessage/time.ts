const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1)

export function appleDateToUnixMs(appleDate: number): number {
  if (!Number.isFinite(appleDate) || appleDate <= 0) return 0

  if (appleDate > 1e15) {
    return APPLE_EPOCH_MS + Math.floor(appleDate / 1e6)
  }

  if (appleDate > 1e12) {
    return APPLE_EPOCH_MS + Math.floor(appleDate / 1e3)
  }

  return APPLE_EPOCH_MS + Math.floor(appleDate * 1000)
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function unixMsToIso(unixMs: number): string {
  if (!Number.isFinite(unixMs) || unixMs <= 0) return new Date(0).toISOString()
  return new Date(unixMs).toISOString()
}
