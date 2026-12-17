import assert from 'node:assert/strict'
import { it } from 'node:test'
import { apply as install, commandOf, name, version } from '../index.js'
const apply = (ctx, config, dependencies = {}) => install(ctx, config, { platform: 'win32', ...dependencies })
import { resolveConfig } from '../src/config.js'
import { createCleanupScheduler } from '../src/scheduler.js'

function createCtx(extra = {}) {
  const handlers = new Map()
  const logs = []
  const disposers = []
  return {
    handlers, logs, disposers,
    agents: { list: () => [] },
    on(event, handler) { handlers.set(event, handler); return () => handlers.delete(event) },
    effect(setup) { disposers.push(setup()) },
    logger: { info: (message) => logs.push(['info', message]), warn: (message) => logs.push(['warn', message]) },
    ...extra
  }
}
const allow = async () => ({ kind: 'allow' })
const accept = async () => ({ kind: 'accept' })
const enter = async () => ({ kind: 'enter', messages: [] })

it('exports plugin identity, mounts Windows cleanup, and supports disabling each half', () => {
  assert.equal(name, 'dsh-nul-guard')
  assert.equal(version, '0.4.0')
  const ctx = createCtx()
  apply(ctx, {}, { platform: 'win32' })
  for (const key of ['tools/pre-execute', 'tools/post-execute', 'agent/pre-step']) assert.equal(typeof ctx.handlers.get(key), 'function')
  for (const dispose of ctx.disposers) dispose()
  const off = createCtx()
  apply(off, { enabled: false })
  assert.equal(off.handlers.size, 0)
  const rulesOnly = createCtx()
  apply(rulesOnly, { sanitize: { enabled: false } })
  assert.deepEqual([...rulesOnly.handlers.keys()], ['tools/pre-execute'])
})

it('enables native curl only on explicit opt-in and disposes its process environment lease', () => {
  let installed = 0, disposed = 0
  const nativeCurlInstaller = ({ platform }) => {
    assert.equal(platform, 'win32')
    installed++
    return { curlPath: 'C:/Windows/System32/curl.exe', dispose() { disposed++ } }
  }
  for (const nativeCurl of [undefined, true, {}, { enabled: 'true' }, { enabled: false }]) {
    const ctx = createCtx()
    apply(ctx, { sanitize: { enabled: false }, nativeCurl }, { nativeCurlInstaller })
    assert.equal(ctx.disposers.length, 0)
  }
  assert.equal(installed, 0)
  const ctx = createCtx()
  apply(ctx, { sanitize: { enabled: false }, nativeCurl: { enabled: true } }, { nativeCurlInstaller })
  assert.equal(installed, 1)
  assert.equal(ctx.disposers.length, 1)
  assert.match(ctx.logs[0][1], /Bash 原生 curl/)
  ctx.disposers[0]()
  assert.equal(disposed, 1)
  const off = createCtx()
  apply(off, { enabled: false, nativeCurl: { enabled: true } }, { nativeCurlInstaller })
  const linux = createCtx()
  apply(linux, { nativeCurl: { enabled: true } }, { platform: 'linux', nativeCurlInstaller })
  assert.equal(installed, 1)
})

it('keeps prevention active when optional native curl initialization fails', async () => {
  const ctx = createCtx()
  apply(ctx, { sanitize: { enabled: false }, nativeCurl: { enabled: true } }, {
    nativeCurlInstaller() { throw new Error('missing system curl') }
  })
  assert.ok(ctx.logs.some(([level, message]) => level === 'warn' && message.includes('missing system curl')))
  assert.equal((await ctx.handlers.get('tools/pre-execute')({ name: 'ops_bash', arguments: { command: 'rm -rf /' } }, allow)).kind, 'deny')
})

it('waits for lifecycle services without disabling prevention and remounts cleanup on recovery', async () => {
  let load
  let cleanups = 0
  const ctx = createCtx({ inject(deps, callback) {
    assert.deepEqual(deps, ['agents', 'workingDirectory'])
    load = callback
  } })
  apply(ctx, {}, { schedulerFactory: () => ({ dispose() { cleanups++ } }) })
  assert.deepEqual([...ctx.handlers.keys()], ['tools/pre-execute'])
  const bad = { name: 'ops_bash', arguments: { command: 'curl -o NUL URL' } }
  assert.equal((await ctx.handlers.get('tools/pre-execute')(bad, allow)).kind, 'deny')
  for (let n = 0; n < 2; n++) {
    const scope = createCtx()
    load(scope)
    assert.equal(typeof scope.handlers.get('agent/status'), 'function')
    for (const dispose of scope.disposers) dispose()
    assert.equal((await ctx.handlers.get('tools/pre-execute')(bad, allow)).kind, 'deny')
  }
  assert.equal(cleanups, 2)
})

