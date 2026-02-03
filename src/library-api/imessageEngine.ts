import type { IMessageEvent } from "../imessage/types"

export type ChatDbMessage = {
  rowid: number
  guid: string | null
  text: string | null
  is_from_me: number
  handle: string | null
  unix_ms: number
}

export type ChatDbReader = {
  getMaxRowId: () => number
  readSinceRowId: (lastRowId: number, limit: number) => ChatDbMessage[]
  close: () => void
}

export type CursorStore = {
  get: (name: string) => string | undefined
  set: (name: string, value: string) => void
}

export type Clock = {
  nowMs: () => number
  nowIso: () => string
}

export type Scheduler = {
  setInterval: (fn: () => void, intervalMs: number) => { clear: () => void }
}

export type IMessageEngine = {
  start: () => Promise<void>
  stop: () => Promise<void>
  /** Run a single polling tick. Safe to call even if already in-flight. */
  tick: () => Promise<void>
}

export type IMessageEngineDeps = {
  cursorName: string
  pollIntervalMs: number
  pollLimit: number
  /** Maximum handler failures allowed for a single rowid before skipping it. Default: 10. */
  poisonMaxAttempts?: number
  /** Opt-in: include raw Error.message strings in emitted/internal error strings. Default: false. */
  debugErrors?: boolean
  /** Opt-in: custom error string formatter (overrides debugErrors default). */
  formatError?: (err: unknown) => string
  chatDb: ChatDbReader
  cursors: CursorStore
  clock: Clock
  scheduler: Scheduler
  emit: (evt: IMessageEvent) => void | Promise<void>
  /** Required: fatal internal failures are routed here (event sink, cursor persist, scheduler wiring). */
  onInternalError: (err: IMessageEngineInternalError) => void | Promise<void>
  serviceStartedEventData: Record<string, unknown>
  handleMessage: (msg: ChatDbMessage) => void | Promise<void>
}

type Blocked = { rowid: number; attemptCount: number; retryAtMs: number }

export type IMessageEngineInternalErrorAction = "emit" | "cursor_persist" | "scheduler_setInterval" | "scheduler_interval_tick"

export type IMessageEngineErrorCode = "ENGINE_STOPPED"

export class IMessageEngineError extends Error {
  readonly code: IMessageEngineErrorCode

  constructor(code: IMessageEngineErrorCode, message: string) {
    super(message)
    this.name = "IMessageEngineError"
    this.code = code

    // Ensure instanceof works reliably across runtimes/transpilation.
    Object.setPrototypeOf(this, new.target.prototype)
    const captureStackTrace = (Error as unknown as { captureStackTrace?: (target: object, constructorOpt?: Function) => void })
      .captureStackTrace
    if (typeof captureStackTrace === "function") captureStackTrace(this, IMessageEngineError)
  }
}

export class IMessageEngineInternalError extends Error {
  readonly code = "IMESSAGE_ENGINE_INTERNAL_ERROR" as const
  readonly action: IMessageEngineInternalErrorAction
  readonly at: string
  readonly details: Record<string, unknown>

  constructor(action: IMessageEngineInternalErrorAction, at: string, message: string, opts?: { details?: Record<string, unknown> }) {
    super(message)
    this.name = "IMessageEngineInternalError"
    this.action = action
    this.at = at
    this.details = opts?.details ?? {}

    Object.setPrototypeOf(this, new.target.prototype)
    const captureStackTrace = (Error as unknown as { captureStackTrace?: (target: object, constructorOpt?: Function) => void })
      .captureStackTrace
    if (typeof captureStackTrace === "function") captureStackTrace(this, IMessageEngineInternalError)
  }
}

function normalizeRowId(n: number): number {
  if (!Number.isFinite(n) || n < 0) return 0
  return n
}

function errorCodeOrNull(err: unknown): string | null {
  if (!err || typeof err !== "object") return null
  if (!("code" in err)) return null
  const code = (err as { code?: unknown }).code
  if (typeof code === "string" && code.length > 0) return code
  if (typeof code === "number" && Number.isFinite(code)) return String(code)
  return null
}

function formatErrorPublic(err: unknown): string {
  if (err instanceof IMessageEngineError) return `${err.name}(${err.code})`
  if (err instanceof IMessageEngineInternalError) return `${err.name}(${err.action})`

  if (err instanceof Error) {
    const code = errorCodeOrNull(err)
    const codePart = code ? ` code=${code}` : ""
    return `${err.name}${codePart} (redacted)`
  }

  const t = typeof err
  if (t === "string" || t === "number" || t === "boolean" || t === "bigint" || t === "symbol") {
    return `NonErrorThrown (${t})`
  }
  return "NonErrorThrown"
}

