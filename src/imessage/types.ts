export type JsonObject = Record<string, unknown>

export type IMessageEventType =
  | "service_started"
  | "imessage_inbound"
  | "imessage_outbound"
  | "auth_code_sent"
  | "auth_success"
  | "auth_failure"
  | "receive_error"
  | "send_error"
  | "email_error"

export type IMessageEvent = {
  type: IMessageEventType
  at: string
  data: JsonObject
}
