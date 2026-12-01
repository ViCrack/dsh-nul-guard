import assert from 'node:assert/strict'
import { it } from 'node:test'
import { apply } from '../index.js'
import { createCleanupScheduler } from '../src/scheduler.js'

const allow = async () => ({ kind: 'allow' })
const accept = async () => ({ kind: 'accept' })
const enter = async () => ({ kind: 'enter', messages: [] })
const drain = async () => { for (let n = 0; n < 20; n++) await Promise.resolve() }
const agent = (id, cwd = 'E:/repo', status = 'idle') => ({ id, session: { cwd }, status })

function fixture(existing = [], extra = {}) {
  let now = 0, sequence = 0
  let listener
  let scheduler
  const timers = new Map(), handlers = new Map(), hookOptions = new Map()
  const sweeps = [], disposers = []
  const ctx = {
    on(event, handler, options) { handlers.set(event, handler); hookOptions.set(event, options) },
    effect(setup) { disposers.push(setup()) },
    logger: { info() {}, warn() {} },
    workingDirectory: {
      get(session) { return session.cwd },
      ensure() { assert.fail('activity must not perform filesystem validation') }
    },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    agents: { list: () => existing },
    jobs: {
      get: () => ({ status: 'running' }),
      events: { subscribe(_filter, callback) { listener = callback; return () => {} } }
    },
    ...extra
  }
  apply(ctx, {}, { platform: 'win32', schedulerFactory(options, dependencies) {
    scheduler = createCleanupScheduler(options, {
      ...dependencies, now: () => now,
      setTimer(fn, delay) { const id = ++sequence; timers.set(id, { fn, at: now + delay }); return id },
      clearTimer(id) { timers.delete(id) },
      sweep: async (dir, options) => { sweeps.push(dir); return {} }
    })
    return scheduler
  } })
  return {
    ctx, handlers, hookOptions, timers, sweeps, scheduler,
    dispose() { for (const dispose of disposers) dispose() },
    status(owner, status) { owner.status = status; handlers.get('agent/status')({ agent: owner, status }) },
    step(owner) { return handlers.get('agent/pre-step')({ agent: owner }, enter) },
    async command(owner, args = {}, value = { kind: 'foreground' }) {
      const exec = { callId: `call-${++sequence}`, name: 'ops_bash', agent: owner, arguments: { command: 'git status', ...args } }
      await handlers.get('tools/pre-execute')(exec, allow)
      await handlers.get('tools/post-execute')(exec, { value }, accept)
    },
    job(event) { listener(event) },
    async advance(ms) {
      now += ms
      for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn() }
      await drain()
    }
  }
}

it('waits for the whole AI turn plus 30 seconds, merges commands, then stops its timer', async () => {
  const owner = agent('owner')
  const f = fixture()
  try {
    f.status(owner, 'running')
    await f.step(owner)
    for (let n = 0; n < 100; n++) await f.command(owner, { workdir: 'out' })
    await f.advance(300000) // Model thinking is not an idle command gap.
    assert.deepEqual(f.sweeps, [])
    assert.equal(f.timers.size, 0)
    assert.equal(f.scheduler.stats().pending, 2)
    f.status(owner, 'idle')
    await f.advance(29999)
    assert.deepEqual(f.sweeps, [])
    await f.advance(1)
    await f.advance(0)
    assert.deepEqual(new Set(f.sweeps), new Set(['E:\\repo', 'E:\\repo\\out']))
    await f.advance(600000)
    assert.equal(f.sweeps.length, 2)
    assert.equal(f.timers.size, 0)
  } finally { f.dispose() }
})

it('restarts the quiet period when a new turn starts before the timer fires', async () => {
  const owner = agent('owner')
  const f = fixture()
  try {
    f.status(owner, 'running')
    await f.step(owner)
    f.status(owner, 'idle')
    await f.advance(29000)
    f.status(owner, 'running')
    await f.advance(60000)
    assert.equal(f.sweeps.length, 0)
    f.status(owner, 'idle')
    await f.advance(29999)
    assert.equal(f.sweeps.length, 0)
    await f.advance(1)
    assert.equal(f.sweeps.length, 1)
  } finally { f.dispose() }
})

