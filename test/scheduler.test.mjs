import assert from 'node:assert/strict'
import { it } from 'node:test'
import { createCleanupScheduler } from '../src/scheduler.js'

const drain = async () => { for (let n = 0; n < 16; n++) await Promise.resolve() }
function fixture(sweep = async () => ({}), config = {}) {
  let now = 0
  let sequence = 0
  const timers = new Map()
  const calls = []
  const reports = []
  const scheduler = createCleanupScheduler({ delayMs: 10, throttleMs: 50, maxPending: 3, maxTracked: 3, ...config }, {
    now: () => now,
    setTimer(fn, delay) { const id = ++sequence; timers.set(id, { fn, at: now + delay }); return id },
    clearTimer(id) { timers.delete(id) },
    sweep: async (...args) => { calls.push(args); return sweep(...args) },
    report: (result) => reports.push(result)
  })
  return { scheduler, calls, reports, timers, async advance(ms) {
    now += ms
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn() }
    await drain()
  } }
}
const granted = { allowed: () => true }

it('coalesces a same-tick burst and throttles checks after completed work', async () => {
  const f = fixture()
  for (let n = 0; n < 1000; n++) f.scheduler.schedule(n % 2 ? 'C:\\repo' : 'c:/repo/', granted)
  assert.equal(f.scheduler.stats().pending, 1)
  await f.advance(9)
  assert.equal(f.calls.length, 0)
  await f.advance(1)
  assert.equal(f.calls.length, 1)
  f.scheduler.schedule('c:/repo', granted)
  await f.advance(49)
  assert.equal(f.calls.length, 1)
  await f.advance(1)
  assert.equal(f.calls.length, 2)
  f.scheduler.dispose()
})

it('waits until the last activity even when a burst lasts longer than the delay', async () => {
  const f = fixture()
  for (let n = 0; n < 100; n++) {
    f.scheduler.schedule('C:/busy', granted)
    await f.advance(9)
    assert.equal(f.calls.length, 0)
  }
  assert.equal(f.scheduler.stats().pending, 1)
  await f.advance(1)
  assert.equal(f.calls.length, 1)
  await f.advance(1000)
  assert.equal(f.calls.length, 1)
  assert.equal(f.timers.size, 0)
  f.scheduler.dispose()
})

it('serializes directories and keeps at most one follow-up for an active directory', async () => {
  let finish
  const f = fixture(() => new Promise((resolve) => { finish = resolve }))
  f.scheduler.schedule('C:/one', granted)
  await f.advance(10)
  f.scheduler.schedule('C:/two', granted)
  for (let n = 0; n < 20; n++) f.scheduler.schedule('c:/one', granted)
  await f.advance(100)
  assert.equal(f.calls.length, 1)
  assert.equal(f.scheduler.stats().pending, 2)
  finish({})
  await drain()
  await f.advance(0)
  assert.equal(f.calls.length, 2)
  finish({})
  await drain()
  await f.advance(50)
  assert.equal(f.calls.length, 3)
  finish({})
  await drain()
  f.scheduler.dispose()
})

it('holds overlapping directories while a command runs and waits after release', async () => {
  const f = fixture()
  f.scheduler.schedule('C:/repo', granted)
  const release = f.scheduler.hold('C:/repo/sub')
  await f.advance(100)
  assert.equal(f.calls.length, 0)
  release()
  await f.advance(9)
  assert.equal(f.calls.length, 0)
  await f.advance(1)
  assert.equal(f.calls.length, 1)
  f.scheduler.dispose()
})

it('cancels in-flight IO and revokes unlink permission when a command starts', async () => {
  let captured
  let finish
  const f = fixture((_dir, opts) => { captured = opts; return new Promise((resolve) => { finish = resolve }) })
  f.scheduler.schedule('C:/repo', granted)
  await f.advance(10)
  assert.equal(captured.authorize(), true)
  const release = f.scheduler.hold('C:/repo')
  assert.equal(captured.signal.aborted, true)
  assert.equal(captured.authorize(), false)
  assert.equal(f.scheduler.stats().pending, 1)
  release()
  finish({})
  await drain()
  await f.advance(49)
  assert.equal(f.calls.length, 1)
  await f.advance(1)
  assert.equal(f.calls.length, 2) // No new command/step was needed to retry.
  finish({})
  await drain()
  f.scheduler.dispose()
})

it('rechecks authorization and abort signals at execution time', async () => {
  const f = fixture()
  let allowed = true
  f.scheduler.schedule('C:/one', { allowed: () => allowed })
  allowed = false
  const controller = new AbortController()
  f.scheduler.schedule('C:/two', { ...granted, signal: controller.signal })
  controller.abort()
  await f.advance(10)
  await f.advance(0)
  assert.equal(f.calls.length, 0)
  f.scheduler.dispose()
})

it('retains another owner when the last shared-directory request closes or aborts', async () => {
  for (const cancel of ['closed', 'aborted']) {
    const f = fixture()
    const controller = new AbortController()
    let live = true
    f.scheduler.schedule('C:/shared', { owner: 'first', ...granted })
    f.scheduler.schedule('C:/shared', { owner: 'second', allowed: () => live, signal: controller.signal })
    if (cancel === 'closed') live = false
    else controller.abort()
    await f.advance(10)
    assert.equal(f.calls.length, 1, cancel)
    assert.equal(f.scheduler.stats().pending, 0)
    f.scheduler.dispose()
  }
})