it('denies destructive commands with an actionable reason and never calls downstream', async () => {
  const ctx = createCtx()
  apply(ctx, { sanitize: { enabled: false } })
  const decision = await ctx.handlers.get('tools/pre-execute')({ name: 'ops_bash', arguments: { command: 'rm -rf /' } }, () => assert.fail('dispatched'))
  assert.equal(decision.kind, 'deny')
  assert.match(decision.reason, /规则：rm-recursive-root/)
  assert.match(decision.reason, /建议：/)
})

it('denies PowerShell HOME assignment and recursive HOME deletion before dispatch', async () => {
  const ctx = createCtx()
  apply(ctx, { sanitize: { enabled: false } })
  const pre = ctx.handlers.get('tools/pre-execute')
  for (const name of ['pwsh', 'powershell']) {
    const assigned = await pre({ name, arguments: { command: '$home = "C:\\workspace\\fakehome"; Remove-Item $home -Recurse -Force' } }, () => assert.fail('dispatched'))
    assert.equal(assigned.kind, 'deny')
    assert.match(assigned.reason, /powershell-readonly-home-assignment/)
    const deleted = await pre({ name, arguments: { command: 'Remove-Item -Recurse -Force $HOME' } }, () => assert.fail('dispatched'))
    assert.equal(deleted.kind, 'deny')
    assert.match(deleted.reason, /powershell-root-delete/)
  }
})

it('does nothing on non-Windows, including custom/destructive rules and filesystem services', () => {
  for (const platform of ['linux', 'darwin', 'freebsd']) {
    const ctx = createCtx({ get() { assert.fail('non-Windows must not resolve host services') } })
    apply(ctx, { customRules: [{ id: 'invalid' }] }, { platform, schedulerFactory() { assert.fail('created scheduler') } })
    assert.equal(ctx.handlers.size, 0)
    assert.equal(ctx.disposers.length, 0)
    assert.equal(ctx.logs.length, 0)
  }
})

it('denies Windows NUL output without mutating recorded arguments', async () => {
  const ctx = createCtx()
  apply(ctx, { sanitize: { enabled: false } })
  const exec = Object.freeze({ name: 'ops_bash', arguments: Object.freeze({ command: 'curl -s -o /dev/null https://example.com' }) })
  assert.equal((await ctx.handlers.get('tools/pre-execute')(exec, allow)).kind, 'deny')
  assert.equal(exec.arguments.command, 'curl -s -o /dev/null https://example.com')
})

it('ignores non-shell tools and allows safe shell commands', async () => {
  const ctx = createCtx()
  apply(ctx, { sanitize: { enabled: false } })
  const pre = ctx.handlers.get('tools/pre-execute')
  assert.equal((await pre({ name: 'read', arguments: { command: 'rm -rf /' } }, allow)).kind, 'allow')
  assert.equal((await pre({ name: 'ops-bash', arguments: { command: 'git status' } }, allow)).kind, 'allow')
})

it('honors disabled and custom rules, including explicitly configured remote tools', async () => {
  const ctx = createCtx()
  apply(ctx, { sanitize: { enabled: false }, disabledRules: ['rm-recursive-root'], customRules: [{ id: 'no-drop', pattern: 'drop\\s+database', title: '禁止删库' }] })
  const pre = ctx.handlers.get('tools/pre-execute')
  assert.equal((await pre({ name: 'bash', arguments: { command: 'rm -rf /' } }, allow)).kind, 'allow')
  assert.match((await pre({ name: 'bash', arguments: { command: 'psql -c "drop database prod"' } }, allow)).reason, /no-drop/)
  const remote = createCtx()
  apply(remote, { sanitize: { enabled: false }, shellToolPattern: 'execute_command$' })
  assert.equal((await remote.handlers.get('tools/pre-execute')({ name: 'mcp__jumpserver__execute_command', arguments: { command: 'mkfs.ext4 /dev/sdb' } }, allow)).kind, 'deny')
})