it('seeds running agents on reload and blocks external cwd until the shared workspace is idle', async () => {
  const first = agent('first')
  const other = agent('other', 'E:/repo', 'running')
  const f = fixture([other])
  try {
    for (const event of ['agent/status', 'agent/created', 'agent/disposed']) assert.equal(f.hookOptions.get(event).global, true)
    f.status(first, 'running')
    await f.command(first, { cwd: 'D:/external' })
    f.status(first, 'idle')
    await f.advance(120000)
    assert.deepEqual(f.sweeps, [])
    assert.equal(f.timers.size, 0)
    f.status(other, 'idle')
    await f.advance(30000)
    assert.deepEqual(f.sweeps, ['D:\\external'])
  } finally { f.dispose() }
})

it('does not wait for an unrelated workspace and retains every shared-target workspace', async () => {
  const first = agent('first')
  const second = agent('second', 'E:/another')
  const unrelated = agent('unrelated', 'E:/unrelated')
  const f = fixture()
  try {
    f.status(unrelated, 'running')
    f.status(first, 'running')
    await f.command(first, { workdir: 'D:/shared-output' })
    f.status(first, 'idle')
    f.status(second, 'running')
    await f.command(second, { cwd: 'D:/shared-output' })
    f.status(second, 'idle')
    f.status(first, 'running')
    await f.advance(60000)
    assert.deepEqual(f.sweeps, [])
    f.status(first, 'idle')
    await f.advance(30000)
    assert.deepEqual(f.sweeps, ['D:\\shared-output'])
    assert.equal(unrelated.status, 'running')
  } finally { f.dispose() }
})

it('pauses globally for drivers already running at load because their command cwd is unknown', async () => {
  const owner = agent('owner')
  const prior = agent('prior', 'E:/another-project', 'running')
  const f = fixture([prior])
  try {
    await f.command(owner, { cwd: 'D:/shared-output' })
    await f.advance(300000)
    assert.deepEqual(f.sweeps, [])
    assert.equal(f.scheduler.stats().paused, 1)
    f.status(prior, 'idle')
    await f.advance(29999)
    assert.deepEqual(f.sweeps, [])
    await f.advance(1)
    assert.deepEqual(f.sweeps, ['D:\\shared-output'])
    assert.equal(f.scheduler.stats().paused, 0)
  } finally { f.dispose() }
})

it('keeps the workspace busy while a background job lives after the AI turn', async () => {
  const owner = agent('owner')
  const f = fixture()
  try {
    f.status(owner, 'running')
    await f.step(owner)
    await f.command(owner, { cwd: 'D:/output', run_in_background: true }, { kind: 'background', jobId: 'bash-build' })
    f.status(owner, 'idle')
    await f.advance(60000)
    assert.deepEqual(f.sweeps, [])
    f.job({ type: 'settled', job: { id: 'bash-build', status: 'failed' } })
    await f.advance(60000)
    assert.deepEqual(f.sweeps, [])
    f.job({ type: 'settled', job: { id: 'bash-build', status: 'completed' } })
    await f.advance(29999)
    assert.deepEqual(f.sweeps, [])
    await f.advance(1)
    await f.advance(0)
    assert.deepEqual(new Set(f.sweeps), new Set(['E:\\repo', 'D:\\output']))
  } finally { f.dispose() }
})

it('still cleans a shared directory when the later requesting agent is closed', async () => {
  const first = agent('first'), second = agent('second')
  const f = fixture()
  try {
    await f.command(first)
    await f.command(second)
    f.handlers.get('agent/disposed')({ agent: second })
    await f.advance(30000)
    assert.deepEqual(f.sweeps, ['E:\\repo'])
  } finally { f.dispose() }
})

it('treats an ordinary foreground nonzero exit as finished despite unknown side effects', async () => {
  const owner = agent('owner')
  const f = fixture()
  try {
    f.status(owner, 'running')
    await f.command(owner, {}, {
      kind: 'foreground', status: 'failed', exitCode: 1, signal: null, aborted: false, timedOut: false,
      failure: { code: 'EXIT_CODE', effectState: 'unknown' }
    })
    f.status(owner, 'idle')
    assert.equal(f.scheduler.stats().held, 0)
    await f.advance(30000)
    assert.deepEqual(f.sweeps, ['E:\\repo'])
  } finally { f.dispose() }
})