it('keeps case-distinct authorized directories in separate queue entries', async () => {
  for (const owners of [['first', 'second'], ['same', 'same']]) {
    const f = fixture()
    f.scheduler.schedule('C:/Project', { owner: owners[0], ...granted })
    f.scheduler.schedule('C:/project', { owner: owners[1], ...granted })
    assert.equal(f.scheduler.stats().pending, 2)
    await f.advance(10)
    await f.advance(0)
    assert.deepEqual(f.calls.map(([dir]) => dir), ['C:/Project', 'C:/project'])
    f.scheduler.dispose()
  }
})

it('never transfers authorization between case-distinct directory requests', async () => {
  const f = fixture()
  f.scheduler.schedule('C:/Project', { owner: 'first', ...granted })
  f.scheduler.schedule('C:/project', { owner: 'second', allowed: () => false })
  assert.equal(f.scheduler.stats().pending, 2)
  await f.advance(10)
  await f.advance(0)
  assert.deepEqual(f.calls.map(([dir]) => dir), ['C:/Project'])
  f.scheduler.dispose()
})

it('still blocks case aliases and their descendants conservatively while commands run', async () => {
  const f = fixture()
  f.scheduler.schedule('C:/Project', granted)
  const release = f.scheduler.hold('c:/project/child')
  await f.advance(100)
  assert.equal(f.calls.length, 0)
  release()
  await f.advance(9)
  assert.equal(f.calls.length, 0)
  await f.advance(1)
  assert.equal(f.calls.length, 1)
  f.scheduler.dispose()
})

it('replaces one owner without retaining its stale grant and bounds distinct owners', async () => {
  const f = fixture()
  f.scheduler.schedule('C:/shared', { owner: 'same', ...granted })
  for (let n = 0; n < 1000; n++) assert.equal(f.scheduler.schedule('C:/shared', { owner: 'same', allowed: () => false }), true)
  f.scheduler.schedule('C:/shared', { owner: 'two', allowed: () => false })
  f.scheduler.schedule('C:/shared', { owner: 'three', allowed: () => false })
  assert.equal(f.scheduler.schedule('C:/shared', { owner: 'four', ...granted }), false)
  assert.equal(f.scheduler.stats().disposed, false)
  await f.advance(10)
  assert.equal(f.calls.length, 0)
  f.scheduler.dispose()
})

it('retains a surviving owner when cancellation interrupts an active check', async () => {
  let captured, finish
  const f = fixture((_dir, opts) => { captured = opts; return new Promise((resolve) => { finish = resolve }) })
  const controller = new AbortController()
  f.scheduler.schedule('C:/shared', { owner: 'first', ...granted, signal: controller.signal })
  f.scheduler.schedule('C:/shared', { owner: 'second', ...granted })
  await f.advance(10)
  controller.abort()
  assert.equal(captured.signal.aborted, true)
  assert.equal(captured.authorize(), false)
  finish({})
  await drain()
  await f.advance(50)
  assert.equal(f.calls.length, 2)
  assert.equal(captured.authorize(), true)
  finish({})
  await drain()
  f.scheduler.dispose()
})

it('does not charge a cooldown for a request that never reached the filesystem', async () => {
  const f = fixture()
  f.scheduler.schedule('C:/shared', { allowed: () => false })
  await f.advance(10)
  assert.equal(f.calls.length, 0)
  f.scheduler.schedule('C:/shared', granted)
  await f.advance(10)
  assert.equal(f.calls.length, 1)
  f.scheduler.dispose()
})

it('caps pending jobs and history, and releases timers on dispose', async () => {
  const f = fixture()
  for (let n = 0; n < 100; n++) f.scheduler.schedule(`C:/repo${n}`, granted)
  assert.equal(f.scheduler.stats().pending, 3)
  assert.equal(f.scheduler.stats().dropped, 97)
  for (let n = 0; n < 6; n++) { await f.advance(10); f.scheduler.schedule(`C:/next${n}`, granted) }
  assert.ok(f.scheduler.stats().tracked <= 3)
  f.scheduler.dispose()
  assert.equal(f.timers.size, 0)
  assert.equal(f.scheduler.stats().pending, 0)
  assert.equal(f.scheduler.schedule('C:/after', granted), false)
})

it('stops cleanup rather than forgetting an untracked running directory', () => {
  const f = fixture()
  for (let n = 0; n < 4; n++) f.scheduler.hold(`C:/repo${n}`)
  assert.equal(f.scheduler.stats().disposed, true)
})

it('contains asynchronous scanner errors and continues the next directory', async () => {
  const f = fixture(async () => { throw Error('fixture failure') })
  f.scheduler.schedule('C:/one', granted)
  f.scheduler.schedule('C:/two', granted)
  await f.advance(10)
  await f.advance(0)
  assert.equal(f.reports.length, 2)
  assert.equal(f.reports[0].errors[0].code, 'SWEEP_ERROR')
  assert.equal(f.scheduler.stats().running, false)
  f.scheduler.dispose()
})