it('reports config errors and extracts only nonempty command fields', () => {
  const ctx = createCtx()
  apply(ctx, { sanitize: { enabled: false }, disabledRules: ['nope'], customRules: [{ id: 'broken' }] })
  assert.ok(ctx.logs.some(([, message]) => message.includes('nope')))
  assert.ok(ctx.logs.some(([, message]) => message.includes('自定义规则被忽略')))
  const cfg = resolveConfig()
  assert.equal(commandOf({ name: 'pwsh', arguments: { script: 'Get-ChildItem' } }, cfg), 'Get-ChildItem')
  for (const exec of [undefined, { name: 'bash', arguments: null }, { name: 'bash', arguments: { command: ' ' } }, { name: 'read', arguments: { command: 'ls' } }]) assert.equal(commandOf(exec, cfg), undefined)
})

function cleanupFixture(admit = () => true) {
  let mode = 'workspace-write'
  let cwd = 'E:\\repo'
  const scheduled = [], held = [], released = []
  const agent = { id: 'a', session: {}, status: 'idle' }
  let jobListener
  let jobStatus = 'running'
  let unsubscribed = 0
  const ctx = createCtx({
    workingDirectory: {
      get(session) { assert.equal(session, agent.session); return cwd },
      ensure() { assert.fail('activity must never validate the directory on disk') }
    },
    sandboxPolicy: { resolve: ({ session }) => { assert.equal(session, agent.session); return { mode } } },
    jobs: {
      get(id, owner) { assert.match(id, /^bash-/); assert.equal(owner, agent.id); return { status: jobStatus } },
      events: { subscribe(filter, callback) { assert.deepEqual(filter, { owners: 'scope' }); jobListener = callback; return () => { unsubscribed++ } } }
    }
  })
  let disposed = false
  apply(ctx, {}, { platform: 'win32', schedulerFactory: () => ({
    schedule(dir, opts) { scheduled.push({ dir, opts }); return admit() },
    hold(dir) { held.push(dir); return () => released.push(dir) },
    dispose() { disposed = true }
  }) })
  return { ctx, agent, scheduled, held, released,
    set mode(value) { mode = value }, set cwd(value) { cwd = value }, set jobStatus(value) { jobStatus = value },
    get disposed() { return disposed }, get unsubscribed() { return unsubscribed },
    emit(event) { jobListener(event) },
    exec(callId, args = {}, name = 'ops_bash') { return { callId, name, agent, arguments: { command: 'git status', ...args } } },
    pre: ctx.handlers.get('tools/pre-execute'), post: ctx.handlers.get('tools/post-execute'), step: ctx.handlers.get('agent/pre-step')
  }
}

it('schedules initial directory once, then the explicit execution cwd after completion', async () => {
  const f = cleanupFixture()
  await f.step({ agent: f.agent }, enter)
  await f.step({ agent: f.agent }, enter)
  assert.equal(f.scheduled.length, 1)
  const exec = f.exec('c1', { workdir: 'sub' })
  await f.pre(exec, allow)
  assert.deepEqual(f.held, ['E:\\repo', 'E:\\repo\\sub'])
  assert.equal(f.scheduled.length, 1)
  await f.post(exec, { value: { kind: 'foreground', exitCode: 0 } }, accept)
  assert.deepEqual(f.released, ['E:\\repo', 'E:\\repo\\sub'])
  assert.equal(f.scheduled[1].dir, 'E:\\repo\\sub')
  f.mode = 'read-only'
  assert.equal(f.scheduled[1].opts.allowed(), false)
})

it('retries initial directory admission on the next step when the queue was full', async () => {
  let attempts = 0
  const f = cleanupFixture(() => ++attempts > 1)
  await f.step({ agent: f.agent }, enter)
  await f.step({ agent: f.agent }, enter)
  await f.step({ agent: f.agent }, enter)
  assert.equal(attempts, 2)
  assert.equal(f.scheduled[0].opts.owner, f.agent)
})

it('uses explicit cwd outside the project only under an existing host grant', async () => {
  const f = cleanupFixture()
  const outside = f.exec('outside', { cwd: 'D:/build output', sandbox_permissions: 'danger-full-access' })
  await f.pre(outside, allow)
  await f.post(outside, { value: { kind: 'foreground' } }, accept)
  assert.equal(f.scheduled[0].dir, 'D:\\build output')
  assert.equal(f.scheduled[0].opts.allowed(), false)
  f.mode = 'danger-full-access'
  assert.equal(f.scheduled[0].opts.allowed(), true)
  const relative = f.exec('relative', { cwd: 'child' }, 'pwsh')
  await f.pre(relative, allow)
  f.cwd = 'C:/later-session'
  await f.post(relative, { value: { kind: 'foreground' } }, accept)
  assert.equal(f.scheduled[1].dir, 'E:\\repo\\child')
})

