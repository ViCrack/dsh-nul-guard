/**
 * Windows device-name sweep.
 *
 * A file literally named `nul`, `con`, `aux`, `prn`, `com1`…`lpt9` (with or
 * without an extension) is legal *on disk* but unusable through every Win32
 * path API: `ls` shows nothing, `rm` and `del` may silently succeed without
 * removing it, and `File.Delete` cannot even open it. Node's `unlink` is the
 * exception, because it hands the string to `DeleteFileW` untouched — but only
 * when the path carries the `\\?\` prefix that disables normalisation.
 *
 * Everything is injectable so the logic can be tested without creating such a
 * file on the test machine.
 *
 * @module dsh-nul-guard/sanitize
 */

import { readdirSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { DEVICE_NAME } from './rules.js'

/** Directories that are never worth walking into. */
export const DEFAULT_SKIP_DIRS = Object.freeze(['.git', 'node_modules', '.pnpm-store', '.cache'])

/** @param {string} name bare entry name */
export function isDeviceName(name) {
  return typeof name === 'string' && DEVICE_NAME.test(name)
}

/**
 * Turn an absolute path into the extended-length form Node needs to reach an
 * entry whose name the Win32 layer refuses to resolve.
 * @param {string} filePath
 * @param {typeof path.win32} [helper]
 */
export function toExtendedPath(filePath, helper = path.win32) {
  const resolved = helper.resolve(String(filePath))
  if (resolved.startsWith('\\\\')) return `\\\\?\\UNC\\${resolved.slice(2)}`
  return `\\\\?\\${resolved}`
}

/**
 * @typedef {object} ScanOptions
 * @property {object} [fs] minimal fs surface (`readdirSync`), for tests
 * @property {number} [depth] directory levels below `root` to walk (default 3)
 * @property {number} [maxEntries] stop after visiting this many entries (default 5000)
 * @property {readonly string[]} [skipDirs] directory names not to descend into
 */

/**
 * Find entries whose name is a reserved device name.
 * @param {string} root absolute directory
 * @param {ScanOptions} [options]
 * @returns {{ root: string, found: { path: string, name: string }[], visited: number, errors: { path: string, message: string }[], truncated: boolean }}
 */
export function scanDeviceNames(root, options = {}) {
  const {
    fs = { readdirSync },
    depth = 3,
    maxEntries = 5000,
    skipDirs = DEFAULT_SKIP_DIRS
  } = options
  const skip = new Set(skipDirs)
  const found = []
  const errors = []
  let visited = 0
  let truncated = false

  const walk = (current, level) => {
    if (truncated || level > depth) return
    let entries
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch (error) {
      errors.push({ path: current, message: error instanceof Error ? error.message : String(error) })
      return
    }
    for (const entry of entries) {
      if (visited >= maxEntries) { truncated = true; return }
      visited += 1
      const full = path.join(current, entry.name)
      if (isDeviceName(entry.name)) { found.push({ path: full, name: entry.name }); continue }
      if (entry.isDirectory() && !entry.isSymbolicLink() && !skip.has(entry.name)) walk(full, level + 1)
    }
  }

  walk(path.resolve(root), 1)
  return { root: path.resolve(root), found, visited, errors, truncated }
}

/**
 * Remove one reserved-name entry.
 * @param {string} filePath
 * @param {{ fs?: object, platform?: string, helper?: typeof path.win32 }} [options]
 * @returns {{ ok: true } | { ok: false, code: string, message: string }}
 */
export function removeDeviceEntry(filePath, options = {}) {
  const { fs = { unlinkSync }, platform = process.platform, helper = path.win32 } = options
  const target = platform === 'win32' ? toExtendedPath(filePath, helper) : String(filePath)
  try {
    fs.unlinkSync(target)
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      code: error && error.code ? String(error.code) : 'UNKNOWN',
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

/**
 * Scan then delete, reporting both sides.
 * @param {string} root
 * @param {ScanOptions & { platform?: string, fs?: object }} [options]
 * @returns {{ root: string, removed: { path: string, name: string }[], failed: { path: string, name: string, code: string, message: string }[], scanned: number, truncated: boolean }}
 */
export function sweepDeviceNames(root, options = {}) {
  const { platform = process.platform } = options
  const scan = scanDeviceNames(root, options)
  const removeFs = options.fs !== undefined && typeof options.fs.unlinkSync === 'function'
    ? options.fs
    : undefined
  const removed = []
  const failed = []
  for (const entry of scan.found) {
    const result = removeDeviceEntry(entry.path, { platform, fs: removeFs })
    if (result.ok) removed.push(entry)
    else failed.push({ ...entry, code: result.code, message: result.message })
  }
  return { root: scan.root, removed, failed, scanned: scan.visited, truncated: scan.truncated }
}
