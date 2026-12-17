import path from 'node:path'

const keyOf = (dir) => path.win32.normalize(dir).replace(/\\+$/, '').replace(/^[a-z]:/i, (drive) => drive.toUpperCase())
const overlapKey = (dir) => keyOf(dir).toLowerCase()

/** One bounded asynchronous worker for every session using this plugin instance. */
export function createCleanupScheduler(options, dependencies) {
  const { sweep, report = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = dependencies
  const pending = new Map()
  const lastRun = new Map()
  const held = new Map()
  let active
  let timer
  let disposed = false
  let dropped = 0
  let paused = 0
  const defaultOwner = Symbol('unowned-request')
  const eligible = (source) => {
    try { return !source.signal?.aborted && source.allowed() === true } catch { return false }
  }
  const dueAfterActivity = (key, previous = -Infinity) => Math.max(previous, now() + options.delayMs, (lastRun.get(key) ?? -Infinity) + options.throttleMs)
  const emit = (result) => { try { report(result) } catch { /* Logging never rejects the background worker. */ } }

  const contains = (root, dir) => dir === root || dir.startsWith(root + '\\')
  // Queue keys preserve case so case-sensitive directories are not coalesced;
  // overlap checks stay case-insensitive to avoid widening cleanup while a
  // command holds a path on the default Windows filesystem.
  const overlaps = (a, b) => {
    const left = overlapKey(a)
    const right = overlapKey(b)
    return contains(left, right) || contains(right, left)
  }
  const blocked = (item) => paused > 0 || [...held.keys()].some((entry) => overlaps(entry, item.key) || [...item.workspaces].some((scope) => overlaps(entry, scope)))

  function disarm() {
    if (timer !== undefined) clearTimer(timer)
    timer = undefined
  }

  function arm() {
    disarm()
    if (disposed || active) return
    const ready = [...pending.values()].filter((item) => !blocked(item))
    if (!ready.length) return
    const due = Math.min(...ready.map((item) => item.due))
    timer = setTimer(() => { timer = undefined; void pump() }, Math.max(0, due - now()))
    timer?.unref?.()
  }

  async function pump() {
    if (disposed || active) return
    const item = [...pending.values()].filter((entry) => !blocked(entry) && entry.due <= now())
      .sort((a, b) => a.due - b.due)[0]
    if (!item) { arm(); return }
    pending.delete(item.key)
    const controller = new AbortController()
    active = { item, controller }
    const abort = () => controller.abort()
    let source
    let checked = false
    try {
      source = [...item.sources.values()].find(eligible)
      source?.signal?.addEventListener('abort', abort, { once: true })
      if (source && !disposed && !controller.signal.aborted && !blocked(item)) {
        // Keep the exact path and grant from one owner for this entire check.
        // Another owner's cancellation must not cancel this owner's request.
        checked = true
        const result = await sweep(source.dir, {
          ...options, signal: controller.signal,
          authorize: () => !disposed && !controller.signal.aborted && !blocked(item) && eligible(source)
        })
        if (!disposed) emit(result)
      }
    } catch (error) {
      if (!disposed) emit({ root: source?.dir ?? item.dir, errors: [{ code: 'SWEEP_ERROR', message: String(error) }] })
    } finally {
      source?.signal?.removeEventListener('abort', abort)
      if (disposed) { active = undefined; return }
      if (checked) {
        lastRun.delete(item.key)
        lastRun.set(item.key, now())
        while (lastRun.size > options.maxTracked) lastRun.delete(lastRun.keys().next().value)
        const dirty = pending.get(item.key)
        if (dirty) dirty.due = Math.max(dirty.due, now() + options.throttleMs)
      }
      if (source && (controller.signal.aborted || !eligible(source)) && [...item.sources.values()].some(eligible)) retain(item)
      active = undefined
      arm()
    }
  }

  function schedule(dir, { owner = defaultOwner, allowed = () => false, signal, workspace = dir, workspaces: scopes = [workspace] } = {}) {
    if (disposed || signal?.aborted) return false
    const key = keyOf(dir)
    const previous = pending.get(key)
    if (!previous && pending.size >= options.maxPending) { dropped += 1; return false }
    const sources = new Map(previous?.sources)
    if (!sources.has(owner) && sources.size >= options.maxTracked) { dropped += 1; return false }
    sources.set(owner, { dir, allowed, signal })
    const workspaces = new Set(previous?.workspaces)
    for (const scope of scopes) workspaces.add(keyOf(scope))
    if (workspaces.size > options.maxTracked) { dropped += 1; dispose(); return false }
    // Replace this owner's prior request, retaining other owners and every busy scope.
    pending.set(key, { key, dir, sources, workspaces, due: dueAfterActivity(key, previous?.due) })
    arm()
    return true
  }

  function retain(item) {
    if (disposed) return
    const queued = pending.get(item.key)
    if (!queued && pending.size >= options.maxPending) { dropped += 1; return }
    const sources = new Map(queued?.sources)
    for (const [owner, source] of item.sources) {
      if (sources.has(owner) || source.signal?.aborted) continue
      if (sources.size >= options.maxTracked) { dropped += 1; continue }
      sources.set(owner, source)
    }
    if (!sources.size) return
    const workspaces = new Set([...item.workspaces, ...(queued?.workspaces ?? [])])
    if (workspaces.size > options.maxTracked) { dropped += 1; dispose(); return }
    pending.set(item.key, { ...item, sources, workspaces, due: dueAfterActivity(item.key, queued?.due) })
    arm()
  }

  function interrupt() {
    if (active && blocked(active.item) && !active.controller.signal.aborted) {
      active.controller.abort()
      // A new turn can interrupt a check with no subsequent command. Retain
      // one dirty item so its next idle window still gets a chance to clean.
      retain(active.item)
    }
  }

  // Startup may miss an already-running tool's explicit cwd. Temporarily
  // pause all cleanup until that pre-existing driver reaches idle.
  function pause() {
    if (disposed) return () => {}
    if (paused >= options.maxTracked) { dropped += 1; dispose(); return () => {} }
    paused++
    interrupt()
    arm()
    let released = false
    return () => {
      if (released || disposed) return
      released = true
      paused--
      for (const item of pending.values()) item.due = Math.max(item.due, now() + options.delayMs)
      arm()
    }
  }

  function hold(dir) {
    if (disposed) return () => {}
    const key = keyOf(dir)
    if (!held.has(key) && held.size >= options.maxTracked) {
      // Stop all cleanup if we cannot remember every running command safely.
      dropped += 1
      dispose()
      return () => {}
    }
    held.set(key, (held.get(key) ?? 0) + 1)
    interrupt()
    arm()
    let released = false
    return () => {
      if (released || disposed) return
      released = true
      const remaining = (held.get(key) ?? 1) - 1
      if (remaining > 0) held.set(key, remaining)
      else held.delete(key)
      for (const item of pending.values()) {
        if (overlaps(item.key, key) || [...item.workspaces].some((scope) => overlaps(scope, key))) item.due = Math.max(item.due, now() + options.delayMs)
      }
      arm()
    }
  }

  function dispose() {
    disposed = true
    disarm()
    active?.controller.abort()
    pending.clear()
    held.clear()
    lastRun.clear()
    paused = 0
  }

  return {
    schedule, hold, pause, dispose,
    stats: () => ({ pending: pending.size, held: held.size, paused, tracked: lastRun.size, running: Boolean(active), dropped, disposed })
  }
}
