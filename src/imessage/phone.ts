export function isStrictE164(phone: string): boolean {
  return /^\+\d{8,15}$/.test(phone)
}

export function normalizeStrictE164OrNull(handle: string | null): string | null {
  if (handle === null) return null
  const trimmed = handle.trim()
  if (!isStrictE164(trimmed)) return null
  return trimmed
}
