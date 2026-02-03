import { Command } from "commander"
import { serveCommand } from "./serve"
import { sendCommand } from "./send"
import { usersCommand } from "./users"

export function imessageCommand(): Command {
  const cmd = new Command("imessage")
  cmd.description("iMessage integration")

  cmd.addCommand(serveCommand())
  cmd.addCommand(sendCommand())
  cmd.addCommand(usersCommand())

  return cmd
}
