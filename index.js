/**
 * dsh-nul-guard — host half.
 *
 * Two independent jobs, both mounted from `apply`:
 *
 * 1. **Interception** (`tools/pre-execute`). Every shell-ish call is checked
 *    against the rule table before it is dispatched. A hit returns
 *    `{ kind: 'deny' }`, so the command never runs and the model receives the
 *    reason plus the safe rewrite. Nothing is rewritten silently: the tool
 *    contract forbids it, and a guard that edits commands behind the model's
 *    back is impossible to audit.
 *
 * 2. **Device-name sweep**. On Windows, a `nul`/`con`/`aux` entry left behind
 *    by a non-Win32 program cannot be seen or removed by ordinary tools. The
 *    sweep runs at the first step of a session and after tool calls, walking
 *    the active workspace and deleting those entries through the extended
 *    `\\?\` path form that Node's `unlink` needs.
 *
 * Both halves are optional at runtime: a profile without the
 * `workingDirectory` service still gets interception, it just never sweeps.
 *
 * @module dsh-nul-guard
 */

import { describeHit, evaluateCommand } from './src/rules.js'
import { sweepDeviceNames } from './src/sanitize.js'
import { resolveConfig } from './src/config.js'

export const name = 'dsh-nul-guard'
export const version = '0.1.0'

/** Console fallback for profiles that mount a bare `Context`. */
function pickLogger(ctx) {
  const logger = ctx?.logger
  if (logger && typeof logger.info === 'function') return logger
  return {
    info: (message) => console.log(`[dsh-nul-guard] ${message}`),
    warn: (message) => console.warn(`[dsh-nul-guard] ${message}`)
  }
}

/**
 * Pick the command line out of a tool call, if the call looks like a shell.
 * @param {{ name?: string, arguments?: unknown } | undefined} exec
 * @param {ReturnType<typeof resolveConfig>} cfg
 * @returns {string | undefined}
 */
export function commandOf(exec, cfg) {
  if (exec === undefined || exec === null) return undefined
  if (typeof exec.name !== 'string' || !cfg.shellTool.test(exec.name)) return undefined
  const args = exec.arguments
  if (args === null || typeof args !== 'object') return undefined
  for (const key of cfg.commandKeys) {
    const value = args[key]
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return undefined
}

/**
 * Build the throttled workspace sweeper.
 * @param {any} ctx
 * @param {ReturnType<typeof resolveConfig>} cfg
 * @param {{ info: Function, warn: Function }} logger
 */
function createSweeper(ctx, cfg, logger) {
  const lastRun = new Map()
  const inFlight = new Set()
  const { sanitize } = cfg

  const run = async (agent, signal) => {
    const workingDirectory = ctx?.workingDirectory
    if (workingDirectory === undefined || typeof workingDirectory.ensure !== 'function') return
    if (signal !== undefined && signal !== null && signal.aborted === true) return

    let dir
    try {
      dir = await workingDirectory.ensure(agent, signal)
    } catch {
      return
    }
    if (typeof dir !== 'string' || dir === '') return

    const now = Date.now()
    if (now - (lastRun.get(dir) ?? 0) < sanitize.throttleMs) return
    if (inFlight.has(dir)) return

    inFlight.add(dir)
    lastRun.set(dir, now)
    try {
      const report = sweepDeviceNames(dir, {
        depth: sanitize.depth,
        maxEntries: sanitize.maxEntries,
        skipDirs: sanitize.skipDirs,
        platform: 'win32'
      })
      if (report.removed.length > 0 && sanitize.log) {
        logger.info(`已清理 ${report.removed.length} 个非法设备名条目（${report.root}）：`
          + report.removed.map((entry) => entry.name).join(', '))
      }
      if (report.failed.length > 0 && sanitize.log) {
        logger.warn(`有 ${report.failed.length} 个非法设备名条目清理失败（${report.root}）：`
          + report.failed.map((entry) => `${entry.name}(${entry.code})`).join(', '))
      }
    } catch (error) {
      logger.warn(`清理非法设备名失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      inFlight.delete(dir)
    }
  }

  return (agent, signal) => {
    if (agent === undefined || agent === null) return
    // Never let the sweep delay the step it was scheduled from.
    void run(agent, signal).catch(() => {})
  }
}

/**
 * @param {any} ctx cordis context
 * @param {any} [config] the profile's `config:` block
 */
export function apply(ctx, config) {
  const cfg = resolveConfig(config)
  const logger = pickLogger(ctx)
  for (const warning of cfg.warnings) logger.warn(warning)

  if (!cfg.enabled) {
    logger.info('已在配置中停用')
    return
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    const command = commandOf(exec, cfg)
    if (command === undefined) return next()

    const hit = evaluateCommand(command, {
      platform: process.platform,
      rules: cfg.rules,
      disabled: cfg.disabledRules
    })
    if (hit === null) return next()

    logger.info(`拦截 ${String(exec?.name)} 调用（规则 ${hit.id}）`)
    return { kind: 'deny', reason: describeHit(hit, command) }
  })

  if (!cfg.sanitize.enabled || process.platform !== 'win32') return

  const sweep = createSweeper(ctx, cfg, logger)

  ctx.on('agent/pre-step', async (step, next) => {
    const decision = await next()
    sweep(step?.agent, step?.signal)
    return decision
  })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (exec !== undefined && exec !== null && cfg.shellTool.test(String(exec.name))) {
      sweep(exec.agent, exec.signal)
    }
    return decision
  })
}
