/**
 * Bounded, asynchronous cleanup of the exact Windows basename nul only.
 *
 * File operations use extended paths and an injectable promises surface.
 * Path/identity checks narrow races but cannot make path-based unlink atomic.
 * Node's portable Stats API also cannot identify every Windows reparse tag.
 * Abort and duration limits are cooperative: an in-flight OS call must finish,
 * and an unlink already issued cannot be cancelled. No directory is enumerated.
 */

import { promises as nativeFs } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { DEVICE_NAME } from './rules.js'

// Fixed spellings also cover case-sensitive Windows directories without listing.
const NUL_NAMES = Object.freeze(['nul', 'nuL', 'nUl', 'nUL', 'Nul', 'NuL', 'NUl', 'NUL'])
const isNulName = (name) => typeof name === 'string' && /^[nN][uU][lL]$/.test(name)

const win = path.win32
const EXTENDED = '\\\\?\\'
// Tokens deliberately do not survive JSON serialization or a different fs adapter.
const credentials = new WeakMap()

class SafetyError extends Error {
  constructor(code, message, filePath) {
    super(message)
    this.code = code
    this.path = filePath
  }
}

class StopError extends SafetyError {}

function safeSegment(name) {
  return typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..'
    && !/[<>:"/\\|?*\x00-\x1f]/u.test(name) && !/[. ]$/u.test(name)
}

/** Exact single basename only: never an ADS, traversal, or path. */
export function isDeviceName(name) {
  return safeSegment(name) && DEVICE_NAME.test(name)
}

/** Parse without resolving relative paths or silently normalizing traversal. */
function windowsPath(input, allowExtended = true) {
  if (typeof input !== 'string' || input.length === 0) {
    throw new SafetyError('UNSAFE_PATH', 'An absolute Windows path is required', input)
  }
  let value = input.replace(/\//g, '\\')
  if (value.startsWith('\\\\.\\')) {
    throw new SafetyError('UNSAFE_NAMESPACE', 'Device namespaces are not allowed', input)
  }
  if (value.startsWith(EXTENDED)) {
    if (!allowExtended) throw new SafetyError('UNSAFE_NAMESPACE', 'A scan root must use an ordinary absolute path', input)
    value = value.slice(EXTENDED.length)
    if (/^UNC\\/i.test(value)) value = `\\\\${value.slice(4)}`
    else if (!/^[a-z]:\\/i.test(value)) {
      throw new SafetyError('UNSAFE_NAMESPACE', 'Only extended drive and UNC paths are supported', input)
    }
  }
  const drive = /^([a-z]):\\(.*)$/i.exec(value)
  const unc = /^\\\\([^\\]+)\\([^\\]+)(?:\\(.*))?$/u.exec(value)
  let anchor
  let tail
  if (drive) {
    anchor = `${drive[1].toUpperCase()}:\\`
    tail = drive[2]
  } else if (unc && safeSegment(unc[1]) && safeSegment(unc[2])) {
    anchor = `\\\\${unc[1]}\\${unc[2]}\\`
    tail = unc[3] ?? ''
  } else {
    throw new SafetyError('UNSAFE_PATH', 'An absolute drive or UNC filesystem path is required', input)
  }
  if (tail.endsWith('\\')) tail = tail.slice(0, -1)
  const parts = tail === '' ? [] : tail.split('\\')
  if (!parts.every(safeSegment)) throw new SafetyError('UNSAFE_PATH', 'Unsafe or ambiguous path segment', input)
  return { path: anchor + parts.join('\\'), anchor, parts }
}

/** Idempotent for supported extended paths; rejects Win32 device namespaces. */
export function toExtendedPath(filePath) {
  const parsed = windowsPath(filePath)
  return parsed.path.startsWith('\\\\')
    ? `${EXTENDED}UNC\\${parsed.path.slice(2)}`
    : EXTENDED + parsed.path
}

function scanRoot(root) {
  const parsed = windowsPath(root, false)
  if (parsed.parts.length === 0) throw new SafetyError('UNSAFE_ROOT', 'Volume and UNC share roots cannot be scanned', root)
  if (parsed.parts.some(isDeviceName)) throw new SafetyError('UNSAFE_ROOT', 'Device-name directories cannot be traversed', root)
  return parsed
}

function reportFor(root) {
  return { root, found: [], removed: [], failed: [], skipped: [], errors: [], scanned: 0, visited: 0, truncated: false, aborted: false }
}

function context(options) {
  const maxDurationMs = options.maxDurationMs ?? 250
  const minAgeMs = options.minAgeMs ?? 1000
  if (!Number.isFinite(maxDurationMs) || maxDurationMs < 0 || !Number.isFinite(minAgeMs) || minAgeMs < 0
    || (options.authorize !== undefined && typeof options.authorize !== 'function')
    || (options.now !== undefined && typeof options.now !== 'function')
    || (options.wallNow !== undefined && typeof options.wallNow !== 'function')) {
    const error = new Error('Invalid cleanup limits or callbacks')
    error.code = 'INVALID_OPTIONS'
    throw error
  }
  const now = options.now ?? (() => performance.now())
  const started = now()
  const ctx = {
    fs: options.fs?.promises ?? options.fs ?? nativeFs,
    platform: options.platform ?? process.platform,
    maxDurationMs, minAgeMs,
    wallNow: options.wallNow ?? Date.now,
    stopped: undefined,
    check() {
      if (ctx.stopped) throw ctx.stopped
      let code
      let message
      if (options.signal?.aborted) {
        code = 'ABORTED'; message = 'Cleanup was aborted'
      } else if (now() - started >= maxDurationMs) {
        code = 'TIME_LIMIT'; message = 'Cleanup duration budget was exhausted'
      } else if (options.authorize !== undefined) {
        let allowed = false
        try { allowed = options.authorize() === true } catch { /* fail closed */ }
        if (!allowed) { code = 'AUTHORIZATION_DENIED'; message = 'Cleanup is no longer authorized' }
      }
      if (code) {
        ctx.stopped = new StopError(code, message)
        throw ctx.stopped
      }
    }
  }
  return ctx
}

async function io(ctx, operation, filePath, action, checkAfter = true) {
  ctx.check()
  let value
  try { value = await action() } catch (error) {
    const failure = new Error(error instanceof Error ? error.message : String(error))
    failure.code = String(error?.code ?? 'UNKNOWN')
    failure.path = filePath
    failure.operation = operation
    throw failure
  }
  if (checkAfter) ctx.check()
  return value
}

function detail(error, filePath, operation) {
  return {
    path: error?.path ?? filePath,
    code: String(error?.code ?? 'UNKNOWN'),
    message: error instanceof Error ? error.message : String(error),
    ...(error?.operation || operation ? { operation: error?.operation ?? operation } : {})
  }
}

function record(report, error, filePath, operation) {
  const item = detail(error, filePath, operation)
  if (error instanceof StopError) {
    report.truncated = true
    if (error.code === 'ABORTED') report.aborted = true
    if (!report.skipped.some((entry) => entry.path === item.path && entry.code === item.code)) report.skipped.push(item)
  } else if (error instanceof SafetyError) report.skipped.push(item)
  else report.errors.push(item)
}

function reparse(stat) {
  if (stat.isSymbolicLink?.() === true || stat.isReparsePoint?.() === true || stat.reparsePoint === true) return true
  if (stat.reparseTag !== undefined && stat.reparseTag !== 0 && stat.reparseTag !== 0n) return true
  const attributes = stat.fileAttributes ?? stat.attributes
  return typeof attributes === 'bigint' ? (attributes & 0x400n) !== 0n
    : typeof attributes === 'number' && (attributes & 0x400) !== 0
}

function objectIdentity(stat, filePath) {
  if (typeof stat.dev !== 'bigint' || stat.dev < 0n || typeof stat.ino !== 'bigint' || stat.ino <= 0n) {
    throw new SafetyError('WEAK_IDENTITY', 'A nonzero bigint inode and bigint device are required', filePath)
  }
  return { dev: stat.dev.toString(), ino: stat.ino.toString() }
}

function sameIdentity(left, right) {
  return Object.keys(left).every((key) => left[key] === right[key])
}

function metadataPath(filePath) {
  // Volume/share anchors contain no device-name component. On the tested
  // Windows runtime, lstat of an extended drive root fails with EISDIR.
  return windowsPath(filePath).parts.length === 0 ? filePath : toExtendedPath(filePath)
}

async function lstat(ctx, filePath) {
  return io(ctx, 'lstat', filePath, () => ctx.fs.lstat(metadataPath(filePath), { bigint: true }))
}

async function realpath(ctx, filePath) {
  const resolved = await io(ctx, 'realpath', filePath, () => ctx.fs.realpath(metadataPath(filePath)))
  // Fail closed on alias/case differences too; case-sensitive Windows folders
  // must not be treated as interchangeable paths.
  if (windowsPath(resolved).path !== filePath) {
    throw new SafetyError('PATH_REDIRECTED', 'realpath did not match the validated lexical path', filePath)
  }
}

function directoryIdentity(stat, filePath) {
  if (reparse(stat)) throw new SafetyError('REPARSE_POINT', 'Linked or reparse directories are skipped', filePath)
  if (stat.isDirectory?.() !== true) throw new SafetyError('NOT_DIRECTORY', 'Expected a real directory', filePath)
  return objectIdentity(stat, filePath)
}

async function directorySnapshot(ctx, filePath, expected) {
  const before = directoryIdentity(await lstat(ctx, filePath), filePath)
  if (expected && !sameIdentity(expected, before)) throw new SafetyError('DIRECTORY_CHANGED', 'Directory identity changed', filePath)
  await realpath(ctx, filePath)
  const after = directoryIdentity(await lstat(ctx, filePath), filePath)
  if (!sameIdentity(before, after)) throw new SafetyError('DIRECTORY_CHANGED', 'Directory changed during validation', filePath)
  return Object.freeze({ path: filePath, identity: Object.freeze(after) })
}

async function rootChain(ctx, parsed) {
  const chain = [await directorySnapshot(ctx, parsed.anchor)]
  for (let index = 1; index <= parsed.parts.length; index += 1) {
    chain.push(await directorySnapshot(ctx, parsed.anchor + parsed.parts.slice(0, index).join('\\')))
  }
  return chain
}

async function validateChain(ctx, chain) {
  for (const directory of chain) await directorySnapshot(ctx, directory.path, directory.identity)
}

function fileIdentity(ctx, stat, filePath) {
  if (reparse(stat)) throw new SafetyError('REPARSE_POINT', 'Linked or reparse files are skipped', filePath)
  if (stat.isFile?.() !== true) throw new SafetyError('NOT_REGULAR_FILE', 'Only ordinary files may be removed', filePath)
  const identity = objectIdentity(stat, filePath)
  if (stat.nlink !== 1n) throw new SafetyError('UNSAFE_LINK_COUNT', 'A file must have exactly one verified hard link', filePath)
  for (const key of ['size', 'mtimeNs', 'ctimeNs']) {
    if (typeof stat[key] !== 'bigint' || (key === 'size' && stat[key] < 0n)) {
      throw new SafetyError('WEAK_IDENTITY', `Missing bigint ${key}`, filePath)
    }
    identity[key] = stat[key].toString()
  }
  if (ctx.minAgeMs > 0) {
    const age = ctx.wallNow() - Number(stat.mtimeNs / 1000000n)
    if (!Number.isFinite(age) || age < ctx.minAgeMs) throw new SafetyError('FILE_TOO_RECENT', 'File modification time is too recent or in the future', filePath)
  }
  return identity
}

async function inspectFile(ctx, filePath, expected) {
  const before = fileIdentity(ctx, await lstat(ctx, filePath), filePath)
  if (expected && !sameIdentity(expected, before)) throw new SafetyError('FILE_CHANGED', 'File identity or metadata changed', filePath)
  await realpath(ctx, filePath)
  const after = fileIdentity(ctx, await lstat(ctx, filePath), filePath)
  if (!sameIdentity(before, after)) throw new SafetyError('FILE_CHANGED', 'File changed during validation', filePath)
  return after
}

async function scanInto(root, ctx, report) {
  if (ctx.platform !== 'win32') throw new SafetyError('UNSUPPORTED_PLATFORM', 'Cleanup is Windows-only', root)
  const parsed = scanRoot(root)
  report.root = parsed.path
  let chain
  const seen = new Set()
  for (const name of NUL_NAMES) {
    ctx.check()
    const full = win.join(parsed.path, name)
    report.scanned += 1
    report.visited = report.scanned
    let stat
    try { stat = await lstat(ctx, full) } catch (error) {
      if (error instanceof StopError) throw error
      if (error?.code !== 'ENOENT') record(report, error, full, 'probe')
      continue
    }
    try {
      const probed = fileIdentity(ctx, stat, full)
      const key = `${probed.dev}:${probed.ino}`
      if (seen.has(key)) continue
      // The common no-nul case costs exactly eight lstat calls. Ancestor
      // verification is deferred until a possible file exists; probing grants
      // no deletion authority and never enumerates a directory.
      if (!chain) chain = await rootChain(ctx, parsed)
      await validateChain(ctx, chain)
      const resolved = await io(ctx, 'realpath', full, () => ctx.fs.realpath(toExtendedPath(full)))
      const canonical = windowsPath(resolved).path
      if (win.dirname(canonical) !== parsed.path || !isNulName(win.basename(canonical))) {
        throw new SafetyError('PATH_REDIRECTED', 'Only basename case aliases within the exact verified parent are accepted', full)
      }
      const identity = await inspectFile(ctx, canonical, probed)
      await validateChain(ctx, chain)
      const expected = Object.freeze(identity)
      credentials.set(expected, { root: parsed.path, path: canonical, chain, fs: ctx.fs })
      report.found.push(Object.freeze({ path: canonical, name: win.basename(canonical), root: parsed.path, expected }))
      seen.add(key)
    } catch (error) {
      if (error instanceof StopError) throw error
      record(report, error, full, 'verify')
    }
  }
  ctx.check()
}

/**
 * @typedef {object} ScanOptions
 * @property {object} [fs] promises surface: lstat, realpath, unlink (or fs.promises)
 * @property {string} [platform] defaults to process.platform; win32 may be injected in tests
 * Fixed scope: exact nul basename, eight case spellings, immediate root only.
 * @property {number} [maxDurationMs=250] cooperative total budget, including deletion in sweep
 * @property {number} [minAgeMs=1000] minimum mtime age; zero disables this extra guard
 * @property {AbortSignal} [signal]
 * @property {() => boolean} [authorize] synchronous current permission check; only true permits work
 * @property {() => number} [now] monotonic millisecond clock, for tests
 * @property {() => number} [wallNow] epoch millisecond clock, for minAgeMs tests
 */

/**
 * @param {string} root ordinary absolute Windows directory; all ancestors must be real directories
 * @param {ScanOptions} [options]
 * @returns {Promise<object>} root/found/removed/failed/skipped/errors/scanned/visited/truncated/aborted.
 * found entries contain {path,name,root,expected}; expected is a one-use in-process
 * capability, with JSON-safe dev/ino/size/mtimeNs/ctimeNs diagnostic strings.
 */
export async function scanDeviceNames(root, options = {}) {
  const report = reportFor(root)
  try { await scanInto(root, context(options), report) } catch (error) { record(report, error, report.root, 'scan') }
  return report
}

async function removeWithContext(filePath, options, ctx) {
  if (ctx.platform !== 'win32') throw new SafetyError('UNSUPPORTED_PLATFORM', 'Cleanup is Windows-only', filePath)
  ctx.check()
  const root = scanRoot(options.root).path
  const target = windowsPath(filePath).path
  if (!isNulName(win.basename(target))) throw new SafetyError('NOT_NUL_NAME', 'Only the exact nul basename may be removed', target)
  if (win.dirname(target) !== root) throw new SafetyError('OUTSIDE_ROOT', 'Target must be an immediate child of the verified root', target)
  const proof = credentials.get(options.expected)
  if (!proof || proof.root !== root || proof.path !== target || proof.fs !== ctx.fs) {
    throw new SafetyError('UNVERIFIED_CANDIDATE', 'Use the original expected object returned by a scan with the same fs adapter', target)
  }
  credentials.delete(options.expected)
  await validateChain(ctx, proof.chain)
  await inspectFile(ctx, target, options.expected)
  await validateChain(ctx, proof.chain)
  const finalIdentity = fileIdentity(ctx, await lstat(ctx, target), target)
  if (!sameIdentity(options.expected, finalIdentity)) throw new SafetyError('FILE_CHANGED', 'File changed before unlink', target)
  // There remains a race after this final validation. Portable path-based APIs
  // cannot guarantee an atomic identity-conditional unlink on Windows.
  await io(ctx, 'unlink', target, () => ctx.fs.unlink(toExtendedPath(target)), false)
  return { ok: true }
}

/**
 * @param {string} filePath
 * @param {ScanOptions & {root: string, expected: object}} options
 * @returns {Promise<{ok:true}|{ok:false,skipped:boolean,code:string,message:string,path?:string,operation?:string}>}
 * Rejected paths/identities are skipped; filesystem failures have skipped:false.
 */
export async function removeDeviceEntry(filePath, options = {}) {
  try { return await removeWithContext(filePath, options, context(options)) } catch (error) {
    return { ok: false, skipped: error instanceof SafetyError, ...detail(error, filePath) }
  }
}

/** Same report as scan, with removed/failed filled and the shared budget preserved. */
export async function sweepDeviceNames(root, options = {}) {
  const report = reportFor(root)
  let ctx
  try {
    ctx = context(options)
    await scanInto(root, ctx, report)
  } catch (error) { record(report, error, report.root, 'scan') }
  if (!ctx) return report
  for (const entry of report.found) {
    try {
      await removeWithContext(entry.path, { root: report.root, expected: entry.expected }, ctx)
      report.removed.push({ path: entry.path, name: entry.name })
    } catch (error) {
      const item = { ...detail(error, entry.path), name: entry.name }
      if (error instanceof SafetyError) {
        report.skipped.push(item)
        if (error instanceof StopError) {
          report.truncated = true
          if (error.code === 'ABORTED') report.aborted = true
        }
      } else {
        report.failed.push(item)
        report.errors.push({ ...item, operation: error?.operation ?? 'remove' })
      }
    }
  }
  // Observe a stop that arrived during the final unlink without misreporting
  // that already-issued deletion as a failure.
  if (!ctx.stopped && ctx.platform === 'win32') {
    try { ctx.check() } catch (error) { record(report, error, report.root, 'complete') }
  }
  return report
}
