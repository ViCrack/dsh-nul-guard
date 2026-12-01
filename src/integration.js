import { createCleanupScheduler } from './scheduler.js'
import { sweepDeviceNames } from './sanitize.js'
import { commandDirectory, isLocalShell, mayClean, optionalService, resolveWindowsDirectory, sessionDirectory } from './workdirs.js'

// A forced/rejected failure can settle only the registry record while work
// still runs. Only completed/killed outcomes release directory holds.
const STOPPED = new Set(['completed', 'killed'])

/** Adapter for host lifecycle; injectable scheduler keeps tests off the real disk. */
export function mountCleanup(ctx, cfg, logger, dependencies = {}) {
  let disposed = false
  let unsubscribe
  const calls = new Map()
  const jobs = new Map()
  const deadAgents = new WeakSet()
  const visited = new WeakMap()
  const scheduler = (dependencies.schedulerFactory ?? createCleanupScheduler)(cfg.sanitize, {
    sweep: dependencies.sweep ?? sweepDeviceNames,
    report(result) {
      if (!cfg.sanitize.log) return
      if (result.removed?.length) logger.info(`已清理 ${result.removed.length} 个 NUL 文件（${result.root}）：${result.removed.map((item) => item.name).join(', ')}`)
      if (result.failed?.length || result.errors?.length) logger.warn(`NUL 清理有跳过或失败（${result.root}）；${[...(result.failed ?? []), ...(result.errors ?? [])].map((item) => item.code).join(', ')}`)
    }
  })
  const live = (agent) => !disposed && agent && !deadAgents.has(agent)

  function dispose() {
    if (disposed) return
    disposed = true
    scheduler.dispose()
    unsubscribe?.()
    calls.clear()
    jobs.clear()
  }

  function enqueue(record) {
    if (!live(record.agent)) return
    scheduler.schedule(record.dir, {
      signal: record.signal,
      allowed: () => live(record.agent) && mayClean(ctx, record.agent, record.sessionDir, record.dir)
    })
  }

  function settle(jobId) {
    const record = jobs.get(jobId)
    if (!record) return
    jobs.delete(jobId)
    record.release()
    enqueue(record)
  }

  function observeJobs() {
    const registry = optionalService(ctx, 'jobs')
    if (!unsubscribe && registry?.events?.subscribe) {
      unsubscribe = registry.events.subscribe({ owners: 'scope' }, (event) => {
        if (event.type === 'settled' && STOPPED.has(event.job?.status)) settle(event.job.id)
      })
    }
    return registry
  }

  async function capture(agent, signal, args) {
    if (!live(agent) || signal?.aborted) return undefined
    const sessionDir = await sessionDirectory(ctx, agent, signal)
    if (!sessionDir || !live(agent) || signal?.aborted) return undefined
    const dir = commandDirectory(args, sessionDir)
    if (!dir) return undefined
    return { agent, signal, sessionDir, dir }
  }

  async function prepare(exec) {
    if (!isLocalShell(exec?.name) || typeof exec.callId !== 'string' || calls.has(exec.callId)) return
    const record = await capture(exec.agent, exec.signal, exec.arguments)
    if (!record) return
    if (calls.size + jobs.size >= cfg.sanitize.maxTracked) {
      logger.warn('后台清理已停用：运行中的命令超过跟踪上限，保留文件以避免误删')
      dispose()
      return
    }
    record.release = scheduler.hold(record.dir)
    calls.set(exec.callId, record)
    try { observeJobs() } catch { /* Missing lifecycle evidence keeps background directories held. */ }
  }

  ctx.on('agent/pre-step', async (step, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    const record = await capture(step?.agent, step?.signal, {})
    if (!record || !mayClean(ctx, record.agent, record.sessionDir, record.dir)) return decision
    const key = record.dir.toLowerCase()
    if (visited.get(record.agent) !== key) {
      visited.set(record.agent, key)
      enqueue(record)
    }
    return decision
  })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    const record = calls.get(exec?.callId)
    if (!record) return decision
    calls.delete(exec.callId)
    const value = result?.value
    const actualBasis = resolveWindowsDirectory(value?.resolvedFrom)
    const actualDir = actualBasis && commandDirectory(exec.arguments, actualBasis)
    // The host basis controls permissions even when an absolute workdir stays the same.
    if (actualBasis) record.sessionDir = actualBasis
    if (actualDir && actualDir.toLowerCase() !== record.dir.toLowerCase()) {
      record.release()
      record.dir = actualDir
      record.release = scheduler.hold(actualDir)
    }
    if (value?.kind === 'background' || value?.kind === 'promoted' || exec.arguments?.run_in_background && value?.kind !== 'foreground' || value?.failure?.effectState === 'unknown') {
      const jobId = value?.jobId ?? value?.job_id
      if (typeof jobId === 'string') {
        jobs.set(jobId, record)
        // Subscribe before this get, covering both completion races without polling/output consumption.
        try {
          const registry = observeJobs()
          if (STOPPED.has(registry?.get(jobId, exec.agent?.id)?.status)) settle(jobId)
        } catch { /* No confirmed completion: retain the hold. */ }
      } else {
        // An opaque background tool cannot prove completion; keep its directory held.
        jobs.set(`unconfirmed:${exec.callId}`, record)
      }
    } else {
      record.release()
      if (decision.kind === 'accept') enqueue(record)
    }
    return decision
  })

  ctx.on('agent/disposed', ({ agent }) => {
    if (!agent) return
    deadAgents.add(agent)
    // Unknown in-flight effects stay held until plugin disposal or a proven job settlement.
  })
  if (typeof ctx.effect === 'function') ctx.effect(() => dispose)
  else ctx.on('dispose', dispose)
  return {
    prepare, dispose, scheduler,
    cancel(callId) {
      const record = calls.get(callId)
      calls.delete(callId)
      record?.release()
    }
  }
}
