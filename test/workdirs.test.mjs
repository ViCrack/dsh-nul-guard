import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { commandDirectory, isLocalShell, mayClean, resolveWindowsDirectory, sameOrInside, sessionDirectory } from '../src/workdirs.js'
import { resolveConfig } from '../src/config.js'

const base = 'E:\\Project\\repo'
describe('execution directories and permission boundary', () => {
  it('normalizes Windows/MSYS/relative paths without process.cwd', () => {
    assert.equal(commandDirectory({ workdir: '/d/build' }, base), 'd:\\build')
    assert.equal(commandDirectory({ workdir: 'out', cwd: 'D:/other' }, base), base + '\\out')
    assert.equal(commandDirectory({}, base), base)
    assert.equal(commandDirectory({ cwd: '../other' }, base), 'E:\\Project\\other')
    assert.equal(resolveWindowsDirectory('C:/'), 'C:\\')
    assert.equal(resolveWindowsDirectory('//server/share/repo'), '\\\\server\\share\\repo')
  })
  it('rejects ambiguous, namespace, device-stream and malformed paths', () => {
    for (const value of ['C:', 'C:relative', '/tmp', '/tmp/out', '\\root', '\\\\?\\C:\\repo', '\\\\.\\PhysicalDrive0', 'foo:bar', 'x.', 'x ', 'a\0b']) {
      assert.equal(resolveWindowsDirectory(value, base), undefined, value)
    }
    assert.equal(commandDirectory({ workdir: '/tmp' }, base), undefined)
    assert.equal(resolveWindowsDirectory('relative'), undefined)
  })
  it('authorizes only the standing host policy, never requested elevation', () => {
    let mode = 'workspace-write'
    const ctx = { sandboxPolicy: { resolve: () => ({ mode }) } }
    assert.equal(mayClean(ctx, {}, base, base + '\\out'), true)
    assert.equal(mayClean(ctx, {}, base, base + '-outside'), false)
    assert.equal(mayClean(ctx, {}, base, 'D:\\build'), false)
    mode = 'read-only'
    assert.equal(mayClean(ctx, {}, base, base), false)
    mode = 'danger-full-access'
    assert.equal(mayClean(ctx, {}, base, 'D:\\build'), true)
    for (const root of ['C:\\', '\\\\server\\share\\']) assert.equal(mayClean(ctx, {}, base, root), false)
    assert.equal(mayClean({}, {}, base, base), false)
    assert.equal(mayClean({ get() { throw Error('missing') } }, {}, base, base), false)
    assert.equal(sameOrInside(base, base + '-outside'), false)
  })
  it('does not expand workspace permission through case-only directory aliases', () => {
    const ctx = { sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) } }
    assert.equal(mayClean(ctx, {}, 'E:/Project/repo', 'E:/project/repo/out'), false)
    assert.equal(mayClean(ctx, {}, 'E:/Project/repo', 'E:/Project/Repo/out'), false)
    assert.equal(mayClean(ctx, {}, 'e:/Project/repo', 'E:/Project/repo/out'), true)
    assert.equal(mayClean(ctx, {}, 'E:/Project/repo', 'E:/Project/repo-sibling'), false)
  })
  it('uses only known local shell names for cleanup', () => {
    for (const name of ['ops_bash', 'ops-bash', 'bash', 'pwsh', 'ops_pwsh', 'ops-pwsh']) assert.ok(isLocalShell(name))
    assert.equal(isLocalShell('mcp__jumpserver__execute_command'), false)
  })
  it('reads committed cwd without IO and skips absent or aborted services', async () => {
    const ctx = { workingDirectory: { get: () => base, ensure() { assert.fail('must not stat cwd') } } }
    assert.equal(await sessionDirectory(ctx, {}), base)
    assert.equal(await sessionDirectory({}, {}), undefined)
    assert.equal(await sessionDirectory(ctx, undefined), undefined)
    assert.equal(await sessionDirectory(ctx, {}, AbortSignal.abort()), undefined)
    assert.equal(sessionDirectory({ workingDirectory: { ensure() { assert.fail('legacy ensure fallback') } } }, {}), undefined)
    const agent = { ctx: { workingDirectory: { get: () => 'D:/agent-specific' } } }
    assert.equal(sessionDirectory(ctx, agent), 'D:\\agent-specific')
  })
})

describe('resource defaults', () => {
  it('uses exact lookup without enumeration and bounds background resources', () => {
    const cfg = resolveConfig()
    assert.equal('depth' in cfg.sanitize, false)
    assert.equal('maxEntries' in cfg.sanitize, false)
    assert.equal('skipDirs' in cfg.sanitize, false)
    assert.equal(cfg.sanitize.delayMs, 30000)
    assert.equal(cfg.sanitize.throttleMs, 60000)
    assert.equal(cfg.sanitize.maxDurationMs, 250)
    assert.equal(cfg.sanitize.minAgeMs, 1000)
    assert.ok(resolveConfig({ sanitize: { depth: 100, maxEntries: 1e9 } }).warnings.some((text) => text.includes('不枚举')))
    assert.equal(resolveConfig({ sanitize: { maxPending: 1e9 } }).sanitize.maxPending, 128)
    assert.equal(resolveConfig({ sanitize: { delayMs: -1 } }).sanitize.delayMs, 1000)
  })
})
