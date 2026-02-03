export type IMessageBridgeErrorCode =
  | "MULTIPLE_EVENT_CONSUMERS"
  | "EVENT_BUS_STOPPED"
  | "EVENT_BUS_CONCURRENT_NEXT"
  | "EVENT_BUS_OVERLOADED"
  | "NOT_STARTED"
  | "STATE_DIR_REQUIRED"
  | "STATE_DIR_UNSAFE"
  | "STATE_DIR_INVALID"
  | "TRANSPORTS_UNSUPPORTED"
  | "PLATFORM_UNSUPPORTED"
  | "BRIDGE_STOPPED"
  | "STATE_STORE_OPEN_FAILED"
  | "CHAT_DB_OPEN_FAILED"
  | "ENGINE_START_FAILED"
  | "ENGINE_FATAL"
  | "AUTOMATION_DENIED_MESSAGES"
  | "AUTOMATION_DENIED_MAIL"
  | "INVALID_PHONE_E164"
  | "INVALID_EMAIL"
  | "INVALID_DISPLAY_NAME"
  | "USERS_DB_FAILED"
  | "INVALID_RECIPIENT"
  | "INVALID_MESSAGE_BODY"
  | "SENDER_NOT_CONFIGURED"
  | "SEND_FAILED"

export class IMessageBridgeError extends Error {
  readonly code: IMessageBridgeErrorCode

  constructor(code: IMessageBridgeErrorCode, message: string, opts?: { cause?: unknown }) {
    super(message, opts)
    this.name = "IMessageBridgeError"
    this.code = code

    // Ensure instanceof works reliably across runtimes/transpilation.
    Object.setPrototypeOf(this, new.target.prototype)
    const captureStackTrace = (Error as unknown as { captureStackTrace?: (target: object, constructorOpt?: Function) => void })
      .captureStackTrace
    if (typeof captureStackTrace === "function") captureStackTrace(this, IMessageBridgeError)
  }
}

export class IMessageBridgeConfigError extends IMessageBridgeError {
  constructor(
    code: "STATE_DIR_REQUIRED" | "STATE_DIR_UNSAFE" | "STATE_DIR_INVALID" | "TRANSPORTS_UNSUPPORTED",
    message: string,
    opts?: { cause?: unknown }
  ) {
    super(code, message, opts)
    this.name = "IMessageBridgeConfigError"
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class IMessageBridgeStateError extends IMessageBridgeError {
  constructor(code: "NOT_STARTED", message: string, opts?: { cause?: unknown }) {
    super(code, message, opts)
    this.name = "IMessageBridgeStateError"
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class IMessageBridgeStartError extends IMessageBridgeError {
  constructor(
    code:
      | "PLATFORM_UNSUPPORTED"
      | "BRIDGE_STOPPED"
      | "STATE_STORE_OPEN_FAILED"
      | "CHAT_DB_OPEN_FAILED"
      | "ENGINE_START_FAILED"
      | "ENGINE_FATAL"
      | "AUTOMATION_DENIED_MESSAGES"
      | "AUTOMATION_DENIED_MAIL",
    message: string,
    opts?: { cause?: unknown }
  ) {
    super(code, message, opts)
    this.name = "IMessageBridgeStartError"
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class IMessageBridgeSendError extends IMessageBridgeError {
  constructor(
    code: "INVALID_RECIPIENT" | "INVALID_MESSAGE_BODY" | "AUTOMATION_DENIED_MESSAGES" | "SENDER_NOT_CONFIGURED" | "SEND_FAILED",
    message: string,
    opts?: { cause?: unknown }
  ) {
    super(code, message, opts)
    this.name = "IMessageBridgeSendError"
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class IMessageBridgeUsersError extends IMessageBridgeError {
  constructor(
    code: "NOT_STARTED" | "INVALID_PHONE_E164" | "INVALID_EMAIL" | "INVALID_DISPLAY_NAME" | "USERS_DB_FAILED",
    message: string,
    opts?: { cause?: unknown }
  ) {
    super(code, message, opts)
    this.name = "IMessageBridgeUsersError"
    Object.setPrototypeOf(this, new.target.prototype)
  }
}
