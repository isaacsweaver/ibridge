import { randomBytes } from "node:crypto"
import path from "node:path"

import type { IMessageEvent } from "../imessage/types"
import { parseAuthCodeOrNull } from "../imessage/auth"
import { isStrictE164 } from "../imessage/phone"
import { ResendCooldownTracker } from "../imessage/resendCooldown"
import { handleChatDbMessage } from "../imessage/messageHandling"

import { EventBus } from "./eventBus"
import {
  IMessageBridgeConfigError,
  IMessageBridgeSendError,
  IMessageBridgeStartError,
  IMessageBridgeStateError,
  IMessageBridgeUsersError
} from "./errors"
import type { ChatDbReader, Clock, Scheduler } from "./imessageEngine"
import { IMessageEngineInternalError, createIMessageEngine } from "./imessageEngine"
import { createStateStore } from "./stateStore"

export {
  IMessageBridgeError,
  IMessageBridgeConfigError,
  IMessageBridgeStartError,
  IMessageBridgeSendError,
  IMessageBridgeStateError,
  IMessageBridgeUsersError
} from "./errors"

export type Transport = {
  logEvent: (evt: IMessageEvent) => void | Promise<void>
  close?: () => void | Promise<void>
}

export type ChatDb = ChatDbReader
export type ChatDbMessage = import("./imessageEngine").ChatDbMessage

export type MessagesSender = (toPhoneE164: string, text: string) => void | Promise<void>
export type MailSender = (toEmail: string, subject: string, body: string) => void | Promise<void>

export type IMessageSendRequest = {
  to: string
  text: string
  /** Optional stable request id for correlation/testing. */
  requestId?: string
}

export type IMessageUserInput = {
  phoneE164: string
  email: string
  displayName: string
}

export type IMessageUserRecord = {
  phoneE164: string
  email: string
  displayName: string
  enabled: boolean
  createdAtMs: number
  updatedAtMs: number
}

export type IMessageBridgeUsers = {
  add: (user: IMessageUserInput) => void
  remove: (phoneE164: string) => void
  enable: (phoneE164: string) => void
  disable: (phoneE164: string) => void
  list: () => IMessageUserRecord[]
}

export type IMessageBridge = {
  start: () => Promise<void>
  stop: () => Promise<void>
  events: () => AsyncIterable<IMessageEvent>
  send: (req: IMessageSendRequest) => Promise<void>
  users: IMessageBridgeUsers
}

export type IMessageBridgeConfig = {
  stateDir: string
  transports?: Transport[]

  /** Optional hook for fatal internal engine failures (scheduler, cursor persistence, event sink). */
  onInternalError?: (err: IMessageEngineInternalError) => void | Promise<void>

  /** Optional: meaningful value for service_started.data.chat_db_path (omit by default). */
  chatDbPath?: string

  clock?: Clock
  scheduler?: Scheduler
  chatDb?: ChatDb

  messagesSender?: MessagesSender
  mailSender?: MailSender

  /** Opt-in: include raw internal error messages. Default: false. */
  debugErrors?: boolean

  /** Opt-in: custom error string formatter for emitted error strings (send_error/receive_error). */
  formatError?: (err: unknown) => string
}

type CursorRow = { value: string }

function defaultClock(): Clock {
  return {
    nowMs: () => Date.now(),
    nowIso: () => new Date().toISOString()
  }
}

function defaultScheduler(): Scheduler {
  return {
    setInterval: (fn, intervalMs) => {
      const id = setInterval(fn, intervalMs)
      return { clear: () => clearInterval(id) }
    }
  }
}