function formatErrorDebug(err: unknown): string {
  if (err instanceof Error) return err.message.length > 0 ? err.message : err.name
  return String(err)
}

export function createIMessageEngine(deps: IMessageEngineDeps): IMessageEngine {
  let started = false
  let stopped = false

  let terminalStopError: IMessageEngineError | null = null

  let starting: Promise<void> | null = null
  let stopping: Promise<void> | null = null

  let lastRowId = 0
  let blocked: Blocked | null = null
  let interval: { clear: () => void } | null = null

   // Interval callback may fire immediately; buffer until start finishes.
  let tickEnabled = false
  let tickPending = false

  const poisonMaxAttempts = deps.poisonMaxAttempts ?? 10
  if (!Number.isInteger(poisonMaxAttempts) || poisonMaxAttempts < 2) {
    throw new Error(`poisonMaxAttempts must be an integer >= 2 (got ${String(deps.poisonMaxAttempts)})`)
  }

  const formatError = deps.formatError ?? (deps.debugErrors ? formatErrorDebug : formatErrorPublic)

  let inFlight: Promise<void> | null = null
  let pending = false

  let fatalSignaled: IMessageEngineInternalError | null = null

  const clearIntervalNow = (): void => {
    if (interval === null) return
    try {
      interval.clear()
    } catch {
      // best-effort
    }
    interval = null
  }

  const throwIfStopped = (): void => {
    if (!stopped) return
    clearIntervalNow()
    tickEnabled = false
    tickPending = false
    throw terminalStopError ?? new IMessageEngineError("ENGINE_STOPPED", "IMessageEngine stopped")
  }

  const stopNow = (): void => {
    if (stopped) return
    stopped = true
    started = false
    tickEnabled = false

    if (terminalStopError === null) {
      terminalStopError = new IMessageEngineError("ENGINE_STOPPED", "IMessageEngine stopped")
    }

    clearIntervalNow()

    try {
      deps.chatDb.close()
    } catch {
      // best-effort close
    }
  }

  const signalFatal = async (
    action: IMessageEngineInternalErrorAction,
    cause: unknown,
    details: Record<string, unknown>
  ): Promise<IMessageEngineInternalError> => {
    if (fatalSignaled !== null) return fatalSignaled
    const err = new IMessageEngineInternalError(action, deps.clock.nowIso(), formatError(cause), { details })
    fatalSignaled = err

    try {
      await deps.onInternalError(err)
    } catch {
      // best-effort containment
    }

    stopNow()
    return err
  }

  const emitOrFatal = async (evt: IMessageEvent): Promise<void> => {
    try {
      await deps.emit(evt)
    } catch (err) {
      throw await signalFatal("emit", err, { event_type: evt.type })
    }
  }

  const emitReceiveError = async (
    err: unknown,
    opts: { action: string; msg?: ChatDbMessage; attemptCount?: number }
  ): Promise<void> => {
    await emitOrFatal({
      type: "receive_error",
      at: deps.clock.nowIso(),
      data: {
        action: opts.action,
        error: formatError(err),
        ...(typeof opts.attemptCount === "number" ? { attempt_count: opts.attemptCount } : {}),
        ...(opts.msg
          ? {
              message_rowid: opts.msg.rowid,
              message_guid: opts.msg.guid
            }
          : {})
      }
    })
  }

  const persistCursorOrFatal = async (rowid: number, reason: string): Promise<void> => {
    const next = normalizeRowId(rowid)
    try {
      deps.cursors.set(deps.cursorName, String(next))
    } catch (err) {
      throw await signalFatal("cursor_persist", err, { cursor_name: deps.cursorName, rowid: next, reason })
    }
    lastRowId = next
  }

  const tickInternal = async (): Promise<void> => {
    if (stopped) return
    if (!started) return

    try {
      const nowMs = deps.clock.nowMs()
      if (blocked !== null && nowMs < blocked.retryAtMs) return

      const rows = deps.chatDb.readSinceRowId(lastRowId, deps.pollLimit)
      if (rows.length === 0) return

      for (const msg of rows) {
        try {
          await deps.handleMessage(msg)
        } catch (err) {
          const prevAttempts = blocked !== null && blocked.rowid === msg.rowid ? blocked.attemptCount : 0
          const attemptCount = prevAttempts + 1

          if (attemptCount >= poisonMaxAttempts) {
            blocked = null
            await emitReceiveError(err, { action: "poison_skip", msg, attemptCount })
            await persistCursorOrFatal(msg.rowid, "poison_skip")
            continue
          }

          const exp = Math.min(attemptCount - 1, 6)
          const backoffMs = Math.min(60_000, 2_000 * 2 ** exp)
          blocked = { rowid: msg.rowid, attemptCount, retryAtMs: deps.clock.nowMs() + backoffMs }
          await emitReceiveError(err, { action: "handle_message", msg, attemptCount })
          return
        }

        await persistCursorOrFatal(msg.rowid, "processed")
        if (blocked !== null && blocked.rowid === msg.rowid) blocked = null
      }
    } catch (err) {
      if (err instanceof IMessageEngineInternalError) return
      try {
        await emitReceiveError(err, { action: "chatdb_read" })
      } catch (emitErr) {
        if (emitErr instanceof IMessageEngineInternalError) return
        throw emitErr
      }
      return
    }
  }

  const tick = async (): Promise<void> => {
    if (stopped) return

    const s = starting
    if (s !== null && !started) {
      try {
        await s
      } catch {
        return
      }
    }

    if (!tickEnabled) return
    if (!started) return

    pending = true
    if (inFlight === null) {
      inFlight = (async () => {
        while (pending && !stopped) {
          pending = false
          await tickInternal()
        }
      })().finally(() => {
        inFlight = null
      })
    }

    await inFlight
  }

  const start = (): Promise<void> => {
    if (fatalSignaled !== null) return Promise.reject(fatalSignaled)
    if (started) return Promise.resolve()
    if (starting !== null) return starting
    if (stopped) return Promise.reject(terminalStopError ?? new IMessageEngineError("ENGINE_STOPPED", "IMessageEngine stopped"))

    tickEnabled = false
    tickPending = false

    const cursor = deps.cursors.get(deps.cursorName)
    const initialRowId = cursor !== undefined ? normalizeRowId(Number(cursor)) : normalizeRowId(deps.chatDb.getMaxRowId())

    starting = (async () => {
      tickEnabled = false
      tickPending = false

      try {
        interval = deps.scheduler.setInterval(() => {
          if (stopped) return
          if (!tickEnabled) {
            tickPending = true
            return
          }
          void tick().catch((err) => {
            if (err instanceof IMessageEngineInternalError) return
            void signalFatal("scheduler_interval_tick", err, { source: "interval_tick" })
          })
        }, deps.pollIntervalMs)
      } catch (err) {
        throw await signalFatal("scheduler_setInterval", err, { interval_ms: deps.pollIntervalMs })
      }

      throwIfStopped()

      try {
        await deps.emit({
          type: "service_started",
          at: deps.clock.nowIso(),
          data: deps.serviceStartedEventData
        })
      } catch (err) {
        // Startup is restartable if the event sink is transiently unavailable.
        clearIntervalNow()
        tickEnabled = false
        tickPending = false
        throw err
      }

      throwIfStopped()

      if (cursor === undefined) {
        // Cursor persistence is intentionally after service_started: avoid persisting if start ultimately fails.
        try {
          deps.cursors.set(deps.cursorName, String(initialRowId))
        } catch (err) {
          throw await signalFatal("cursor_persist", err, { cursor_name: deps.cursorName, rowid: initialRowId, reason: "start_init" })
        }
      }

      throwIfStopped()

      lastRowId = initialRowId
      started = true
      tickEnabled = true
      if (tickPending) {
        tickPending = false
        void tick().catch(() => {
          // interval safety: fatal path already routes through onInternalError
        })
      }
    })().finally(() => {
      starting = null
    })

    return starting
  }

  const stop = async (): Promise<void> => {
    if (stopped) return
    if (stopping !== null) return stopping

    stopping = (async () => {
      stopNow()

      const s = starting
      if (s !== null) {
        try {
          await s
        } catch {
          // ignore start failure during stop
        }
      }

      try {
        if (inFlight !== null) await inFlight
      } catch {
        // best-effort containment
      }
    })().finally(() => {
      stopping = null
    })

    return stopping
  }

  return { start, stop, tick }
}
