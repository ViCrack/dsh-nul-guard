import path from 'node:path'

const keyOf = (dir) => path.win32.normalize(dir).replace(/\\+$/, '').toLowerCase()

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
  const emit = (result) => { try { report(result) } catch { /* Logging never rejects the background worker. */ } }

  const contains = (root, dir) => dir === root || dir.startsWith(root + '\\')
  const blocked = (key) => [...held.keys()].some((entry) => contains(entry, key) || contains(key, entry))

  function disarm() {
    if (timer !== undefined) clearTimer(timer)
    timer = undefined
  }

  function arm() {
    disarm()
    if (disposed || active) return
    const ready = [...pending.values()].filter((item) => !blocked(item.key))
    if (!ready.length) return
    const due = Math.min(...ready.map((item) => item.due))
    timer = setTimer(() => { timer = undefined; void pump() }, Math.max(0, due - now()))
    timer?.unref?.()
  }

  async function pump() {
    if (disposed || active) return
    const item = [...pending.values()].filter((entry) => !blocked(entry.key) && entry.due <= now())
      .sort((a, b) => a.due - b.due)[0]
    if (!item) { arm(); return }
    pending.delete(item.key)
    const controller = new AbortController()
    active = { key: item.key, controller }
    const abort = () => controller.abort()
    item.signal?.addEventListener('abort', abort, { once: true })
    try {
      if (!item.signal?.aborted && !disposed && await item.allowed()) {
        if (!controller.signal.aborted && !blocked(item.key)) {
          const result = await sweep(item.dir, {
            ...options, signal: controller.signal,
            authorize: () => !disposed && !controller.signal.aborted && !item.signal?.aborted && !blocked(item.key) && item.allowed() === true
          })
          if (!disposed) emit(result)
        }
      }
    } catch (error) {
      if (!disposed) emit({ root: item.dir, errors: [{ code: 'SWEEP_ERROR', message: String(error) }] })
    } finally {
      item.signal?.removeEventListener('abort', abort)
      if (disposed) { active = undefined; return }
      lastRun.delete(item.key)
      lastRun.set(item.key, now())
      while (lastRun.size > options.maxTracked) lastRun.delete(lastRun.keys().next().value)
      const dirty = pending.get(item.key)
      if (dirty) dirty.due = Math.max(dirty.due, now() + options.throttleMs)
      active = undefined
      arm()
    }
  }

  function schedule(dir, { allowed = () => false, signal } = {}) {
    if (disposed || signal?.aborted) return false
    const key = keyOf(dir)
    const previous = pending.get(key)
    if (!previous && pending.size >= options.maxPending) { dropped += 1; return false }
    const due = Math.max(now() + options.delayMs, (lastRun.get(key) ?? -Infinity) + options.throttleMs)
    // A burst coalesces into its first delayed run rather than postponing forever.
    pending.set(key, { key, dir, allowed, signal, due: previous ? Math.min(previous.due, due) : due })
    arm()
    return true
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
    if (active && blocked(active.key)) active.controller.abort()
    arm()
    let released = false
    return () => {
      if (released || disposed) return
      released = true
      const remaining = (held.get(key) ?? 1) - 1
      if (remaining > 0) held.set(key, remaining)
      else held.delete(key)
      for (const item of pending.values()) {
        if (contains(item.key, key) || contains(key, item.key)) item.due = Math.max(item.due, now() + options.delayMs)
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
  }

  return {
    schedule, hold, dispose,
    stats: () => ({ pending: pending.size, held: held.size, tracked: lastRun.size, running: Boolean(active), dropped, disposed })
  }
}
