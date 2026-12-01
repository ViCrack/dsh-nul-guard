import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  isDeviceName,
  removeDeviceEntry,
  scanDeviceNames,
  sweepDeviceNames,
  toExtendedPath
} from '../src/sanitize.js'

/** Build the minimal `readdirSync` surface the scanner uses. */
function fakeFs(tree) {
  const calls = []
  return {
    calls,
    readdirSync(dir) {
      const node = tree[dir]
      if (node === undefined) {
        const error = new Error(`ENOENT: ${dir}`)
        error.code = 'ENOENT'
        throw error
      }
      return node.map((entry) => ({
        name: entry.name,
        isDirectory: () => entry.dir === true,
        isSymbolicLink: () => entry.link === true
      }))
    }
  }
}

describe('isDeviceName', () => {
  it('matches reserved names with and without extensions', () => {
    for (const name of ['nul', 'NUL', 'Con', 'aux', 'prn', 'com1', 'lpt9', 'nul.txt', 'con.tar.gz']) {
      assert.equal(isDeviceName(name), true, name)
    }
  })

  it('does not match legitimate lookalikes', () => {
    for (const name of ['console.log', 'nulls.txt', 'com10', 'lpt0', 'nulish', 'my-nul.txt', 'CONTRACT.md']) {
      assert.equal(isDeviceName(name), false, name)
    }
  })
})

describe('toExtendedPath', () => {
  it('prefixes a drive path the way DeleteFileW needs', () => {
    assert.equal(toExtendedPath('E:/work/nul'), '\\\\?\\E:\\work\\nul')
    assert.equal(toExtendedPath('E:\\work\\nul'), '\\\\?\\E:\\work\\nul')
  })

  it('translates UNC paths', () => {
    assert.equal(toExtendedPath('\\\\server\\share\\nul'), '\\\\?\\UNC\\server\\share\\nul')
  })
})

describe('scanDeviceNames', () => {
  const root = path.resolve('/work')
  const tree = {
    [root]: [
      { name: 'nul' },
      { name: 'readme.md' },
      { name: 'src', dir: true },
      { name: 'node_modules', dir: true }
    ],
    [path.join(root, 'src')]: [
      { name: 'con' },
      { name: 'index.js' },
      { name: 'deep', dir: true }
    ],
    [path.join(root, 'src', 'deep')]: [{ name: 'com1' }],
    [path.join(root, 'node_modules')]: [{ name: 'nul' }]
  }

  it('finds reserved names and skips excluded directories', () => {
    const report = scanDeviceNames(root, { fs: fakeFs(tree) })
    const names = report.found.map((entry) => entry.name).sort()
    assert.deepEqual(names, ['com1', 'con', 'nul'])
    assert.equal(report.visited, 8)
    assert.equal(report.truncated, false)
    assert.deepEqual(report.errors, [])
  })

  it('respects the depth limit', () => {
    const report = scanDeviceNames(root, { fs: fakeFs(tree), depth: 1 })
    assert.deepEqual(report.found.map((entry) => entry.name), ['nul'])
  })

  it('stops at maxEntries and reports truncation', () => {
    const report = scanDeviceNames(root, { fs: fakeFs(tree), maxEntries: 2 })
    assert.equal(report.truncated, true)
    assert.ok(report.found.length <= 2)
  })

  it('reports unreadable directories instead of throwing', () => {
    const report = scanDeviceNames(path.resolve('/missing'), { fs: fakeFs({}) })
    assert.equal(report.found.length, 0)
    assert.equal(report.errors.length, 1)
    assert.match(report.errors[0].message, /ENOENT/)
  })
})

describe('removeDeviceEntry', () => {
  it('deletes through the extended path on Windows', () => {
    const seen = []
    const result = removeDeviceEntry('E:/work/nul', {
      platform: 'win32',
      fs: { unlinkSync: (target) => seen.push(target) }
    })
    assert.deepEqual(result, { ok: true })
    assert.deepEqual(seen, ['\\\\?\\E:\\work\\nul'])
  })

  it('passes the plain path elsewhere', () => {
    const seen = []
    removeDeviceEntry('/work/nul', { platform: 'linux', fs: { unlinkSync: (target) => seen.push(target) } })
    assert.deepEqual(seen, ['/work/nul'])
  })

  it('reports failures instead of throwing', () => {
    const result = removeDeviceEntry('E:/work/nul', {
      platform: 'win32',
      fs: { unlinkSync: () => { const error = new Error('denied'); error.code = 'EPERM'; throw error } }
    })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'EPERM')
  })
})

describe('sweepDeviceNames', () => {
  it('removes what it finds and reports the rest', () => {
    const root = path.resolve('/work')
    const tree = {
      [root]: [{ name: 'nul' }, { name: 'aux' }, { name: 'keep.txt' }]
    }
    const removed = []
    const report = sweepDeviceNames(root, {
      platform: 'win32',
      fs: {
        readdirSync: fakeFs(tree).readdirSync,
        unlinkSync: (target) => {
          if (target.includes('aux')) {
            const error = new Error('busy')
            error.code = 'EBUSY'
            throw error
          }
          removed.push(target)
        }
      }
    })
    assert.equal(report.removed.length, 1)
    assert.equal(report.removed[0].name, 'nul')
    assert.equal(report.failed.length, 1)
    assert.equal(report.failed[0].code, 'EBUSY')
    assert.deepEqual(removed, ['\\\\?\\' + root.replace(/\//g, '\\') + '\\nul'])
  })
})