it('keeps holds when a foreground failure has no reliable normal-exit evidence', async () => {
  const base = { kind: 'foreground', exitCode: 1, signal: null, aborted: false, timedOut: false,
    failure: { code: 'EXIT_CODE', effectState: 'unknown' } }
  for (const changes of [
    { exitCode: null }, { exitCode: 1.5 }, { signal: 'SIGTERM' }, { aborted: true }, { timedOut: true },
    { error: 'runner outcome unavailable' }, { permission: {} }, { restriction: {} },
    { failure: { code: 'COMMAND_FAILED', effectState: 'unknown' } }
  ]) {
    const owner = agent('owner')
    const f = fixture()
    try {
      await f.command(owner, {}, { ...base, ...changes })
      await f.advance(60000)
      assert.deepEqual(f.sweeps, [], JSON.stringify(changes))
      assert.equal(f.scheduler.stats().held, 1)
    } finally { f.dispose() }
  }
})

it('reads the changed committed cwd and holds both old and new directories until idle', async () => {
  const owner = agent('owner')
  const f = fixture()
  try {
    f.status(owner, 'running')
    await f.step(owner)
    owner.session.cwd = 'E:/new'
    await f.step(owner)
    await f.advance(60000)
    assert.deepEqual(f.sweeps, [])
    f.status(owner, 'idle')
    await f.advance(30000)
    await f.advance(0)
    assert.deepEqual(new Set(f.sweeps), new Set(['E:\\repo', 'E:\\new']))
  } finally { f.dispose() }
})

it('a committed cwd change immediately blocks cleanup before the next agent step', async () => {
  const waiting = agent('waiting', 'D:/moved')
  const moving = agent('moving', 'E:/repo')
  const f = fixture()
  try {
    await f.step(waiting)
    await f.advance(29000)
    f.status(moving, 'running')
    moving.session.cwd = 'D:/moved'
    f.handlers.get('session/event')(moving.session, { type: 'working-directory/change', data: { cwd: 'D:/moved' } })
    await f.advance(60000)
    assert.deepEqual(f.sweeps, [])
    f.status(moving, 'idle')
    await f.advance(30000)
    assert.deepEqual(f.sweeps, ['D:\\moved'])
  } finally { f.dispose() }
})

it('keeps an original workspace busy after the session cwd moves outside it', async () => {
  const waiting = agent('waiting', 'D:/moved')
  waiting.session.header = { cwd: 'E:/original' }
  const busy = agent('busy', 'E:/original', 'running')
  const f = fixture([busy])
  try {
    await f.command(waiting, { cwd: 'D:/output' })
    await f.advance(60000)
    assert.deepEqual(f.sweeps, [])
    f.status(busy, 'idle')
    await f.advance(30000)
    assert.deepEqual(f.sweeps, ['D:\\output'])
  } finally { f.dispose() }
})

it('releases disposed turn holds without releasing unconfirmed job holds', async () => {
  const first = agent('first')
  const second = agent('second')
  const f = fixture()
  try {
    f.status(first, 'running')
    await f.command(first, { run_in_background: true }, { kind: 'background', jobId: 'bash-unconfirmed' })
    f.handlers.get('agent/disposed')({ agent: first })
    await f.step(second)
    await f.advance(60000)
    assert.deepEqual(f.sweeps, [])
    assert.equal(f.scheduler.stats().held, 1)
  } finally { f.dispose() }
})

it('stops cleanup when a running agent has no provable directory or status evidence', async () => {
  const f = fixture([agent('unknown', undefined, 'running')], { workingDirectory: undefined })
  assert.equal(f.scheduler.stats().disposed, true)
  f.dispose()
  const unknown = agent('unknown-status')
  delete unknown.status
  const g = fixture([unknown])
  try {
    await g.step(unknown)
    await g.advance(60000)
    assert.deepEqual(g.sweeps, [])
  } finally { g.dispose() }
})
