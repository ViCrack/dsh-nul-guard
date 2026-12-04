/** Windows-only NUL prevention and delayed, bounded working-directory cleanup. */
import { describeHit, evaluateCommand } from './src/rules.js'
import { resolveConfig } from './src/config.js'
import { mountCleanup } from './src/integration.js'
import { installNativeCurl } from './src/native-curl.js'

export const name = 'dsh-nul-guard'
export const version = '0.4.0'

function pickLogger(ctx) {
  try {
    const logger = ctx?.logger
    if (logger && typeof logger.info === 'function' && typeof logger.warn === 'function') return logger
  } catch { /* Optional host logger. */ }
  return {
    info: (message) => console.log(`[dsh-nul-guard] ${message}`),
    warn: (message) => console.warn(`[dsh-nul-guard] ${message}`)
  }
}

export function commandOf(exec, cfg) {
  if (!exec || typeof exec.name !== 'string' || !cfg.shellTool.test(exec.name)) return undefined
  const args = exec.arguments
  if (!args || typeof args !== 'object') return undefined
  for (const key of cfg.commandKeys) {
    if (typeof args[key] === 'string' && args[key].trim()) return args[key]
  }
  return undefined
}

/** Runtime dependencies are injectable in tests; profile options go through resolveConfig. */
export function apply(ctx, config, dependencies = {}) {
  const platform = dependencies.platform ?? process.platform
  if (platform !== 'win32') return
  const cfg = resolveConfig(config)
  const logger = pickLogger(ctx)
  for (const warning of cfg.warnings) logger.warn(warning)
  if (!cfg.enabled) return
  if (cfg.nativeCurl.enabled) {
    try {
      ctx.effect(() => {
        const lease = (dependencies.nativeCurlInstaller ?? installNativeCurl)({ platform })
        logger.info(`已启用 Bash 原生 curl：${lease.curlPath}`)
        return () => lease.dispose()
      })
    } catch (error) {
      logger.warn(`Bash 原生 curl 初始化未启用：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  let cleaner
  if (cfg.sanitize.enabled) {
    if (typeof ctx.inject === 'function') {
      // Only cleanup depends on directory/lifecycle services; prevention stays
      // available while those services start, restart, or are absent.
      ctx.inject(['agents', 'workingDirectory'], (scope) => {
        const current = mountCleanup(scope, cfg, logger, dependencies)
        cleaner = current
        scope.effect(() => () => { if (cleaner === current) cleaner = undefined })
      })
    } else {
      cleaner = mountCleanup(ctx, cfg, logger, dependencies)
    }
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    const command = commandOf(exec, cfg)
    if (command !== undefined) {
      const hit = evaluateCommand(command, { platform, toolName: exec.name, rules: cfg.rules, disabled: cfg.disabledRules })
      if (hit) {
        logger.info(`拦截 ${exec.name} 调用（规则 ${hit.id}）`)
        return { kind: 'deny', reason: describeHit(hit, command) }
      }
    }
    await cleaner?.prepare(exec)
    try {
      const decision = await next()
      if (decision.kind === 'deny' || decision.kind === 'cancel') cleaner?.cancel(exec.callId)
      return decision
    } catch (error) {
      cleaner?.cancel(exec.callId)
      throw error
    }
  })
}
