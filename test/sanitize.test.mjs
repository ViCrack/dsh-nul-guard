import assert from 'node:assert/strict'
import path from 'node:path'
import { promises as nativeFs } from 'node:fs'
import { tmpdir } from 'node:os'
import { describe, it } from 'node:test'

import { isDeviceName, removeDeviceEntry, scanDeviceNames, sweepDeviceNames, toExtendedPath } from '../src/sanitize.js'

const win = path.win32
const ROOT = 'E:\\work'
const EXTENDED = '\\\\?\\'
const NUL_NAMES = ['nul', 'nuL', 'nUl', 'nUL', 'Nul', 'NuL', 'NUl', 'NUL']
const NOW = 1700000000000

function ordinary(value) {
  if (value.startsWith(EXTENDED + 'UNC\\')) return '\\\\' + value.slice(8)
  return value.startsWith(EXTENDED) ? value.slice(4) : value
}

function failure(code) {
  return Object.assign(new Error(`injected ${code}`), { code })
}

/** All injected filesystem operations are asynchronous and isolated in memory. */
function fakeFs(tree = { [ROOT]: ['nul'] }, { caseInsensitive = false } = {}) {
  const nodes = new Map()
  const calls = []
  const hooks = {}
  let ino = 10n
  function add(filePath, spec = {}) {
    if (!nodes.has(filePath)) nodes.set(filePath, {
      kind: 'directory', dev: 1n, ino: ino++, nlink: 1n, size: 8n,
      mtimeNs: BigInt(NOW - 5000) * 1000000n, ctimeNs: BigInt(NOW - 5000) * 1000000n
    })
    Object.assign(nodes.get(filePath), spec)
    const parent = win.dirname(filePath)
    if (parent !== filePath) add(parent)
  }
  for (const [dir, entries] of Object.entries(tree)) {
    add(dir)
    for (const value of entries) {
      const entry = typeof value === 'string' ? { name: value, kind: 'file' } : { kind: 'file', ...value }
      if (entry.name !== '.' && entry.name !== '..' && !/[\/\\]/u.test(entry.name)) add(win.join(dir, entry.name), entry)
    }
  }
  function stat(node) {
    const value = { ...node }
    return {
      ...value,
      isFile: () => value.kind === 'file',
      isDirectory: () => value.kind === 'directory',
      isSymbolicLink: () => value.kind === 'link',
      isReparsePoint: () => value.kind === 'reparse'
    }
  }
  function lookup(filePath) {
    if (nodes.has(filePath)) return filePath
    if (caseInsensitive) {
      for (const key of nodes.keys()) if (key.toLowerCase() === filePath.toLowerCase()) return key
    }
    throw failure('ENOENT')
  }
  async function call(operation, raw, extra = {}) {
    const filePath = ordinary(raw)
    const info = { operation, path: filePath, raw, ...extra }
    calls.push(info)
    await hooks[operation]?.(info)
    return filePath
  }
  const forbidden = () => assert.fail('Directory enumeration and synchronous I/O are forbidden')
  const fs = {
    async lstat(raw, options) {
      const filePath = lookup(await call('lstat', raw, { options }))
      return stat(nodes.get(filePath))
    },
    async realpath(raw) {
      const filePath = lookup(await call('realpath', raw))
      return nodes.get(filePath).realpath ?? filePath
    },
    async unlink(raw) {
      const filePath = lookup(await call('unlink', raw))
      nodes.delete(filePath)
    },
    opendir: forbidden, readdir: forbidden, readdirSync: forbidden,
    lstatSync: forbidden, realpathSync: forbidden, unlinkSync: forbidden, rm: forbidden
  }
  return { fs, nodes, calls, hooks }
}

function options(model, extra = {}) {
  return { fs: model.fs, platform: 'win32', now: () => 0, wallNow: () => NOW, ...extra }
}

async function candidate(model, extra = {}, root = ROOT) {
  const report = await scanDeviceNames(root, options(model, extra))
  assert.equal(report.found.length, 1, JSON.stringify(report))
  return report.found[0]
}

async function remove(model, entry, extra = {}) {
  return removeDeviceEntry(entry.path, options(model, { root: entry.root, expected: entry.expected, ...extra }))
}

