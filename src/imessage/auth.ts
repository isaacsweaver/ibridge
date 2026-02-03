import crypto from "node:crypto"

const CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"

export function generateAuthCode(): string {
  let out = ""
  for (let i = 0; i < 6; i += 1) {
    const idx = crypto.randomInt(0, CODE_ALPHABET.length)
    out += CODE_ALPHABET[idx]
  }
  return out
}

export function parseAuthCodeOrNull(text: string): string | null {
  const trimmed = text.trim()
  const normalized = trimmed.toUpperCase()
  if (!/^[A-Z0-9]{6}$/.test(normalized)) return null
  return normalized
}

export type HashedCode = {
  saltHex: string
  hashHex: string
}

const SCRYPT_PREFIX = "scrypt"
const DEFAULT_SCRYPT_PARAMS = {
  N: 16384,
  r: 8,
  p: 1,
  dkLen: 32
} as const

const MIN_SALT_BYTES = 16

function isHex(s: string): boolean {
  return /^[0-9a-f]+$/i.test(s)
}

function decodeHexOrNull(hex: string): Buffer | null {
  if (hex.length === 0) return Buffer.alloc(0)
  if (hex.length % 2 !== 0) return null
  if (!isHex(hex)) return null
  return Buffer.from(hex, "hex")
}

function legacySha256(code: string, salt: Buffer): Buffer {
  return crypto.createHash("sha256").update(salt).update(code, "utf8").digest()
}

function formatScryptHash(hashHex: string, params: { N: number; r: number; p: number; dkLen: number }): string {
  return `${SCRYPT_PREFIX}$${params.N}$${params.r}$${params.p}$${params.dkLen}$${hashHex}`
}

function parseScryptHash(stored: string):
  | { params: { N: number; r: number; p: number; dkLen: number }; hashHex: string }
  | null {
  const m = stored.match(/^scrypt\$(\d+)\$(\d+)\$(\d+)\$(\d+)\$([0-9a-f]+)$/i)
  if (!m) return null

  const N = Number(m[1])
  const r = Number(m[2])
  const p = Number(m[3])
  const dkLen = Number(m[4])
  const hashHex = m[5]

  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || !Number.isInteger(dkLen)) return null
  if (N < 2 || r < 1 || p < 1 || dkLen < 16) return null

  // Hard caps to avoid untrusted DB rows causing excessive work/memory.
  if (N > 1 << 18) return null
  if (r > 32) return null
  if (p > 8) return null
  if (dkLen > 64) return null

  // scrypt N must be power of two.
  if ((N & (N - 1)) !== 0) return null

  if (!isHex(hashHex) || hashHex.length % 2 !== 0) return null

  return { params: { N, r, p, dkLen }, hashHex }
}

export function hashAuthCode(code: string, saltHex?: string): HashedCode {
  const salt =
    saltHex !== undefined
      ? (() => {
          const decoded = decodeHexOrNull(saltHex)
          if (decoded === null) throw new Error("hashAuthCode: invalid salt hex")
          return decoded
        })()
      : crypto.randomBytes(16)

  const derived = crypto.scryptSync(code, salt, DEFAULT_SCRYPT_PARAMS.dkLen, {
    N: DEFAULT_SCRYPT_PARAMS.N,
    r: DEFAULT_SCRYPT_PARAMS.r,
    p: DEFAULT_SCRYPT_PARAMS.p,
    maxmem: 64 * 1024 * 1024
  })

  const hashHex = formatScryptHash(derived.toString("hex"), {
    N: DEFAULT_SCRYPT_PARAMS.N,
    r: DEFAULT_SCRYPT_PARAMS.r,
    p: DEFAULT_SCRYPT_PARAMS.p,
    dkLen: DEFAULT_SCRYPT_PARAMS.dkLen
  })

  return { saltHex: salt.toString("hex"), hashHex }
}

export function verifyAuthCode(code: string, hashed: HashedCode): boolean {
  try {
    const salt = decodeHexOrNull(hashed.saltHex)
    if (salt === null) return false
    if (salt.length < MIN_SALT_BYTES) return false

    const parsed = parseScryptHash(hashed.hashHex)
    if (parsed !== null) {
      const expected = crypto.scryptSync(code, salt, parsed.params.dkLen, {
        N: parsed.params.N,
        r: parsed.params.r,
        p: parsed.params.p,
        maxmem: 64 * 1024 * 1024
      })

      const actual = decodeHexOrNull(parsed.hashHex)
      if (actual === null) return false
      if (actual.length !== expected.length) return false
      return crypto.timingSafeEqual(expected, actual)
    }

    // Backwards-compatible: bare hex means legacy sha256(salt || code).
    if (isHex(hashed.hashHex) && hashed.hashHex.length === 64) {
      const expected = legacySha256(code, salt)
      const actual = decodeHexOrNull(hashed.hashHex)
      if (actual === null) return false
      if (actual.length !== expected.length) return false
      return crypto.timingSafeEqual(expected, actual)
    }

    return false
  } catch {
    return false
  }
}
