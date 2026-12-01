import path from 'node:path'

const win = path.win32
const LOCAL_SHELL = /^(?:bash|ops[-_]bash|pwsh|ops[-_]pwsh|powershell|shell|exec)$/i

export const isLocalShell = (name) => typeof name === 'string' && LOCAL_SHELL.test(name)

/** Resolve only explicit Windows paths. Never borrow the plugin process cwd. */
export function resolveWindowsDirectory(raw, base) {
  if (typeof raw !== 'string' || !raw.trim() || /[\x00-\x1f"<>|*?]/.test(raw)) return undefined
  let candidate = raw
  const msys = /^\/([a-z])(?:\/(.*))?$/i.exec(candidate)
  if (msys) candidate = `${msys[1]}:\\${msys[2] ?? ''}`
  candidate = candidate.replaceAll('/', '\\')
  if (candidate.startsWith('\\\\.\\') || candidate.startsWith('\\\\?\\')) return undefined
  if (/^[a-z]:[^\\]/i.test(candidate) || /^[a-z]:$/i.test(candidate)) return undefined
  const absolute = /^[a-z]:\\/i.test(candidate) || /^\\\\[^\\]+\\[^\\]+(?:\\|$)/.test(candidate)
  if (!absolute) {
    if (candidate.startsWith('\\') || typeof base !== 'string') return undefined
    const root = resolveWindowsDirectory(base)
    if (!root) return undefined
    candidate = win.resolve(root, candidate)
  }
  const normalized = win.normalize(candidate)
  const tail = normalized.slice(win.parse(normalized).root.length)
  if (tail.includes(':') || tail.split('\\').some((part) => part && /[. ]$/.test(part))) return undefined
  const parsedRoot = win.parse(normalized).root
  return normalized === parsedRoot ? normalized : normalized.replace(/\\+$/, '')
}

export function sameOrInside(root, dir) {
  // Windows directories can opt into case sensitivity. A case-only spelling
  // difference must not widen workspace-write authorization to a sibling.
  const clean = (value) => win.normalize(value).replace(/\\+$/, '').replace(/^[a-z]:/i, (drive) => drive.toUpperCase())
  const parent = clean(root)
  const candidate = clean(dir)
  return candidate === parent || candidate.startsWith(parent + '\\')
}

/** Explicit workdir/cwd wins, relative to the captured session directory. */
export function commandDirectory(args, sessionDir) {
  for (const key of ['workdir', 'cwd', 'working_directory', 'workingDirectory']) {
    const value = args?.[key]
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) continue
    return resolveWindowsDirectory(value, sessionDir)
  }
  return resolveWindowsDirectory(sessionDir)
}

export function optionalService(ctx, name) {
  try { return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name] } catch { return undefined }
}

/** Host policy is authoritative; a requested elevation in tool args is not a grant. */
export function mayClean(ctx, agent, sessionDir, dir) {
  if (!dir || sameOrInside(dir, win.parse(dir).root)) return false
  try {
    const policy = optionalService(ctx, 'sandboxPolicy')?.resolve({ session: agent?.session })
    if (policy?.mode === 'danger-full-access') return true
    return policy?.mode === 'workspace-write' && Boolean(sessionDir) && sameOrInside(sessionDir, dir)
  } catch { return false }
}

/** Read the host's committed cwd from memory. Never validate/stat it on activity. */
export function sessionDirectory(ctx, agent, signal) {
  if (!agent || signal?.aborted) return undefined
  try {
    const service = optionalService(agent.ctx ?? ctx, 'workingDirectory')
    if (!service || typeof service.get !== 'function') return undefined
    return resolveWindowsDirectory(service.get(agent.session))
  } catch { return undefined }
}