const operations = (model, name) => model.calls.filter((call) => call.operation === name)
const codes = (report) => report.skipped.map((entry) => entry.code)

it('cleans mixed-case bare nul with native Windows I/O only inside a fresh temporary directory', { skip: process.platform !== 'win32' }, async () => {
  const created = await nativeFs.mkdtemp(win.join(tmpdir(), 'dsh-nul-guard-test-'))
  const root = ordinary(await nativeFs.realpath(created))
  const target = win.join(root, 'NuL')
  const preserved = ['nul.txt', 'con', 'aux'].map((name) => win.join(root, name))
  const child = win.join(root, 'child')
  const nested = win.join(child, 'nul')
  const junction = win.join(root, 'linked')
  try {
    await nativeFs.writeFile(toExtendedPath(target), 'owned test file')
    for (const filePath of preserved) await nativeFs.writeFile(toExtendedPath(filePath), 'preserved')
    await nativeFs.writeFile(win.join(root, 'keep.txt'), 'keep')
    await nativeFs.mkdir(child)
    await nativeFs.writeFile(toExtendedPath(nested), 'nested test file')
    await nativeFs.symlink(child, junction, 'junction')
    const report = await sweepDeviceNames(root, { minAgeMs: 0, maxDurationMs: 5000 })
    assert.equal(report.removed.length, 1, JSON.stringify(report))
    assert.equal(report.removed[0].name, 'NuL')
    assert.equal(report.scanned, 8)
    assert.deepEqual(report.errors, [])
    await assert.rejects(nativeFs.lstat(toExtendedPath(target)), { code: 'ENOENT' })
    assert.equal(await nativeFs.readFile(win.join(root, 'keep.txt'), 'utf8'), 'keep')
    for (const filePath of preserved) assert.equal(await nativeFs.readFile(toExtendedPath(filePath), 'utf8'), 'preserved')
    assert.equal(await nativeFs.readFile(toExtendedPath(nested), 'utf8'), 'nested test file')
    const linkedRoot = await scanDeviceNames(junction, { minAgeMs: 0, maxDurationMs: 5000 })
    assert.equal(linkedRoot.found.length, 0)
    assert.ok(codes(linkedRoot).includes('REPARSE_POINT'))
  } finally {
    // Every cleanup path derives only from this test's successful mkdtemp.
    for (const filePath of [target, nested, ...preserved]) {
      await nativeFs.unlink(toExtendedPath(filePath)).catch((error) => { if (error.code !== 'ENOENT') throw error })
    }
    await nativeFs.rm(root, { recursive: true, force: true })
  }
})

describe('device-name helper and Windows path validation', () => {
  it('keeps the broad name helper separate from the bare-nul deletion scope', () => {
    for (const name of ['nul', 'NUL', 'Con', 'aux', 'prn', 'com1', 'lpt9', 'nul.txt', 'con.tar.gz']) assert.equal(isDeviceName(name), true, name)
    for (const name of ['console.log', 'nulls.txt', 'com10', 'lpt0', 'nulish', 'my-nul.txt', 'CONTRACT.md', 'nul:x', 'nul.txt:ads', '../nul', 'nul/x', 'nul\\x', 'nul.', 'nul ', 'nul\n', 'nul.\n.txt']) assert.equal(isDeviceName(name), false, name)
  })

  it('adds exactly one extended drive or UNC prefix and remains idempotent', () => {
    for (const [plain, extended] of [
      ['E:/work/nul', '\\\\?\\E:\\work\\nul'],
      ['E:\\work\\nul', '\\\\?\\E:\\work\\nul'],
      ['\\\\server\\share\\work\\nul', '\\\\?\\UNC\\server\\share\\work\\nul']
    ]) {
      assert.equal(toExtendedPath(plain), extended)
      assert.equal(toExtendedPath(extended), extended)
      assert.equal(toExtendedPath(toExtendedPath(plain)), extended)
    }
  })

  it('rejects device namespace, relative, rooted, traversal and ADS paths', () => {
    for (const value of ['nul', 'E:nul', '\\work\\nul', '\\\\.\\NUL', '\\\\?\\GLOBALROOT\\Device\\x', '\\\\?\\Volume{abc}\\nul', 'E:/work/../nul', 'E:/work/./nul', 'E:/work//nul', 'E:/work/nul:ads', 'E:/work /nul']) {
      assert.throws(() => toExtendedPath(value), /path|namespace|segment|drive/i, value)
    }
  })
})

