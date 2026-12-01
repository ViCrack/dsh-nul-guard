/**
 * Config resolution.
 *
 * DSH passes the `config:` block of the profile patch straight to `apply`.
 * This module validates it once, fills defaults, and compiles user rules, so
 * the runtime code never has to re-check types.
 *
 * @module dsh-nul-guard/config
 */

import { PREDEFINED_RULES, compileCustomRule } from './rules.js'
import { DEFAULT_SKIP_DIRS } from './sanitize.js'

/** Tool names treated as "runs a shell command" unless overridden. */
export const DEFAULT_SHELL_TOOL_PATTERN = '^(?:bash|ops_bash|pwsh|ops_pwsh|powershell|shell|exec)$'

/** Argument keys that carry a command line. */
export const DEFAULT_COMMAND_KEYS = Object.freeze(['command', 'script', 'cmd', 'commandLine'])

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  shellToolPattern: DEFAULT_SHELL_TOOL_PATTERN,
  commandKeys: DEFAULT_COMMAND_KEYS,
  disabledRules: Object.freeze([]),
  customRules: Object.freeze([]),
  sanitize: Object.freeze({
    enabled: true,
    depth: 3,
    maxEntries: 5000,
    skipDirs: DEFAULT_SKIP_DIRS,
    throttleMs: 2000,
    log: true
  })
})

function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

function compileRules(rawCustomRules, warnings) {
  if (!Array.isArray(rawCustomRules)) return []
  const compiled = []
  for (const spec of rawCustomRules) {
    try {
      compiled.push(compileCustomRule(spec))
    } catch (error) {
      warnings.push(`自定义规则被忽略：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return compiled
}

/**
 * Normalise user config into the runtime shape.
 * @param {any} raw
 * @returns {{ enabled: boolean, shellTool: RegExp, commandKeys: string[], rules: readonly import('./rules.js').Rule[], disabledRules: string[], sanitize: { enabled: boolean, depth: number, maxEntries: number, skipDirs: string[], throttleMs: number, log: boolean }, warnings: string[] }}
 */
export function resolveConfig(raw = {}) {
  const warnings = []
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  if (raw !== undefined && (raw === null || typeof raw !== 'object')) {
    warnings.push('config 不是对象，已按默认配置运行')
  }

  const enabled = source.enabled !== false

  const patternSource = typeof source.shellToolPattern === 'string' && source.shellToolPattern !== ''
    ? source.shellToolPattern
    : DEFAULT_SHELL_TOOL_PATTERN
  let shellTool
  try {
    shellTool = new RegExp(patternSource, 'i')
  } catch {
    warnings.push(`shellToolPattern 不是合法正则（${patternSource}），已改用默认值`)
    shellTool = new RegExp(DEFAULT_SHELL_TOOL_PATTERN, 'i')
  }

  const commandKeys = Array.isArray(source.commandKeys) && source.commandKeys.length > 0
    ? source.commandKeys.filter((key) => typeof key === 'string' && key !== '')
    : [...DEFAULT_COMMAND_KEYS]
  if (commandKeys.length === 0) commandKeys.push(...DEFAULT_COMMAND_KEYS)

  const disabledRules = Array.isArray(source.disabledRules)
    ? source.disabledRules.filter((id) => typeof id === 'string')
    : []
  const known = new Set(PREDEFINED_RULES.map((rule) => rule.id))
  for (const id of disabledRules) {
    if (!known.has(id) && !id.startsWith('custom:')) {
      warnings.push(`disabledRules 里有未知规则 id：${id}`)
    }
  }

  const customRules = compileRules(source.customRules, warnings)
  const rules = [...PREDEFINED_RULES, ...customRules]

  const rawSanitize = source.sanitize !== null && typeof source.sanitize === 'object' ? source.sanitize : {}
  const skipDirs = Array.isArray(rawSanitize.skipDirs)
    ? rawSanitize.skipDirs.filter((name) => typeof name === 'string' && name !== '')
    : [...DEFAULT_SKIP_DIRS]
  const sanitize = {
    enabled: rawSanitize.enabled !== false,
    depth: clampInt(rawSanitize.depth, DEFAULT_CONFIG.sanitize.depth, 1, 10),
    maxEntries: clampInt(rawSanitize.maxEntries, DEFAULT_CONFIG.sanitize.maxEntries, 50, 50000),
    skipDirs,
    throttleMs: clampInt(rawSanitize.throttleMs, DEFAULT_CONFIG.sanitize.throttleMs, 0, 600000),
    log: rawSanitize.log !== false
  }

  return { enabled, shellTool, commandKeys, rules, disabledRules, sanitize, warnings }
}