it('rechecks the current workspace before delayed cleanup without widening the captured boundary', async () => {
  const f = cleanupFixture()
  const exec = f.exec('delayed', { workdir: 'sub' })
  await f.pre(exec, allow)
  await f.post(exec, { value: { kind: 'foreground' } }, accept)
  const { allowed } = f.scheduled[0].opts
  assert.equal(allowed(), true)
  f.cwd = 'D:/another-project'
  assert.equal(allowed(), false)
  f.cwd = 'E:/repo/sub'
  assert.equal(allowed(), true)
  f.cwd = 'E:/repo/sub/narrower'
  assert.equal(allowed(), false)
  f.mode = 'danger-full-access'
  assert.equal(allowed(), true)
  f.cwd = undefined
  assert.equal(allowed(), false)
})

it('does not schedule rejected steps, then follows the session cwd when it changes', async () => {
  const f = cleanupFixture()
  const reject = { kind: 'reject' }
  assert.equal(await f.step({ agent: f.agent }, async () => reject), reject)
  assert.equal(f.scheduled.length, 0)
  await f.step({ agent: f.agent }, enter)
  f.cwd = 'E:/repo/another'
  await f.step({ agent: f.agent }, enter)
  assert.deepEqual(f.scheduled.map((item) => item.dir), ['E:\\repo', 'E:\\repo\\another'])
})

it('uses script_path cwd without reading scripts and never cleans a remote tool cwd', async () => {
  const f = cleanupFixture()
  const exec = f.exec('script', { command: undefined, script_path: 'scripts/build.sh', workdir: 'out' })
  await f.pre(exec, allow)
  await f.post(exec, { value: { kind: 'foreground' } }, accept)
  assert.equal(f.scheduled[0].dir, 'E:\\repo\\out')
  const remote = f.exec('remote', { workdir: 'out' }, 'mcp__jumpserver__execute_command')
  await f.pre(remote, allow)
  await f.post(remote, { value: { kind: 'foreground' } }, accept)
  assert.equal(f.scheduled.length, 1)
})

it('reconciles the host-reported session basis with explicit relative workdir', async () => {
  const f = cleanupFixture()
  f.mode = 'danger-full-access'
  const exec = f.exec('changed', { workdir: 'sub' })
  await f.pre(exec, allow)
  await f.post(exec, { value: { kind: 'foreground', resolvedFrom: 'D:/actual' } }, accept)
  assert.equal(f.scheduled[0].dir, 'D:\\actual\\sub')
})

it('updates the permission basis even when an absolute workdir is unchanged', async () => {
  const f = cleanupFixture()
  const exec = f.exec('absolute', { workdir: 'E:/repo/sub' })
  await f.pre(exec, allow)
  await f.post(exec, { value: { kind: 'foreground', resolvedFrom: 'D:/actual' } }, accept)
  assert.equal(f.scheduled[0].dir, 'E:\\repo\\sub')
  assert.equal(f.scheduled[0].opts.allowed(), false)
})

it('waits for job settlement and covers a job that finished before post-execute', async () => {
  const f = cleanupFixture()
  const exec = f.exec('background', { run_in_background: true })
  await f.pre(exec, allow)
  await f.post(exec, { value: { kind: 'background', jobId: 'bash-1' } }, accept)
  assert.equal(f.scheduled.length, 0)
  assert.equal(f.released.length, 0)
  f.emit({ type: 'progress', job: { id: 'bash-1', status: 'running' } })
  assert.equal(f.scheduled.length, 0)
  f.emit({ type: 'settled', job: { id: 'bash-1', status: 'completed' } })
  assert.equal(f.scheduled.length, 1)
  f.jobStatus = 'completed'
  const fast = f.exec('fast')
  await f.pre(fast, allow)
  await f.post(fast, { value: { kind: 'promoted', jobId: 'bash-2' } }, accept)
  assert.equal(f.scheduled.length, 2)
})

it('keeps a hold when the first job snapshot is failed rather than proven stopped', async () => {
  const f = cleanupFixture()
  f.jobStatus = 'failed'
  const exec = f.exec('fast-failure', { run_in_background: true })
  await f.pre(exec, allow)
  await f.post(exec, { value: { kind: 'background', jobId: 'bash-failed' } }, accept)
  assert.equal(f.released.length, 0)
  assert.equal(f.scheduled.length, 0)
  for (const cause of ['producer', 'teardown']) {
    f.emit({ type: 'settled', cause, job: { id: 'bash-failed', status: 'failed' } })
    assert.equal(f.released.length, 0)
    assert.equal(f.scheduled.length, 0)
  }
  for (const dispose of f.ctx.disposers) dispose()
})