describe('scanDeviceNames targeted probes', () => {
  it('is asynchronous and returns only verified immediate bare nul without enumerating', async () => {
    const model = fakeFs({
      [ROOT]: ['nul', 'nul.txt', 'con', 'aux', 'keep.txt', { name: 'src', kind: 'directory' }],
      [ROOT + '\\src']: ['nul']
    })
    const pending = scanDeviceNames(ROOT, options(model))
    assert.ok(pending instanceof Promise)
    const report = await pending
    assert.deepEqual(report.found.map((entry) => entry.name), ['nul'])
    assert.equal(report.scanned, 8)
    assert.equal(report.visited, 8)
    assert.equal(report.truncated, false)
    assert.equal(report.aborted, false)
    assert.deepEqual(report.errors, [])
    assert.deepEqual(report.skipped, [])
    assert.equal(operations(model, 'unlink').length, 0)
    assert.ok(model.calls.every((call) => call.raw.startsWith(EXTENDED)
      || (call.path === 'E:\\' && ['lstat', 'realpath'].includes(call.operation))))
    assert.ok(operations(model, 'lstat').every((call) => call.options.bigint === true))
    assert.ok(model.calls.every((call) => call.path === 'E:\\' || call.path === ROOT
      || (win.dirname(call.path) === ROOT && NUL_NAMES.includes(win.basename(call.path)))))
    assert.doesNotThrow(() => JSON.stringify(report))
    assert.ok(Object.isFrozen(report.found[0].expected))
  })

  it('costs exactly eight asynchronous lstat probes with no nul, independent of directory size', async () => {
    for (const count of [0, 20000]) {
      const model = fakeFs({ [ROOT]: Array.from({ length: count }, (_, index) => `safe-${index}.txt`) })
      const report = await scanDeviceNames(ROOT, options(model))
      assert.equal(report.scanned, 8)
      assert.deepEqual(report.found, [])
      assert.deepEqual(report.errors, [])
      assert.equal(report.truncated, false)
      assert.deepEqual(model.calls.map((call) => [call.operation, call.path]), NUL_NAMES.map((name) => ['lstat', ROOT + '\\' + name]))
    }
  })

  it('handles all eight case-sensitive spellings as distinct files', async () => {
    const model = fakeFs({ [ROOT]: NUL_NAMES })
    const report = await sweepDeviceNames(ROOT, options(model))
    assert.deepEqual(report.removed.map((entry) => entry.name), NUL_NAMES)
    assert.equal(report.found.length, 8)
    assert.equal(report.scanned, 8)
    assert.equal(operations(model, 'unlink').length, 8)
  })

  it('deduplicates case-insensitive aliases by strong identity and preserves real basename casing', async () => {
    const model = fakeFs({ [ROOT]: ['NuL'] }, { caseInsensitive: true })
    const report = await sweepDeviceNames(ROOT, options(model))
    assert.deepEqual(report.removed, [{ path: ROOT + '\\NuL', name: 'NuL' }])
    assert.equal(report.found.length, 1)
    assert.equal(report.scanned, 8)
    assert.equal(operations(model, 'unlink').length, 1)
  })

  it('never accepts a case alias with a different identity or a differently cased parent', async () => {
    const model = fakeFs({ [ROOT]: [{ name: 'nul', realpath: ROOT + '\\NUL' }, 'NUL'] })
    const report = await scanDeviceNames(ROOT, options(model))
    assert.deepEqual(report.found.map((entry) => entry.name), ['NUL'])
    assert.ok(codes(report).includes('FILE_CHANGED'))
    const redirected = fakeFs({ [ROOT]: [{ name: 'nul', realpath: 'E:\\WORK\\nul' }] })
    const rejected = await scanDeviceNames(ROOT, options(redirected))
    assert.deepEqual(rejected.found, [])
    assert.ok(codes(rejected).includes('PATH_REDIRECTED'))
    assert.equal(operations(redirected, 'unlink').length, 0)
  })

  it('rejects directories, symlinks, junction/reparse flags, multiple links and weak identities', async () => {
    const cases = [
      [{ kind: 'link' }, 'REPARSE_POINT'],
      [{ kind: 'directory' }, 'NOT_REGULAR_FILE'],
      [{ kind: 'other' }, 'NOT_REGULAR_FILE'],
      [{ kind: 'reparse' }, 'REPARSE_POINT'],
      [{ reparseTag: 0x8000001b }, 'REPARSE_POINT'],
      [{ fileAttributes: 0x400 }, 'REPARSE_POINT'],
      [{ attributes: 0x400n }, 'REPARSE_POINT'],
      [{ nlink: 2n }, 'UNSAFE_LINK_COUNT'],
      [{ ino: 0n }, 'WEAK_IDENTITY'],
      [{ ino: 42 }, 'WEAK_IDENTITY'],
      [{ dev: 1 }, 'WEAK_IDENTITY'],
      [{ size: 2 }, 'WEAK_IDENTITY'],
      [{ mtimeNs: undefined }, 'WEAK_IDENTITY'],
      [{ ctimeNs: undefined }, 'WEAK_IDENTITY']
    ]
    for (const [spec, code] of cases) {
      const model = fakeFs({ [ROOT]: [{ name: 'nul', ...spec }] })
      const report = await scanDeviceNames(ROOT, options(model))
      assert.deepEqual(report.found, [], code)
      assert.ok(codes(report).includes(code), JSON.stringify(report))
      assert.equal(operations(model, 'unlink').length, 0)
    }
  })

  it('rejects unsafe roots before performing any I/O', async () => {
    for (const root of ['E:\\', 'E:', 'work', '/work', '\\work', '\\\\server\\share', '\\\\server\\share\\', '\\\\?\\E:\\work', '\\\\.\\E:\\work', 'E:\\work\\..\\other', 'E:\\nul\\child', 'E:\\work:ads']) {
      const model = fakeFs()
      const report = await scanDeviceNames(root, options(model))
      assert.equal(report.found.length, 0, root)
      assert.ok(report.skipped.length > 0, root)
      assert.equal(model.calls.length, 0, root)
    }
  })

  it('verifies every ancestor and rejects links, redirection and weak directory identity', async () => {
    const root = ROOT + '\\project'
    for (const dir of ['E:\\', ROOT, root]) {
      for (const patch of [{ kind: 'link' }, { realpath: 'E:\\elsewhere' }, { reparsePoint: true }, { ino: 0n }]) {
        const model = fakeFs({ [root]: ['nul'] })
        Object.assign(model.nodes.get(dir), patch)
        const report = await scanDeviceNames(root, options(model))
        assert.equal(report.found.length, 0)
        assert.ok(report.skipped.length > 0)
        assert.equal(operations(model, 'unlink').length, 0)
      }
    }
    const model = fakeFs({ [root]: ['nul'] })
    assert.equal((await scanDeviceNames(root, options(model))).found.length, 1)
    for (const dir of ['E:\\', ROOT, root]) assert.ok(operations(model, 'realpath').some((call) => call.path === dir))
  })

  it('uses UNC share and extended realpath results safely', async () => {
    const root = '\\\\server\\share\\project'
    const model = fakeFs({ [root]: ['nul'] })
    for (const [key, node] of model.nodes) node.realpath = toExtendedPath(key)
    const report = await sweepDeviceNames(root, options(model))
    assert.equal(report.removed.length, 1, JSON.stringify(report))
    assert.deepEqual(operations(model, 'unlink').map((call) => call.raw), ['\\\\?\\UNC\\server\\share\\project\\nul'])
  })

  it('rejects changes to a file or its parent during scan verification', async () => {
    for (const change of ['file', 'parent']) {
      const model = fakeFs()
      model.hooks.realpath = ({ path: filePath }) => {
        if (filePath === ROOT + '\\nul') model.nodes.get(change === 'file' ? filePath : ROOT).ino += 1n
      }
      const report = await scanDeviceNames(ROOT, options(model))
      assert.equal(report.found.length, 0)
      assert.ok(codes(report).includes(change === 'file' ? 'FILE_CHANGED' : 'DIRECTORY_CHANGED'))
    }
  })

  it('allows a zero time budget without filesystem calls and rejects invalid limits', async () => {
    const model = fakeFs()
    const report = await scanDeviceNames(ROOT, options(model, { maxDurationMs: 0 }))
    assert.equal(report.truncated, true)
    assert.deepEqual(codes(report), ['TIME_LIMIT'])
    assert.equal(model.calls.length, 0)
    for (const invalid of [{ maxDurationMs: -1 }, { maxDurationMs: Infinity }, { maxDurationMs: NaN }, { minAgeMs: -1 }, { authorize: true }, { now: 1 }, { wallNow: 1 }]) {
      const invalidReport = await scanDeviceNames(ROOT, options(model, invalid))
      assert.equal(invalidReport.errors[0].code, 'INVALID_OPTIONS')
    }
    assert.equal(model.calls.length, 0)
  })

  it('stops at the duration limit during either successful or absent-file probes', async () => {
    for (const entries of [['nul'], []]) {
      const model = fakeFs({ [ROOT]: entries })
      let clock = 0
      model.hooks.lstat = () => { clock = 10 }
      const report = await scanDeviceNames(ROOT, options(model, { now: () => clock, maxDurationMs: 10 }))
      assert.equal(report.truncated, true)
      assert.equal(report.aborted, false)
      assert.ok(codes(report).includes('TIME_LIMIT'))
      assert.equal(operations(model, 'lstat').length, 1)
      assert.equal(report.found.length, 0)
    }
  })

  it('supports abort before start and while a probe is in flight', async () => {
    const model = fakeFs()
    const controller = new AbortController()
    controller.abort()
    const report = await scanDeviceNames(ROOT, options(model, { signal: controller.signal }))
    assert.equal(report.aborted, true)
    assert.equal(model.calls.length, 0)
    const late = new AbortController()
    model.hooks.lstat = () => { late.abort() }
    const stopped = await scanDeviceNames(ROOT, options(model, { signal: late.signal }))
    assert.equal(stopped.aborted, true)
    assert.equal(stopped.truncated, true)
    assert.equal(operations(model, 'lstat').length, 1)
    assert.equal(stopped.found.length, 0)
  })

  it('fails closed on permission denial, callback exceptions and asynchronous callbacks', async () => {
    for (const authorize of [() => false, () => { throw new Error('revoked') }, async () => true]) {
      const model = fakeFs()
      const report = await sweepDeviceNames(ROOT, options(model, { authorize }))
      assert.ok(codes(report).includes('AUTHORIZATION_DENIED'))
      assert.equal(model.calls.length, 0)
    }
  })

  it('skips recent and future mtimes, with an explicit zero-age opt out', async () => {
    for (const mtimeNs of [BigInt(NOW - 100) * 1000000n, BigInt(NOW + 1000) * 1000000n]) {
      const model = fakeFs({ [ROOT]: [{ name: 'nul', mtimeNs }] })
      const report = await scanDeviceNames(ROOT, options(model))
      assert.deepEqual(codes(report), ['FILE_TOO_RECENT'])
      assert.equal((await scanDeviceNames(ROOT, options(model, { minAgeMs: 0 }))).found.length, 1)
    }
  })

  it('reports lstat and realpath errors with operation and path while ignoring ENOENT probes', async () => {
    for (const operation of ['lstat', 'realpath']) {
      const model = fakeFs()
      model.hooks[operation] = () => { throw failure('EACCES') }
      const report = await scanDeviceNames(ROOT, options(model))
      assert.ok(report.errors.some((entry) => entry.operation === operation && entry.code === 'EACCES' && entry.path), operation)
      assert.equal(report.found.length, 0)
    }
    const model = fakeFs()
    model.hooks.lstat = () => { throw null }
    assert.ok((await scanDeviceNames(ROOT, options(model))).errors.every((item) => item.code === 'UNKNOWN'))
  })

  it('is a no-op on non-Windows platforms even when fs is injected', async () => {
    const model = fakeFs()
    for (const fn of [scanDeviceNames, sweepDeviceNames]) {
      const report = await fn(ROOT, options(model, { platform: 'linux' }))
      assert.deepEqual(codes(report), ['UNSUPPORTED_PLATFORM'])
      assert.equal(report.scanned, 0)
    }
    assert.equal(model.calls.length, 0)
  })
})

