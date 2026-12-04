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

/** Tool names treated as "runs a shell command" unless overridden. */
export const DEFAULT_SHELL_TOOL_PATTERN = '^(?:bash|ops[-_]bash|pwsh|ops[-_]pwsh|powershell|shell|exec)$'

/** Argument keys that carry a command line. */
export const DEFAULT_COMMAND_KEYS = Object.freeze(['command', 'script', 'cmd', 'commandLine'])

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  shellToolPattern: DEFAULT_SHELL_TOOL_PATTERN,
  commandKeys: DEFAULT_COMMAND_KEYS,
  disabledRules: Object.freeze([]),
  customRules: Object.freeze([]),
  nativeCurl: Object.freeze({ enabled: false }),
  sanitize: Object.freeze({
    enabled: true,
    maxDurationMs: 250,
    minAgeMs: 1000,
    delayMs: 30000,
    throttleMs: 60000,
    maxPending: 32,
    maxTracked: 128,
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
 * @returns {{ enabled: boolean, shellTool: RegExp, commandKeys: string[], rules: readonly import('./rules.js').Rule[], disabledRules: string[], nativeCurl: { enabled: boolean }, sanitize: object, warnings: string[] }}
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
  if (['depth', 'maxEntries', 'skipDirs'].some((key) => rawSanitize[key] !== undefined)) {
    warnings.push('sanitize.depth/maxEntries/skipDirs 已忽略：现在只直接查找工作目录的 nul 文件，不枚举、不递归')
  }
  const sanitize = {
    enabled: rawSanitize.enabled !== false,
    maxDurationMs: clampInt(rawSanitize.maxDurationMs, DEFAULT_CONFIG.sanitize.maxDurationMs, 25, 2000),
    minAgeMs: clampInt(rawSanitize.minAgeMs, DEFAULT_CONFIG.sanitize.minAgeMs, 1000, 60000),
    delayMs: clampInt(rawSanitize.delayMs, DEFAULT_CONFIG.sanitize.delayMs, 1000, 600000),
    throttleMs: clampInt(rawSanitize.throttleMs, DEFAULT_CONFIG.sanitize.throttleMs, 1000, 600000),
    maxPending: clampInt(rawSanitize.maxPending, DEFAULT_CONFIG.sanitize.maxPending, 1, 128),
    maxTracked: clampInt(rawSanitize.maxTracked, DEFAULT_CONFIG.sanitize.maxTracked, 16, 1024),
    log: rawSanitize.log !== false
  }

  // Explicit opt-in: a truthy string must never enable process environment changes.
  const nativeCurl = { enabled: source.nativeCurl?.enabled === true }
  return { enabled, shellTool, commandKeys, rules, disabledRules, nativeCurl, sanitize, warnings }
}