function randomRequestId(): string {
  return randomBytes(16).toString("hex")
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

function validateStateDirOrThrow(stateDir: unknown): string {
  if (typeof stateDir !== "string" || stateDir.trim().length === 0) {
    throw new IMessageBridgeConfigError("STATE_DIR_REQUIRED", "stateDir is required")
  }
  // LA-008 policy: must be absolute. StateStore will validate further.
  const trimmed = stateDir.trim()
  if (!path.isAbsolute(trimmed)) {
    throw new IMessageBridgeConfigError("STATE_DIR_INVALID", "stateDir must be an absolute path")
  }
  return trimmed
}

function validateTransportsOrThrow(transports: unknown): readonly Transport[] {
  if (typeof transports === "undefined") return Object.freeze([])
  if (!Array.isArray(transports)) {
    throw new IMessageBridgeConfigError("TRANSPORTS_UNSUPPORTED", "cfg.transports must be an array when provided")
  }

  const out: Transport[] = []
  for (let i = 0; i < transports.length; i++) {
    const t = transports[i]
    if (!t || typeof t !== "object") {
      throw new IMessageBridgeConfigError("TRANSPORTS_UNSUPPORTED", `cfg.transports[${i}] must be an object`)
    }
    const logEvent = (t as { logEvent?: unknown }).logEvent
    if (typeof logEvent !== "function") {
      throw new IMessageBridgeConfigError("TRANSPORTS_UNSUPPORTED", `cfg.transports[${i}].logEvent must be a function`)
    }
    const close = (t as { close?: unknown }).close
    if (typeof close !== "undefined" && typeof close !== "function") {
      throw new IMessageBridgeConfigError("TRANSPORTS_UNSUPPORTED", `cfg.transports[${i}].close must be a function when provided`)
    }
    out.push(t as Transport)
  }

  return Object.freeze(out)
}

function validateSendRequestOrThrow(req: unknown): { to: string; text: string; requestId?: string } {
  if (!req || typeof req !== "object") {
    throw new IMessageBridgeSendError("INVALID_MESSAGE_BODY", "send request must be an object")
  }

  const r = req as { to?: unknown; text?: unknown; requestId?: unknown }
  if (typeof r.to !== "string") {
    throw new IMessageBridgeSendError("INVALID_MESSAGE_BODY", "send request.to must be a string")
  }
  if (typeof r.text !== "string") {
    throw new IMessageBridgeSendError("INVALID_MESSAGE_BODY", "send request.text must be a string")
  }
  if (r.text.trim().length === 0) {
    throw new IMessageBridgeSendError("INVALID_MESSAGE_BODY", "send request.text must be non-empty")
  }

  if (typeof r.requestId !== "undefined" && typeof r.requestId !== "string") {
    throw new IMessageBridgeSendError("INVALID_MESSAGE_BODY", "send request.requestId must be a string when provided")
  }

  return { to: r.to, text: r.text, ...(typeof r.requestId === "string" ? { requestId: r.requestId } : {}) }
}

export function createIMessageBridge(cfg: IMessageBridgeConfig): IMessageBridge {
  const stateDir = validateStateDirOrThrow(cfg?.stateDir)

  // Snapshot constructor-only config (immutable runtime behavior).
  const chatDbFromConfig = cfg?.chatDb
  const messagesSenderFromConfig = cfg?.messagesSender
  const mailSenderFromConfig = cfg?.mailSender
  const chatDbPathFromConfig = typeof cfg?.chatDbPath === "string" && cfg.chatDbPath.trim().length > 0 ? cfg.chatDbPath.trim() : null
  const debugErrors = Boolean(cfg?.debugErrors)
  const formatError = cfg?.formatError ?? (debugErrors ? formatErrorDebug : formatErrorPublic)

  const onInternalErrorHook = typeof cfg?.onInternalError === "function" ? cfg.onInternalError : null

  // Transports receive best-effort event fan-out; closed on stop after activation.
  const transports = validateTransportsOrThrow(cfg?.transports)

  const maybeCause = (cause: unknown): { cause: unknown } | undefined => {
    if (!debugErrors) return undefined
    return { cause }
  }

  const store = (() => {
    try {
      return createStateStore({ stateDir })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const code = msg.toLowerCase().includes("system directory") || msg.toLowerCase().includes("refusing to use system")
        ? "STATE_DIR_UNSAFE"
        : "STATE_DIR_INVALID"

      const publicMsg =
        code === "STATE_DIR_UNSAFE" ? "stateDir is unsafe" : "stateDir is invalid"

      throw new IMessageBridgeConfigError(code, debugErrors ? msg : publicMsg, maybeCause(err))
    }
  })()

  const clock = cfg.clock ?? defaultClock()
  const scheduler = cfg.scheduler ?? defaultScheduler()

  const bus = new EventBus<IMessageEvent>({ capacity: 100, maxBlockedProducers: 100 })
  const resendCooldown = new ResendCooldownTracker()

  let engine: ReturnType<typeof createIMessageEngine> | null = null
  let started = false
  let stopped = false
  let starting: Promise<void> | null = null
  let fatal: IMessageBridgeStartError | null = null
  let stopping = false
  let transportsActivated = false

  const throwIfFatal = (): void => {
    if (fatal) throw fatal
  }

  const assertStartedOrThrow = (op: string): void => {
    throwIfFatal()
    if (started) return
    throw new IMessageBridgeStateError("NOT_STARTED", `${op} requires start(); call start() first`)
  }

  const assertUsersStartedOrThrow = (op: string): void => {
    throwIfFatal()
    if (started) return
    throw new IMessageBridgeUsersError("NOT_STARTED", `${op} requires start(); call start() first`)
  }

  const mapEngineStartError = (err: unknown): IMessageBridgeStartError => {
    if (err instanceof IMessageEngineInternalError) {
      const action = err.action
      const msg =
        action === "emit"
          ? "Engine start failed: event sink error"
          : action === "cursor_persist"
            ? "Engine start failed: cursor persistence error"
            : action === "scheduler_setInterval"
              ? "Engine start failed: scheduler wiring error"
              : action === "scheduler_interval_tick"
                ? "Engine start failed: scheduler tick error"
                : "Engine start failed"
      return new IMessageBridgeStartError("ENGINE_START_FAILED", msg, maybeCause(err))
    }

    if (err instanceof Error) {
      const msg = err.message.trim().length > 0 ? err.message : "Engine start failed"
      const m = err.message.toLowerCase()
      if (err.name.toLowerCase().includes("sqlite") || m.includes("chat.db") || m.includes("sqlite")) {
        return new IMessageBridgeStartError("CHAT_DB_OPEN_FAILED", msg, maybeCause(err))
      }
      return new IMessageBridgeStartError("ENGINE_START_FAILED", msg, maybeCause(err))
    }

    return new IMessageBridgeStartError("ENGINE_START_FAILED", "Engine start failed", maybeCause(err))
  }

  const emit = async (evt: IMessageEvent): Promise<void> => {
    if (stopping) return

    // Primary delivery: AsyncIterable.
    await bus.emit(evt)

    if (transports.length === 0) return

    const emitTransportError = (err: unknown, opts: { transportIndex: number; eventType: string }): void => {
      const errEvt: IMessageEvent = {
        type: "receive_error",
        at: clock.nowIso(),
        data: {
          action: "transport_logEvent",
          transport_index: opts.transportIndex,
          event_type: opts.eventType,
          error: formatError(err)
        }
      }

      // Best-effort: deliver to primary stream.
      void bus.emit(errEvt).catch(() => {
        // best-effort containment
      })

      // Best-effort: mirror to other transports (avoid recursion on the failing transport).
      for (let i = 0; i < transports.length; i++) {
        if (i === opts.transportIndex) continue
        const tr = transports[i] as Transport
        Promise.resolve()
          .then(() => tr.logEvent(errEvt))
          .catch(() => {
            // best-effort containment; do not emit nested transport errors
          })
      }
    }

    for (let i = 0; i < transports.length; i++) {
      const tr = transports[i] as Transport
      Promise.resolve()
        .then(() => tr.logEvent(evt))
        .catch((err) => {
          emitTransportError(err, { transportIndex: i, eventType: evt.type })
        })
    }
  }

  const users: IMessageBridgeUsers = {
    add: (user) => {
      assertUsersStartedOrThrow("users.add")
      if (!isStrictE164(user.phoneE164)) {
        throw new IMessageBridgeUsersError("INVALID_PHONE_E164", "phoneE164 must be strict E.164 like +14155551212")
      }

      if (typeof user.email !== "string" || user.email.trim().length === 0) {
        throw new IMessageBridgeUsersError("INVALID_EMAIL", "email must be non-empty")
      }

      if (typeof user.displayName !== "string" || user.displayName.trim().length === 0) {
        throw new IMessageBridgeUsersError("INVALID_DISPLAY_NAME", "displayName must be non-empty")
      }
      try {
        const db = store.getDb()
        const t = clock.nowMs()
        db.prepare(
          "insert into users (phone_e164, email, display_name, enabled, created_at, updated_at) values (?, ?, ?, 1, ?, ?) on conflict(phone_e164) do update set email=excluded.email, display_name=excluded.display_name, enabled=1, updated_at=excluded.updated_at"
        ).run(user.phoneE164, user.email, user.displayName, t, t)
      } catch (err) {
        throw new IMessageBridgeUsersError("USERS_DB_FAILED", "users.add failed", maybeCause(err))
      }
    },
    remove: (phoneE164) => {
      assertUsersStartedOrThrow("users.remove")
      if (!isStrictE164(phoneE164)) {
        throw new IMessageBridgeUsersError("INVALID_PHONE_E164", "phoneE164 must be strict E.164 like +14155551212")
      }
      try {
        const db = store.getDb()
        db.prepare("delete from users where phone_e164 = ?").run(phoneE164)
      } catch (err) {
        throw new IMessageBridgeUsersError("USERS_DB_FAILED", "users.remove failed", maybeCause(err))
      }
    },
    enable: (phoneE164) => {
      assertUsersStartedOrThrow("users.enable")
      if (!isStrictE164(phoneE164)) {
        throw new IMessageBridgeUsersError("INVALID_PHONE_E164", "phoneE164 must be strict E.164 like +14155551212")
      }
      try {
        const db = store.getDb()
        db.prepare("update users set enabled = 1, updated_at = ? where phone_e164 = ?").run(clock.nowMs(), phoneE164)
      } catch (err) {
        throw new IMessageBridgeUsersError("USERS_DB_FAILED", "users.enable failed", maybeCause(err))
      }
    },
    disable: (phoneE164) => {
      assertUsersStartedOrThrow("users.disable")
      if (!isStrictE164(phoneE164)) {
        throw new IMessageBridgeUsersError("INVALID_PHONE_E164", "phoneE164 must be strict E.164 like +14155551212")
      }
      try {
        const db = store.getDb()
        db.prepare("update users set enabled = 0, updated_at = ? where phone_e164 = ?").run(clock.nowMs(), phoneE164)
      } catch (err) {
        throw new IMessageBridgeUsersError("USERS_DB_FAILED", "users.disable failed", maybeCause(err))
      }
    },
    list: () => {
      assertUsersStartedOrThrow("users.list")
      try {
        const db = store.getDb()
        const rows = db
          .prepare(
            "select phone_e164, email, display_name, enabled, created_at, updated_at from users order by phone_e164 asc"
          )
          .all() as Array<{
          phone_e164: string
          email: string
          display_name: string
          enabled: number
          created_at: number
          updated_at: number
        }>

        return rows.map((r) => {
          return {
            phoneE164: r.phone_e164,
            email: r.email,
            displayName: r.display_name,
            enabled: r.enabled === 1,
            createdAtMs: r.created_at,
            updatedAtMs: r.updated_at
          }
        })
      } catch (err) {
        throw new IMessageBridgeUsersError("USERS_DB_FAILED", "users.list failed", maybeCause(err))
      }
    }
  }

  const start = async (): Promise<void> => {
    throwIfFatal()
    if (started) return
    if (stopped) {
      throw new IMessageBridgeStartError("BRIDGE_STOPPED", "bridge is stopped")
    }
    if (starting !== null) return starting

    transportsActivated = true

    starting = (async () => {
      let storeStarted = false
       try {
         store.start()
         storeStarted = true
       } catch (err) {
         const msg = err instanceof Error ? err.message : String(err)
         throw new IMessageBridgeStartError("STATE_STORE_OPEN_FAILED", msg.trim().length > 0 ? msg : "StateStore start failed", maybeCause(err))
       }

      const db = store.getDb()

      const chatDb: ChatDb =
        chatDbFromConfig ??
        {
          getMaxRowId: () => 0,
          readSinceRowId: () => [],
          close: () => {}
        }

      try {
        engine = createIMessageEngine({
          cursorName: "chatdb_last_rowid",
          pollIntervalMs: 1000,
          pollLimit: 100,
          debugErrors,
          formatError,
          chatDb,
          cursors: {
            get: (name) => {
              const row = db.prepare("select value from cursors where name = ?").get(name) as CursorRow | undefined
              return row?.value
            },
            set: (name, value) => {
              db.prepare(
                "insert into cursors (name, value) values (?, ?) on conflict(name) do update set value=excluded.value"
              ).run(name, value)
            }
          },
          clock,
          scheduler,
          emit,
         onInternalError: async (err) => {
           if (onInternalErrorHook !== null) {
             try {
               await onInternalErrorHook(err)
             } catch {
               // best-effort containment
             }
           }
           const beforeStarted = !started
           fatal = beforeStarted
             ? mapEngineStartError(err)
             : new IMessageBridgeStartError(
                 "ENGINE_FATAL",
                 `Engine fatal error (action=${err.action})`,
                 maybeCause(err)
               )
           // Best-effort: stop quickly and complete events.
           await stopCore({ markStopped: false, awaitStart: false }).catch(() => {
             // best-effort containment
           })
         },
          serviceStartedEventData: {
            ...(chatDbPathFromConfig ? { chat_db_path: chatDbPathFromConfig } : {})
          },
          handleMessage: async (msg) => {
            const messagesSender: MessagesSender =
              messagesSenderFromConfig ??
              (async () => {
                throw new IMessageBridgeSendError("SENDER_NOT_CONFIGURED", "messagesSender is not configured")
              })

            const mailSender: MailSender =
              mailSenderFromConfig ??
              (async () => {
                throw new Error("mailSender is not configured")
              })

            await handleChatDbMessage(
              {
                db,
                nowMs: clock.nowMs,
                nowIso: clock.nowIso,
                emit,
                sendIMessage: messagesSender,
                sendMail: mailSender,
                resendCooldown,
                formatError
              },
              msg
            )
          }
        })
      } catch (err) {
        if (storeStarted) {
          try {
            store.stop()
          } catch {
            // best-effort containment
          }
        }

        if (stopped) {
          throw new IMessageBridgeStartError("BRIDGE_STOPPED", "bridge was stopped during start")
        }
        throw mapEngineStartError(err)
      }

      try {
        await engine.start()
      } catch (err) {
        if (storeStarted) {
          try {
            await engine.stop()
          } catch {
            // best-effort containment
          }
          engine = null
          try {
            store.stop()
          } catch {
            // best-effort containment
          }
        }

        if (stopped) {
          throw new IMessageBridgeStartError("BRIDGE_STOPPED", "bridge was stopped during start")
        }
        throw mapEngineStartError(err)
      }

      if (stopped) {
        try {
          await engine.stop()
        } catch {
          // best-effort containment
        }
        engine = null
        try {
          store.stop()
        } catch {
          // best-effort containment
        }
        throw new IMessageBridgeStartError("BRIDGE_STOPPED", "bridge was stopped during start")
      }

      started = true
    })().finally(() => {
      starting = null
    })

    return starting
  }

  const stopCore = async (opts: { markStopped: boolean; awaitStart: boolean }): Promise<void> => {
    if (opts.markStopped && stopped) return
    if (opts.markStopped) stopped = true
    stopping = true

    // First: unblock any producer/consumer waits so stop is bounded.
    bus.stop()

    if (opts.awaitStart) {
      const s = starting
      if (s !== null) {
        try {
          await s
        } catch {
          // ignore start failure during stop
        }
      }
    }

    try {
      if (engine !== null) {
        await engine.stop()
      }
    } catch {
      // best-effort containment
    } finally {
      engine = null

      if (transportsActivated && transports.length > 0) {
        await Promise.allSettled(
          transports.map(async (t) => {
            if (typeof t.close !== "function") return
            try {
              await t.close()
            } catch {
              // best-effort containment
            }
          })
        )
      }

      transportsActivated = false

      try {
        store.stop()
      } catch {
        // best-effort containment
      }
      started = false
    }
  }

  const stop = async (): Promise<void> => {
    return stopCore({ markStopped: true, awaitStart: true })
  }

  const events = (): AsyncIterable<IMessageEvent> => bus.events()

  const send = async (req: IMessageSendRequest): Promise<void> => {
    assertStartedOrThrow("send")

    const r = validateSendRequestOrThrow(req as unknown)

    if (!isStrictE164(r.to)) {
      throw new IMessageBridgeSendError("INVALID_RECIPIENT", "to must be strict E.164 like +14155551212")
    }

    const requestId = typeof r.requestId === "string" && r.requestId.length > 0 ? r.requestId : randomRequestId()

    let bodyIsAuthCode = false
    try {
      bodyIsAuthCode = parseAuthCodeOrNull(r.text) !== null
    } catch {
      bodyIsAuthCode = false
    }

    await emit({
      type: "imessage_outbound",
      at: clock.nowIso(),
      data: {
        phase: "requested",
        request_id: requestId,
        to_phone_e164: r.to,
        body: r.text,
        body_is_auth_code: bodyIsAuthCode,
        allowlisted: null,
        authenticated: null
      }
    })

    const messagesSender: MessagesSender = messagesSenderFromConfig ?? (async () => {
      throw new IMessageBridgeSendError("SENDER_NOT_CONFIGURED", "messagesSender is not configured")
    })

    try {
      await messagesSender(r.to, r.text)
    } catch (err) {
      try {
        await emit({
          type: "send_error",
          at: clock.nowIso(),
          data: {
            request_id: requestId,
            to_phone_e164: r.to,
            error: formatError(err)
          }
        })
      } catch {
        // best-effort containment
      }

      if (err instanceof IMessageBridgeSendError) throw err
      throw new IMessageBridgeSendError("SEND_FAILED", "send failed", maybeCause(err))
    }
  }

  return {
    start,
    stop,
    events,
    send,
    users
  }
}
