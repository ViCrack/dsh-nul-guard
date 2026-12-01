import { createCleanupScheduler } from './scheduler.js'
import { sweepDeviceNames } from './sanitize.js'
import { commandDirectory, isLocalShell, mayClean, optionalService, resolveWindowsDirectory, sessionDirectory } from './workdirs.js'

// A forced/rejected failure can settle only the registry record while work
// still runs. Only completed/killed outcomes release directory holds.
const STOPPED = new Set(['completed', 'killed'])
const STARTUP_PAUSE = Symbol('unobserved-in-flight-cwd')

// EXIT_CODE means the process exited normally; opaque side effects do not
// mean it is still running. Keep unknown runner/timeout/cancellation outcomes held.
const exitedForeground = (value) => value?.kind === 'foreground' && value.failure?.code === 'EXIT_CODE'
  && Number.isSafeInteger(value.exitCode) && value.signal == null
  && value.error === undefined && value.permission === undefined && value.restriction === undefined
  && value.timedOut !== true && value.aborted !== true && value.cancelled !== true

/** Adapter for host lifecycle; injectable scheduler keeps tests off the real disk. */
export function mountCleanup(ctx, cfg, logger, dependencies = {}) {
  let disposed = false
  let unsubscribe
  const calls = new Map()
  const jobs = new Map()
  const turns = new Map()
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
    turns.clear()
  }

  function holdTurnDirectory(state, dir) {
    if (!dir || state.has(dir) || disposed) return
    if (state.size >= cfg.sanitize.maxTracked) { dispose(); return }
    state.set(dir, scheduler.hold(dir))
  }

  // Status transitions are synchronous. Take holds before any awaited hook,
  // including during model thinking, and release only after true driver idle.
  function observeActivity(agent, status = agent?.status) {
    if (!live(agent)) return
    if (status === 'idle') {
      const state = turns.get(agent)
      turns.delete(agent)
      for (const release of state?.values() ?? []) release()
      return
    }
    let state = turns.get(agent)
    if (!state) {
      if (turns.size >= cfg.sanitize.maxTracked) { dispose(); return }
      state = new Map()
      turns.set(agent, state)
    }
    const dir = sessionDirectory(ctx, agent)
    if (!dir) {
      // Unknown running scope cannot be proved disjoint from queued cleanup.
      dispose()
      return
    }
    holdTurnDirectory(state, resolveWindowsDirectory(agent.session?.header?.cwd))
    holdTurnDirectory(state, dir)
  }

  function trackRecord(record) {
    observeActivity(record.agent)
    const state = turns.get(record.agent)
    if (!state) return
    holdTurnDirectory(state, record.workspace)
    holdTurnDirectory(state, record.sessionDir)
    holdTurnDirectory(state, record.dir)
  }

  function holdCommand(record) {
    const releases = [...new Set([record.workspace, record.sessionDir, record.dir])].map((dir) => scheduler.hold(dir))
    return () => { for (const release of releases) release() }
  }

  function enqueue(record) {
    if (!live(record.agent)) return false
    return scheduler.schedule(record.dir, {
      owner: record.agent,
      signal: record.signal,
      workspaces: [record.workspace, record.sessionDir],
      allowed: () => {
        if (!live(record.agent) || record.agent.status !== 'idle' || turns.has(record.agent)) return false
        const currentDir = sessionDirectory(ctx, record.agent)
        // A queued target keeps its captured boundary and must still be inside
        // the current workspace when cleanup eventually runs. Both are memory reads.
        return Boolean(currentDir) && mayClean(ctx, record.agent, record.sessionDir, record.dir)
          && mayClean(ctx, record.agent, currentDir, record.dir)
      }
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

  function capture(agent, signal, args) {
    if (!live(agent) || signal?.aborted) return undefined
    const sessionDir = sessionDirectory(ctx, agent, signal)
    if (!sessionDir || !live(agent) || signal?.aborted) return undefined
    const dir = commandDirectory(args, sessionDir)
    if (!dir) return undefined
    // The immutable original project is an idle scope only, never a permission grant.
    const workspace = resolveWindowsDirectory(agent.session?.header?.cwd) ?? sessionDir
    const record = { agent, signal, sessionDir, dir, workspace }
    trackRecord(record)
    return live(agent) ? record : undefined
  }

  async function prepare(exec) {
    if (!isLocalShell(exec?.name) || typeof exec.callId !== 'string' || calls.has(exec.callId)) return
    const record = capture(exec.agent, exec.signal, exec.arguments)
    if (!record) return
    if (calls.size + jobs.size >= cfg.sanitize.maxTracked) {
      logger.warn('后台清理已停用：运行中的命令超过跟踪上限，保留文件以避免误删')
      dispose()
      return
    }
    record.release = holdCommand(record)
    calls.set(exec.callId, record)
    try { observeJobs() } catch { /* Missing lifecycle evidence keeps background directories held. */ }
  }

  ctx.on('agent/status', ({ agent, status }) => observeActivity(agent, status), { global: true })
  ctx.on('agent/created', ({ agent }) => { observeActivity(agent) }, { global: true })
  ctx.on('session/event', (session, event) => {
    if (disposed || event?.type !== 'working-directory/change') return
    const dir = resolveWindowsDirectory(event.data?.cwd)
    for (const [agent, state] of turns) {
      if (agent.session !== session) continue
      if (!dir) { dispose(); return }
      holdTurnDirectory(state, dir)
    }
  }, { global: true })

  ctx.on('agent/pre-step', async (step, next) => {
    observeActivity(step?.agent)
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    const record = capture(step?.agent, step?.signal, {})
    if (!record || !mayClean(ctx, record.agent, record.sessionDir, record.dir)) return decision
    const key = record.dir.toLowerCase()
    if (visited.get(record.agent) !== key && enqueue(record)) visited.set(record.agent, key)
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
    if (actualBasis && (actualBasis !== record.sessionDir || actualDir && actualDir !== record.dir)) {
      record.release()
      record.sessionDir = actualBasis
      if (actualDir) record.dir = actualDir
      record.release = holdCommand(record)
    }
    trackRecord(record)
    const unknownExecution = value?.failure?.effectState === 'unknown' && !exitedForeground(value)
    if (value?.kind === 'background' || value?.kind === 'promoted' || exec.arguments?.run_in_background && value?.kind !== 'foreground' || unknownExecution) {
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
    // AgentLoop disposal follows driver quiescence. This does not release
    // command/job holds: an unknown background effect may still be running.
    const state = turns.get(agent)
    turns.delete(agent)
    for (const release of state?.values() ?? []) release()
    deadAgents.add(agent)
  }, { global: true })
  if (typeof ctx.effect === 'function') ctx.effect(() => dispose)
  else ctx.on('dispose', dispose)
  // Subscribe first, then seed current drivers so a plugin reload cannot miss
  // another session already thinking/running in the same workspace.
  try {
    const registry = optionalService(ctx, 'agents')
    if (typeof registry?.list !== 'function') dispose()
    else for (const agent of registry.list()) {
      observeActivity(agent)
      const state = turns.get(agent)
      if (!disposed && state) state.set(STARTUP_PAUSE, scheduler.pause())
    }
  } catch { dispose() }
  return {
    prepare, dispose, scheduler,
    cancel(callId) {
      const record = calls.get(callId)
      calls.delete(callId)
      record?.release()
    }
  }
}
