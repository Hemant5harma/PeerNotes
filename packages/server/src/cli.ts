#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { resolveLogLevel } from './config.ts'
import { createLogger } from './log.ts'
import type { Logger } from './log.ts'
import { defaultDataDir } from './paths.ts'
import { run as initRun } from './commands/init.ts'
import { run as linkRun } from './commands/link.ts'
import { run as runRun } from './commands/run.ts'
import { run as statusRun } from './commands/status.ts'
import { run as tokenRun } from './commands/token.ts'
import { run as mcpRun } from './commands/mcp.ts'
import { run as connectRun } from './commands/connect.ts'
import { run as updateRun } from './commands/update.ts'
import { run as logoutRun } from './commands/logout.ts'

function showHelp(): string {
  return `Usage: peernotes-server <command> [options]

Commands:
  init [--name NAME] [--data DIR] [--force] [--secret-key-file FILE]
      Create a new server data directory (idempotent).
  link <8-digit code> [--data DIR] [--name NAME]
      Link this server to an account (approve on your other device).
  run [--data DIR] [--secret-key-file FILE]
      Start the headless server (attachments seeding + MCP + control socket).
  status [--json] [--data DIR]
      Show server status, spaces, peers, seeding and MCP state.
  update [--check|--auto|--rollback] [--data DIR]
      Check, install now (default), install within quiet hours, or roll back.
      Exit: 0 checked/installed/report only, 1 failed/skipped for disk, 2 invalid options.
  token <show|rotate> [--data DIR]
      Show the MCP token, or rotate it (live on a running server).
  mcp list [--data DIR]
      Show the effective per-space MCP permissions.
  mcp connect [--data DIR] [--json]
      Show the MCP connection URL, token, Claude Code command, and config block.
  logout [--yes] [--force] [--data DIR]
      Remove this server from its account and erase its data.
      Exit: 0 logged out, 1 cancelled/failed, 3 no other device reached, 4 only device on the account.
      --force erases anyway in both of those cases.
  --help, -h                Show this help message.
`
}

async function main(argv: string[]): Promise<void> {
  // Failsafe logger for failures before the effective data dir is known (e.g.
  // unparsable args); after that the level follows the resolved config
  // (server.json "logLevel" / env PEERNOTES_LOG_LEVEL, docs/self-hosting/server.md).
  let log: Logger = createLogger({ level: 'info' })
  try {
    const { positionals, values } = parseArgs({
      args: argv.slice(2),
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        data: { type: 'string' },
        name: { type: 'string' },
        force: { type: 'boolean' },
        yes: { type: 'boolean', short: 'y' },
        json: { type: 'boolean' },
        check: { type: 'boolean' },
        auto: { type: 'boolean' },
        rollback: { type: 'boolean' },
        'secret-key-file': { type: 'string' }
      }
    })

    if (values.help) {
      console.log(showHelp())
      process.exit(0)
    }

    const dataDir =
      values.data ??
      (process.env.PEERNOTES_DATA !== undefined && process.env.PEERNOTES_DATA !== ''
        ? process.env.PEERNOTES_DATA
        : defaultDataDir())
    log = createLogger({ level: resolveLogLevel({ dataDir, env: process.env }) })

    const cmd = positionals[0]

    switch (cmd) {
      case 'init': {
        const res = await initRun({
          name: values.name,
          data: values.data,
          force: values.force,
          secretKeyFile: values['secret-key-file']
        })
        process.exit(res.code)
        break
      }
      case 'link': {
        const code = positionals.slice(1).join(' ')
        if (!code.trim()) {
          console.error('Usage: peernotes-server link <8-digit code>')
          process.exit(2)
        }
        const res = await linkRun({
          code,
          data: values.data,
          name: values.name,
          secretKeyFile: values['secret-key-file']
        })
        process.exit(res.code)
        break
      }
      case 'run': {
        const res = await runRun({ data: values.data, secretKeyFile: values['secret-key-file'] })
        process.exit(res.code)
        break
      }
      case 'status': {
        process.exit(await statusRun({ data: values.data, json: values.json }))
        break
      }
      case 'update': {
        process.exit(
          await updateRun({ data: values.data, check: values.check, auto: values.auto, rollback: values.rollback })
        )
        break
      }
      case 'logout': {
        process.exit(await logoutRun({ data: values.data, yes: values.yes, force: values.force }))
        break
      }
      case 'token': {
        process.exit(await tokenRun({ subcommand: positionals[1], data: values.data }))
        break
      }
      case 'mcp': {
        const sub = positionals[1]
        if (sub === 'list') {
          process.exit(await mcpRun({ data: values.data }))
        } else if (sub === 'connect') {
          process.exit(await connectRun({ data: values.data, json: values.json }))
        } else {
          console.error('Usage: peernotes-server mcp list|connect')
          process.exit(2)
        }
        break
      }
      case undefined:
      case '':
        console.log(showHelp())
        process.exit(0)
        break
      default:
        console.error(`Unknown command: ${cmd}\n\n${showHelp()}`)
        process.exit(2)
    }
  } catch (err) {
    log.log('error', 'unexpected-error', { error: String(err) })
    process.exit(1)
  }
}

main(process.argv)
