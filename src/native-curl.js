import { statSync } from 'node:fs'
import { isAbsolute, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

export const NATIVE_CURL_INIT = fileURLToPath(new URL('./native-curl.sh', import.meta.url))
const KEYS = ['BASH_ENV', 'NUL_GUARD_NATIVE_CURL', 'NUL_GUARD_PREVIOUS_BASH_ENV']
const STATE = Symbol.for('dsh-nul-guard.native-curl.v1')
// One lease per process/environment, including overlapping plugin scopes/reloads.
const states = globalThis[STATE] ??= new WeakMap()

function entries(env, name) {
  return Object.entries(env).filter(([key]) => key.toUpperCase() === name)
}

function value(env, name) {
  const found = entries(env, name)
  if (found.length > 1) throw new Error(`Conflicting environment keys: ${name}`)
  return found[0]?.[1]
}

function replace(env, name, replacement) {
  for (const [key] of entries(env, name)) delete env[key]
  for (const [key, text] of replacement) env[key] = text
}

function literalFile(file, stat) {
  if (typeof file !== 'string' || !file || /[\x00-\x1f]/.test(file)
    || (!isAbsolute(file) && !win32.isAbsolute(file))) {
    throw new Error('Native curl initialization requires literal absolute file paths')
  }
  if (!stat(file).isFile()) throw new Error('Native curl initialization requires regular files')
  return file.replaceAll('\\', '/')
}

function restore(state, env) {
  for (const key of KEYS) {
    // Another plugin/user may have changed an environment value in the meantime.
    const current = entries(env, key)
    if (current.length === 1 && current[0][1] === state.installed[key]) {
      replace(env, key, state.before[key])
    }
  }
}

/** Opt-in, process-local environment setup. No PATH, registry, or shell-cache writes. */
export function installNativeCurl({ env = process.env, platform = process.platform,
  scriptFile = NATIVE_CURL_INIT, stat = statSync } = {}) {
  if (platform !== 'win32') return { enabled: false, dispose() {} }
  let state = states.get(env)
  if (state) {
    if (KEYS.some((key) => value(env, key) !== state.installed[key])) {
      throw new Error('Native curl environment changed while another plugin scope still owns it')
    }
  } else {
    const root = value(env, 'SYSTEMROOT') ?? value(env, 'WINDIR')
    if (typeof root !== 'string' || !/^[a-z]:[\\/]/i.test(root)) {
      throw new Error('Cannot locate Windows System32 without an absolute SystemRoot or WINDIR')
    }
    const curlPath = literalFile(win32.join(root, 'System32', 'curl.exe'), stat)
    // Bash expands BASH_ENV itself. Reject expression-like paths rather than
    // evaluating them, or silently changing an existing startup expression.
    const previous = value(env, 'BASH_ENV')
    if ([scriptFile, previous].some((file) => typeof file === 'string' && /[$`]/.test(file))) {
      throw new Error('BASH_ENV must be a literal absolute path without shell expansions')
    }
    const initPath = literalFile(scriptFile, stat)
    const priorPath = previous ? literalFile(previous, stat) : ''
    if (priorPath.toLowerCase() === initPath.toLowerCase()) {
      throw new Error('BASH_ENV already points to the native curl initializer without an active owner')
    }
    const before = Object.fromEntries(KEYS.map((key) => [key, entries(env, key)]))
    const installed = { BASH_ENV: initPath, NUL_GUARD_NATIVE_CURL: curlPath,
      NUL_GUARD_PREVIOUS_BASH_ENV: priorPath }
    state = { before, installed, owners: new Set() }
    const touched = []
    try {
      for (const key of KEYS) {
        touched.push(key)
        replace(env, key, [[key, installed[key]]])
      }
    } catch (error) {
      for (const key of touched.reverse()) replace(env, key, before[key])
      throw error
    }
    states.set(env, state)
  }
  const owner = Symbol('native-curl-owner')
  state.owners.add(owner)
  return {
    enabled: true,
    curlPath: state.installed.NUL_GUARD_NATIVE_CURL,
    dispose() {
      if (!state.owners.delete(owner) || state.owners.size) return
      restore(state, env)
      states.delete(env)
    }
  }
}