it('does not unlock another agent pending cleanup when teardown only fails a job record', async () => {
  const first = { id: 'first', session: {}, status: 'idle' }
  const second = { id: 'second', session: {}, status: 'idle' }
  let jobListener
  let scheduler
  let now = 0
  let sequence = 0
  const timers = new Map()
  const swept = []
  const ctx = createCtx({
    workingDirectory: { get: () => 'E:/shared' },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
    jobs: {
      get: () => ({ status: 'running' }),
      events: { subscribe(_filter, callback) { jobListener = callback; return () => {} } }
    }
  })
  apply(ctx, {}, { schedulerFactory: (options, dependencies) => {
    scheduler = createCleanupScheduler(options, {
      ...dependencies,
      now: () => now,
      setTimer(fn, delay) { const id = ++sequence; timers.set(id, { fn, at: now + delay }); return id },
      clearTimer(id) { timers.delete(id) },
      sweep: async (dir) => { swept.push(dir); return {} }
    })
    return scheduler
  } })
  try {
    const exec = { callId: 'shared-run', name: 'ops_bash', agent: first, arguments: { command: 'build', run_in_background: true } }
    await ctx.handlers.get('tools/pre-execute')(exec, allow)
    await ctx.handlers.get('tools/post-execute')(exec, { value: { kind: 'background', jobId: 'bash-shared' } }, accept)
    await ctx.handlers.get('agent/pre-step')({ agent: second }, enter)
    assert.equal(scheduler.stats().pending, 1)
    ctx.handlers.get('agent/disposed')({ agent: first })
    jobListener({ type: 'settled', cause: 'teardown', job: { id: 'bash-shared', status: 'failed' } })
    now += 60000
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn() }
    for (let n = 0; n < 16; n++) await Promise.resolve()
    assert.equal(scheduler.stats().held, 1)
    assert.equal(scheduler.stats().pending, 1)
    assert.deepEqual(swept, [])
    assert.equal(timers.size, 0)
  } finally {
    for (const dispose of ctx.disposers) dispose()
  }
})

it('allows cleanup after a killed outcome confirms the producer stopped', async () => {
  const f = cleanupFixture()
  const exec = f.exec('cancelled', { run_in_background: true })
  await f.pre(exec, allow)
  await f.post(exec, { value: { kind: 'background', jobId: 'bash-killed' } }, accept)
  f.emit({ type: 'settled', job: { id: 'bash-killed', status: 'killed' } })
  assert.equal(f.released.length, 1)
  assert.equal(f.scheduled.length, 1)
  for (const dispose of f.ctx.disposers) dispose()
})

it('preserves holds for opaque background results and skips unauthorized scopes', async () => {
  const f = cleanupFixture()
  const exec = f.exec('opaque', { run_in_background: true })
  await f.pre(exec, allow)
  await f.post(exec, { value: { kind: 'background' } }, accept)
  assert.equal(f.released.length, 0)
  f.mode = 'read-only'
  await f.step({ agent: f.agent }, enter)
  await f.pre(f.exec('read-only', { sandbox_permissions: 'danger-full-access' }), allow)
  assert.equal(f.held.length, 2) // A read-only invocation still pauses overlapping cleanup.
  assert.equal(f.scheduled.length, 0)
})

it('disposes timers/subscriptions and cancels work owned by a closed agent', async () => {
  const f = cleanupFixture()
  await f.step({ agent: f.agent }, enter)
  await f.pre(f.exec('c1'), allow)
  f.ctx.handlers.get('agent/disposed')({ agent: f.agent })
  assert.equal(f.scheduled[0].opts.allowed(), false)
  for (const dispose of f.ctx.disposers) dispose()
  assert.equal(f.disposed, true)
  assert.equal(f.unsubscribed, 1)
})

it('releases a hold on pre-execute denial and skips scanning without directory service', async () => {
  const f = cleanupFixture()
  await f.pre(f.exec('denied'), async () => ({ kind: 'deny', reason: 'test' }))
  assert.equal(f.released.length, 1)
  assert.equal(f.scheduled.length, 0)
  const ctx = createCtx()
  apply(ctx, {}, { platform: 'win32' })
  await ctx.handlers.get('agent/pre-step')({ agent: {} }, enter)
  for (const dispose of ctx.disposers) dispose()
})
