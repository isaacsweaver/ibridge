#!/usr/bin/env node

import { Command } from "commander"
import { imessageCommand } from "./imessage/command"

const program = new Command()

program.name("ibridge").description("iMessage bridge daemon and CLI")

program.addCommand(imessageCommand())

program.parse(process.argv)