describe('removeDeviceEntry', () => {
  it('accepts only a scan-issued capability and consumes it once, using an extended unlink path', async () => {
    const model = fakeFs()
    const entry = await candidate(model)
    assert.deepEqual(await remove(model, entry), { ok: true })
    assert.deepEqual(operations(model, 'unlink').map((call) => call.raw), ['\\\\?\\E:\\work\\nul'])
    const repeated = await remove(model, entry)
    assert.equal(repeated.code, 'UNVERIFIED_CANDIDATE')
    assert.equal(operations(model, 'unlink').length, 1)
  })

  it('rejects absent, forged, serialized, mismatched and cross-adapter credentials', async () => {
    const model = fakeFs()
    const entry = await candidate(model)
    const attempts = [
      { expected: undefined }, { expected: { ...entry.expected } },
      { expected: JSON.parse(JSON.stringify(entry.expected)) }, { root: 'E:\\other' },
      { fs: fakeFs().fs }
    ]
    for (const extra of attempts) assert.equal((await remove(model, entry, extra)).ok, false)
    assert.equal(operations(model, 'unlink').length, 0)
    for (const name of ['ordinary.txt', 'nul.txt', 'aux', 'con']) {
      assert.equal((await removeDeviceEntry(ROOT + '\\' + name, options(model, { root: ROOT, expected: entry.expected }))).code, 'NOT_NUL_NAME')
    }
    for (const target of ['E:\\work2\\nul', ROOT + '\\child\\nul']) {
      assert.equal((await removeDeviceEntry(target, options(model, { root: ROOT, expected: entry.expected }))).code, 'OUTSIDE_ROOT')
    }
    assert.equal((await remove(model, entry)).ok, true)
  })

  it('does not delete on other platforms or with unsafe roots and namespaces', async () => {
    const model = fakeFs()
    const entry = await candidate(model)
    const result = await remove(model, entry, { platform: 'linux' })
    assert.equal(result.code, 'UNSUPPORTED_PLATFORM')
    for (const root of ['E:\\', '.', '\\\\?\\E:\\work']) assert.equal((await remove(model, entry, { root })).ok, false)
    for (const target of ['\\\\.\\NUL', 'E:\\work\\..\\nul', 'E:\\work\\nul:ads']) {
      assert.equal((await removeDeviceEntry(target, options(model, { root: ROOT, expected: entry.expected }))).ok, false)
    }
    assert.equal(operations(model, 'unlink').length, 0)
  })

  it('fails closed when file dev, inode, size, mtime or ctime changes', async () => {
    for (const key of ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs']) {
      const model = fakeFs()
      const entry = await candidate(model)
      model.nodes.get(entry.path)[key] += 1n
      const result = await remove(model, entry)
      assert.equal(result.code, 'FILE_CHANGED', key)
      assert.equal(result.skipped, true)
      assert.equal(operations(model, 'unlink').length, 0)
    }
  })

  it('fails closed on new symlink, directory, reparse, hardlink, redirect or weak identity', async () => {
    for (const patch of [{ kind: 'link' }, { kind: 'directory' }, { reparsePoint: true }, { nlink: 2n }, { realpath: 'E:\\other\\nul' }, { ino: 0n }]) {
      const model = fakeFs()
      const entry = await candidate(model)
      Object.assign(model.nodes.get(entry.path), patch)
      const result = await remove(model, entry)
      assert.equal(result.ok, false)
      assert.equal(result.skipped, true)
      assert.equal(operations(model, 'unlink').length, 0)
    }
  })

  it('rechecks root and all parent identities, links and realpath after scanning', async () => {
    const root = ROOT + '\\project'
    for (const changed of ['E:\\', ROOT, root]) {
      for (const patch of [{ ino: 9999n }, { kind: 'link' }, { realpath: 'E:\\other' }]) {
        const model = fakeFs({ [root]: ['nul'] })
        const entry = await candidate(model, {}, root)
        Object.assign(model.nodes.get(changed), patch)
        const result = await remove(model, entry)
        assert.equal(result.ok, false)
        assert.equal(result.skipped, true)
        assert.equal(operations(model, 'unlink').length, 0)
      }
    }
  })

  it('catches a file swap at final lstat and a parent swap during file inspection', async () => {
    const model = fakeFs()
    const entry = await candidate(model)
    let reads = 0
    model.hooks.lstat = ({ path: filePath }) => {
      if (filePath === entry.path && ++reads === 3) model.nodes.get(filePath).ino += 1n
    }
    assert.equal((await remove(model, entry)).code, 'FILE_CHANGED')
    assert.equal(operations(model, 'unlink').length, 0)
    const other = fakeFs()
    const otherEntry = await candidate(other)
    other.hooks.realpath = ({ path: filePath }) => {
      if (filePath === otherEntry.path) other.nodes.get(ROOT).ino += 1n
    }
    assert.equal((await remove(other, otherEntry)).code, 'DIRECTORY_CHANGED')
    assert.equal(operations(other, 'unlink').length, 0)
  })

  it('checks abort and dynamic authorization immediately before unlink', async () => {
    for (const mode of ['abort', 'authorize']) {
      const model = fakeFs()
      const entry = await candidate(model)
      const controller = new AbortController()
      let allowed = true
      let reads = 0
      model.hooks.lstat = ({ path: filePath }) => {
        if (filePath === entry.path && ++reads === 3) {
          if (mode === 'abort') controller.abort()
          else allowed = false
        }
      }
      const result = await remove(model, entry, { signal: controller.signal, authorize: () => allowed })
      assert.equal(result.code, mode === 'abort' ? 'ABORTED' : 'AUTHORIZATION_DENIED')
      assert.equal(operations(model, 'unlink').length, 0)
    }
  })

  it('reports unlink failures distinctly from safety skips', async () => {
    const model = fakeFs()
    const entry = await candidate(model)
    model.hooks.unlink = () => { throw failure('EBUSY') }
    const result = await remove(model, entry)
    assert.equal(result.ok, false)
    assert.equal(result.skipped, false)
    assert.equal(result.code, 'EBUSY')
    assert.equal(result.operation, 'unlink')
  })
})

