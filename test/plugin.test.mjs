import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { apply, commandOf, name, version } from '../index.js'
import { resolveConfig } from '../src/config.js'

/** Minimal cordis stand-in: records handlers and lets a test fire them. */
function createCtx(extra = {}) {
  const handlers = new Map()
  const logs = []
  const ctx = {
    handlers,
    logs,
    on(event, handler) {
      handlers.set(event, handler)
      return () => handlers.delete(event)
    },
    logger: {
      info: (message) => logs.push(['info', message]),
      warn: (message) => logs.push(['warn', message])
    },
    ...extra
  }
  return ctx
}

const allow = async () => ({ kind: 'allow' })

const tick = () => new Promise((resolve) => setTimeout(resolve, 30))

describe('module shape', () => {
  it('exports the plugin identity DSH expects', () => {
    assert.equal(name, 'dsh-nul-guard')
    assert.equal(typeof version, 'string')
    assert.equal(typeof apply, 'function')
  })
})

describe('apply', () => {
  it('mounts interception and, on Windows, the sweep', () => {
    const ctx = createCtx()
    apply(ctx, {})
    assert.equal(typeof ctx.handlers.get('tools/pre-execute'), 'function')
    if (process.platform === 'win32') {
      assert.equal(typeof ctx.handlers.get('agent/pre-step'), 'function')
      assert.equal(typeof ctx.handlers.get('tools/post-execute'), 'function')
    }
  })

  it('does nothing when disabled', () => {
    const ctx = createCtx()
    apply(ctx, { enabled: false })
    assert.equal(ctx.handlers.size, 0)
  })

  it('can run without the sweep', () => {
    const ctx = createCtx()
    apply(ctx, { sanitize: { enabled: false } })
    assert.deepEqual([...ctx.handlers.keys()], ['tools/pre-execute'])
  })

  it('reports config warnings through the logger', () => {
    const ctx = createCtx()
    apply(ctx, { disabledRules: ['nope'], customRules: [{ id: 'broken' }] })
    const warnings = ctx.logs.filter(([level]) => level === 'warn').map(([, message]) => message)
    assert.ok(warnings.some((message) => message.includes('nope')))
    assert.ok(warnings.some((message) => message.includes('自定义规则被忽略')))
  })
})

describe('tools/pre-execute', () => {
  it('denies a destructive command with an actionable reason', async () => {
    const ctx = createCtx()
    apply(ctx, {})
    const handler = ctx.handlers.get('tools/pre-execute')
    const decision = await handler({ name: 'ops_bash', arguments: { command: 'rm -rf /' } }, allow)
    assert.equal(decision.kind, 'deny')
    assert.match(decision.reason, /规则：rm-recursive-root/)
    assert.match(decision.reason, /建议：/)
  })

  it('denies the nul trap on Windows', async () => {
    const ctx = createCtx()
    apply(ctx, {})
    const handler = ctx.handlers.get('tools/pre-execute')
    const decision = await handler(
      { name: 'pwsh', arguments: { command: 'curl -s -o /dev/null https://example.com' } },
      allow
    )
    if (process.platform === 'win32') {
      assert.equal(decision.kind, 'deny')
      assert.match(decision.reason, /nul-output/)
    } else {
      assert.equal(decision.kind, 'allow')
    }
  })

  it('passes safe shell calls straight through', async () => {
    const ctx = createCtx()
    apply(ctx, {})
    const handler = ctx.handlers.get('tools/pre-execute')
    const decision = await handler({ name: 'ops_bash', arguments: { command: 'git status' } }, allow)
    assert.equal(decision.kind, 'allow')
  })

  it('ignores non-shell tools even when they carry a command field', async () => {
    const ctx = createCtx()
    apply(ctx, {})
    const handler = ctx.handlers.get('tools/pre-execute')
    const decision = await handler({ name: 'read', arguments: { command: 'rm -rf /' } }, allow)
    assert.equal(decision.kind, 'allow')
  })

  it('honours disabledRules from config', async () => {
    const ctx = createCtx()
    apply(ctx, { disabledRules: ['rm-recursive-root'] })
    const handler = ctx.handlers.get('tools/pre-execute')
    const decision = await handler({ name: 'bash', arguments: { command: 'rm -rf /' } }, allow)
    assert.equal(decision.kind, 'allow')
  })

  it('supports custom rules from config', async () => {
    const ctx = createCtx()
    apply(ctx, { customRules: [{ id: 'no-drop', pattern: 'drop\\s+database', title: '禁止删库' }] })
    const handler = ctx.handlers.get('tools/pre-execute')
    const decision = await handler({ name: 'bash', arguments: { command: 'psql -c "drop database prod"' } }, allow)
    assert.equal(decision.kind, 'deny')
    assert.match(decision.reason, /no-drop/)
  })

  it('can be widened to MCP shells through shellToolPattern', async () => {
    const ctx = createCtx()
    apply(ctx, { shellToolPattern: 'execute_command$' })
    const handler = ctx.handlers.get('tools/pre-execute')
    const decision = await handler(
      { name: 'mcp__jumpserver__execute_command', arguments: { command: 'mkfs.ext4 /dev/sdb' } },
      allow
    )
    assert.equal(decision.kind, 'deny')
  })
})

describe('commandOf', () => {
  const cfg = resolveConfig({})

  it('reads the default command keys', () => {
    assert.equal(commandOf({ name: 'bash', arguments: { command: 'ls' } }, cfg), 'ls')
    assert.equal(commandOf({ name: 'pwsh', arguments: { script: 'Get-ChildItem' } }, cfg), 'Get-ChildItem')
  })

  it('ignores empty or missing values', () => {
    assert.equal(commandOf({ name: 'bash', arguments: { command: '   ' } }, cfg), undefined)
    assert.equal(commandOf({ name: 'bash', arguments: {} }, cfg), undefined)
    assert.equal(commandOf({ name: 'bash', arguments: null }, cfg), undefined)
    assert.equal(commandOf(undefined, cfg), undefined)
  })

  it('rejects tools outside the shell pattern', () => {
    assert.equal(commandOf({ name: 'ops_read_files', arguments: { command: 'ls' } }, cfg), undefined)
  })
})

describe('workspace sweep', () => {
  it('sweeps the working directory without touching ordinary files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-test-'))
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'x')
    try {
      const ctx = createCtx({
        workingDirectory: { ensure: async () => dir }
      })
      apply(ctx, {})
      const handler = ctx.handlers.get('agent/pre-step')
      if (handler === undefined) return // non-Windows checkout
      await handler({ agent: {}, step: 1, signal: undefined }, allow)
      await tick()
      assert.ok(fs.existsSync(path.join(dir, 'keep.txt')))
      assert.equal(ctx.logs.filter(([, message]) => message.includes('清理')).length, 0)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('survives a missing workingDirectory service', async () => {
    const ctx = createCtx()
    apply(ctx, {})
    const handler = ctx.handlers.get('agent/pre-step')
    if (handler === undefined) return
    await handler({ agent: {}, step: 1 }, allow)
    await tick()
    assert.ok(true)
  })
})
