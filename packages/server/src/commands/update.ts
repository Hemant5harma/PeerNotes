import { createUpdater, inQuietWindow, loadUpdateConfig } from '../update/index.ts'
import type { UpdateOps } from '../update/index.ts'

export interface UpdateArgs {
  data?: string
  check?: boolean
  auto?: boolean
  rollback?: boolean
}
export async function run(
  args: UpdateArgs = {},
  ctx: { env?: NodeJS.ProcessEnv; ops?: Partial<UpdateOps>; keys?: string[]; version?: string } = {}
): Promise<number> {
  if ([args.check, args.auto, args.rollback].filter(Boolean).length > 1) {
    console.error('update: choose only one of --check, --auto, --rollback')
    return 2
  }
  try {
    const config = loadUpdateConfig(ctx.env, args.data)
    const installer = createUpdater(config, ctx)
    const updater = installer.canInstall() ? installer : createUpdater(config, { ...ctx, persistChecks: false })
    if (args.rollback) return (await updater.rollback()) === 'ok' ? 0 : 1
    // Disabling checks prevents all automatic network contact, including the timer.
    if (args.auto && !config.checks) return 0
    const manifest = await updater.check()
    if (!manifest || args.check) return 0
    const now = ctx.ops?.now?.() ?? new Date()
    if (args.auto && (!config.auto || !inQuietWindow(config.window, now))) return 0
    const result = await updater.apply(manifest)
    return result === 'ok' || result === 'available' ? 0 : 1
  } catch {
    console.error('update failed; retained app/data copies can be inspected before retrying')
    return 1
  }
}