describe('sweepDeviceNames reports and shared budget', () => {
  it('aggregates removed, failed, skipped, errors and probe counts', async () => {
    const model = fakeFs({ [ROOT]: ['nul', 'NUL', 'nul.txt', 'aux', { name: 'NuL', kind: 'directory' }] })
    model.hooks.unlink = ({ path: filePath }) => { if (filePath.endsWith('NUL')) throw failure('EPERM') }
    const report = await sweepDeviceNames(ROOT, options(model))
    assert.deepEqual(report.removed, [{ path: ROOT + '\\nul', name: 'nul' }])
    assert.equal(report.failed[0].name, 'NUL')
    assert.equal(report.failed[0].code, 'EPERM')
    assert.equal(report.errors[0].operation, 'unlink')
    assert.ok(codes(report).includes('NOT_REGULAR_FILE'))
    assert.equal(report.scanned, 8)
    assert.equal(report.truncated, false)
    assert.equal(report.aborted, false)
  })

  it('shares the duration budget between probing and deletion', async () => {
    const model = fakeFs()
    let clock = 0
    let fileRealpaths = 0
    model.hooks.realpath = ({ path: filePath }) => {
      if (filePath === ROOT + '\\nul' && ++fileRealpaths === 3) clock = 10
    }
    const report = await sweepDeviceNames(ROOT, options(model, { now: () => clock, maxDurationMs: 10 }))
    assert.equal(report.found.length, 1)
    assert.equal(report.removed.length, 0)
    assert.equal(report.truncated, true)
    assert.ok(codes(report).includes('TIME_LIMIT'))
    assert.equal(operations(model, 'unlink').length, 0)
  })

  it('counts an issued unlink accurately when abort occurs and stops further deletion', async () => {
    for (const names of [['nul'], ['nul', 'NUL']]) {
      const model = fakeFs({ [ROOT]: names })
      const controller = new AbortController()
      model.hooks.unlink = () => { controller.abort() }
      const report = await sweepDeviceNames(ROOT, options(model, { signal: controller.signal }))
      assert.equal(report.removed.length, 1)
      assert.equal(report.skipped.filter((entry) => entry.code === 'ABORTED').length, 1)
      assert.equal(report.aborted, true)
      assert.equal(report.truncated, true)
      assert.equal(operations(model, 'unlink').length, 1)
    }
  })

  it('accepts an fs module with an async promises surface', async () => {
    const model = fakeFs()
    const report = await sweepDeviceNames(ROOT, options(model, { fs: { promises: model.fs } }))
    assert.equal(report.removed.length, 1)
  })
})
