import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installNativeCurl, NATIVE_CURL_INIT } from '../src/native-curl.js'

const INIT = 'E:/Plugin home/native-curl.sh'
const CURL = 'C:/Windows/System32/curl.exe'
const PREVIOUS = 'E:/Shell home/previous.sh'
const KEYS = ['BASH_ENV', 'NUL_GUARD_NATIVE_CURL', 'NUL_GUARD_PREVIOUS_BASH_ENV']
const slash = (file) => file.replaceAll('\\', '/')

function fakeFiles(...paths) {
  const files = new Set(paths.map(slash))
  const calls = []
  return {
    calls,
    stat(file) {
      calls.push(file)
      if (!files.has(slash(file))) throw new Error(`ENOENT: ${file}`)
      return { isFile: () => true }
    },
  }
}

function install(env, stat, options = {}) {
  return installNativeCurl({ env, platform: 'win32', scriptFile: INIT, stat, ...options })
}

// Every test uses a separate fake environment, and verifies the real one was untouched.
function test(name, run) {
  it(name, () => {
    const realEnvironment = { ...process.env }
    try {
      run()
    } finally {
      assert.deepEqual({ ...process.env }, realEnvironment, 'must not mutate process.env')
    }
  })
}

function rejectUnchanged(env, options = {}, stat = () => ({ isFile: () => true }), pattern = /./) {
  const before = { ...env }
  assert.throws(() => install(env, stat, options), pattern)
  assert.deepEqual({ ...env }, before)
}

describe('native curl environment installation', () => {
  test('does nothing on non-Windows without accessing the environment or filesystem', () => {
    const unexpected = () => assert.fail('non-Windows must not access dependencies')
    const env = new Proxy({}, { get: unexpected, ownKeys: unexpected, set: unexpected, deleteProperty: unexpected })
    for (const platform of ['linux', 'darwin', 'freebsd']) {
      const scope = install(env, unexpected, { platform, scriptFile: 'invalid' })
      assert.equal(scope.enabled, false)
      assert.equal(scope.curlPath, undefined)
      scope.dispose()
      scope.dispose()
    }
  })

  for (const [label, roots, expected] of [
    ['SystemRoot', { SystemRoot: 'C:/Windows' }, CURL],
    ['mixed-case SystemRoot', { sYsTeMrOoT: 'C:\\Windows' }, CURL],
    ['WINDIR fallback', { WINDIR: 'D:/Windows' }, 'D:/Windows/System32/curl.exe'],
    ['mixed-case WINDIR fallback', { wInDiR: 'D:\\Windows' }, 'D:/Windows/System32/curl.exe'],
    ['SystemRoot precedence', { SystemRoot: 'C:/Windows', WINDIR: 'D:/Windows' }, CURL],
  ]) {
    test(`finds only the system curl through ${label}`, () => {
      const env = { ...roots, Path: 'E:/wrappers;E:/tools', UNRELATED: 'unchanged' }
      const before = { ...env }
      const { stat, calls } = fakeFiles(expected, INIT)
      const scope = install(env, stat)
      try {
        assert.equal(scope.enabled, true)
        assert.equal(scope.curlPath, expected)
        assert.deepEqual(env, { ...before, BASH_ENV: INIT, NUL_GUARD_NATIVE_CURL: expected, NUL_GUARD_PREVIOUS_BASH_ENV: '' })
        assert.deepEqual(calls.map(slash), [expected, INIT])
      } finally {
        scope.dispose()
      }
      assert.deepEqual(env, before)
    })
  }

  test('uses the exported initializer by default while stat remains fake', () => {
    const env = { SystemRoot: 'C:/Windows' }
    const { stat, calls } = fakeFiles(CURL, NATIVE_CURL_INIT)
    const scope = installNativeCurl({ env, platform: 'win32', stat })
    try {
      assert.equal(env.BASH_ENV, slash(NATIVE_CURL_INIT))
      assert.deepEqual(calls.map(slash), [CURL, slash(NATIVE_CURL_INIT)])
    } finally {
      scope.dispose()
    }
    assert.deepEqual(env, { SystemRoot: 'C:/Windows' })
  })

  test('rejects missing or non-absolute Windows roots before stat and leaves all keys intact', () => {
    const stat = () => assert.fail('invalid roots must not be looked up')
    for (const root of [undefined, '', 'Windows', 'C:Windows', '/c/Windows', 'https://example.test/Windows']) {
      const env = { Path: 'E:/wrappers', bash_env: PREVIOUS }
      if (root !== undefined) env.SystemRoot = root
      rejectUnchanged(env, {}, stat, /SystemRoot or WINDIR/)
    }
  })

  test('rejects conflicting root or BASH_ENV key casing without mutating the environment', () => {
    for (const env of [
      { SystemRoot: 'C:/Windows', SYSTEMROOT: 'D:/Windows' },
      { WINDIR: 'C:/Windows', windir: 'D:/Windows' },
      { SystemRoot: 'C:/Windows', BASH_ENV: PREVIOUS, bash_env: PREVIOUS },
    ]) rejectUnchanged(env, {}, undefined, /Conflicting environment keys/)
  })

  for (const [label, path] of [['curl executable', CURL], ['initializer', INIT], ['previous BASH_ENV', PREVIOUS]]) {
    for (const failure of ['missing', 'directory']) {
      test(`rejects a ${failure} ${label} without modifying any environment key`, () => {
        const env = { SystemRoot: 'C:/Windows', bash_env: PREVIOUS, nul_guard_native_curl: 'old', NUL_GUARD_PREVIOUS_BASH_ENV: '' }
        const stat = (file) => {
          if (slash(file) !== path) return { isFile: () => true }
          if (failure === 'missing') throw new Error('ENOENT: missing fixture')
          return { isFile: () => false }
        }
        rejectUnchanged(env, {}, stat, failure === 'missing' ? /ENOENT/ : /regular files/)
      })
    }
  }

  for (const target of ['scriptFile', 'BASH_ENV']) {
    test(`rejects URLs, relative paths and control characters in ${target}`, () => {
      for (const path of ['relative.sh', 'E:relative.sh', 'https://example.test/init.sh', 'file:///E:/init.sh', 'E:/bad\0name.sh', 'E:/bad\nname.sh', 'E:/bad\tname.sh']) {
        const env = { SystemRoot: 'C:/Windows', UNRELATED: 'preserve' }
        const options = target === 'scriptFile' ? { scriptFile: path } : {}
        if (target === 'BASH_ENV') env.bash_env = path
        rejectUnchanged(env, options, undefined, /literal absolute file paths/)
      }
    })

    test(`rejects shell expansions in ${target} rather than changing their meaning`, () => {
      for (const path of ['E:/$(command)/init.sh', 'E:/`command`/init.sh', 'E:/${HOME}/init.sh', 'E:/$HOME/init.sh', 'E:/literal$sign/init.sh']) {
        const env = { SystemRoot: 'C:/Windows', Path: 'unchanged' }
        const options = target === 'scriptFile' ? { scriptFile: path } : {}
        if (target === 'BASH_ENV') env.BASH_ENV = path
        rejectUnchanged(env, options, undefined, /without shell expansions/)
      }
    })
  }

  test('preserves spaces, Unicode and non-expanding punctuation as literal path data', () => {
    const root = 'C:/Windows Tools & QA!#(2)'
    const init = "E:/插件 & !;#'()[]/native-curl.sh"
    const previous = "E:/用户 shell & !;#'()[]/previous.sh"
    const expected = root + '/System32/curl.exe'
    const env = { SystemRoot: root, BASH_ENV: previous, Path: 'E:/wrappers' }
    const before = { ...env }
    const { stat, calls } = fakeFiles(expected, init, previous)
    const scope = install(env, stat, { scriptFile: init })
    try {
      assert.equal(scope.curlPath, expected)
      assert.equal(env.BASH_ENV, init)
      assert.equal(env.NUL_GUARD_PREVIOUS_BASH_ENV, previous)
      assert.deepEqual(calls.map(slash), [expected, init, previous])
    } finally {
      scope.dispose()
    }
    assert.deepEqual(env, before)
  })

  test('chains the previous BASH_ENV and restores original spellings and values', () => {
    const env = {
      SystemRoot: 'C:/Windows', bAsH_eNv: 'E:\\Shell home\\previous.sh',
      nul_guard_native_curl: 'old native curl', NuL_GuArD_PrEvIoUs_BaSh_EnV: '', Path: 'E:/wrappers',
    }
    const before = { ...env }
    const { stat } = fakeFiles(CURL, INIT, PREVIOUS)
    const scope = install(env, stat)
    try {
      assert.equal(env.BASH_ENV, INIT)
      assert.equal(env.NUL_GUARD_PREVIOUS_BASH_ENV, PREVIOUS)
      assert.equal('bAsH_eNv' in env, false)
      assert.equal('nul_guard_native_curl' in env, false)
      assert.equal('NuL_GuArD_PrEvIoUs_BaSh_EnV' in env, false)
    } finally {
      scope.dispose()
    }
    assert.deepEqual(env, before)
  })

  test('distinguishes an originally empty BASH_ENV from an absent key on disposal', () => {
    for (const originals of [{}, { bash_env: '', nul_guard_native_curl: '', nul_guard_previous_bash_env: '' }]) {
      const env = { SystemRoot: 'C:/Windows', ...originals }
      const before = { ...env }
      const { stat, calls } = fakeFiles(CURL, INIT)
      const scope = install(env, stat)
      try {
        assert.equal(env.NUL_GUARD_PREVIOUS_BASH_ENV, '')
        assert.deepEqual(calls.map(slash), [CURL, INIT])
      } finally {
        scope.dispose()
      }
      assert.deepEqual(env, before)
      scope.dispose()
      assert.deepEqual(env, before)
    }
  })

  test('rejects an orphaned initializer as its own previous BASH_ENV, including case aliases', () => {
    for (const previous of [INIT, INIT.toLowerCase(), INIT.replaceAll('/', '\\')]) {
      rejectUnchanged({ SystemRoot: 'C:/Windows', BASH_ENV: previous }, {}, undefined, /without an active owner/)
    }
  })

  test('keeps shared environment settings until the final scope, with idempotent disposal', () => {
    const env = { SystemRoot: 'C:/Windows', bash_env: PREVIOUS, Path: 'E:/wrappers' }
    const before = { ...env }
    const { stat } = fakeFiles(CURL, INIT, PREVIOUS)
    const first = install(env, stat)
    const second = install(env, () => assert.fail('shared scopes must not repeat file lookup'))
    const installed = { ...env }
    try {
      assert.equal(first.curlPath, second.curlPath)
      first.dispose()
      first.dispose()
      assert.deepEqual(env, installed)
      second.dispose()
      second.dispose()
      assert.deepEqual(env, before)
    } finally {
      first.dispose()
      second.dispose()
    }
    const next = install(env, stat)
    next.dispose()
    assert.deepEqual(env, before)
  })

  test('owns fake environment objects independently', () => {
    const firstEnv = { SystemRoot: 'C:/Windows' }
    const secondEnv = { SystemRoot: 'C:/Windows' }
    const { stat } = fakeFiles(CURL, INIT)
    const first = install(firstEnv, stat)
    const second = install(secondEnv, stat)
    try {
      first.dispose()
      assert.deepEqual(firstEnv, { SystemRoot: 'C:/Windows' })
      assert.equal(secondEnv.BASH_ENV, INIT)
    } finally {
      first.dispose()
      second.dispose()
    }
    assert.deepEqual(secondEnv, { SystemRoot: 'C:/Windows' })
  })

  for (const key of KEYS) {
    test(`preserves external replacement or deletion of ${key} on disposal`, () => {
      for (const change of ['replace', 'delete']) {
        const env = { SystemRoot: 'C:/Windows', BASH_ENV: PREVIOUS, NUL_GUARD_NATIVE_CURL: 'old curl', NUL_GUARD_PREVIOUS_BASH_ENV: 'old previous', Path: 'old path' }
        const expected = { ...env, Path: 'external path' }
        const { stat } = fakeFiles(CURL, INIT, PREVIOUS)
        const scope = install(env, stat)
        env.Path = expected.Path
        if (change === 'delete') {
          delete env[key]
          delete expected[key]
        } else {
          env[key] = expected[key] = 'E:/external/change.sh'
        }
        scope.dispose()
        scope.dispose()
        assert.deepEqual(env, expected)
      }
    })

    test(`rejects a new scope after an external change of ${key}`, () => {
      const env = { SystemRoot: 'C:/Windows' }
      const { stat } = fakeFiles(CURL, INIT)
      const first = install(env, stat)
      try {
        env[key] = 'E:/external/change.sh'
        const changed = { ...env }
        assert.throws(() => install(env, () => assert.fail('must reject the stale lease before stat')), /environment changed/)
        assert.deepEqual(env, changed)
      } finally {
        first.dispose()
      }
      assert.deepEqual(env, { SystemRoot: 'C:/Windows', [key]: 'E:/external/change.sh' })
    })
  }

  test('does not overwrite externally introduced conflicting key aliases', () => {
    const env = { SystemRoot: 'C:/Windows' }
    const { stat } = fakeFiles(CURL, INIT)
    const scope = install(env, stat)
    try {
      env.bash_env = 'E:/external/other.sh'
      const changed = { ...env }
      assert.throws(() => install(env, stat), /Conflicting environment keys/)
      assert.deepEqual(env, changed)
    } finally {
      scope.dispose()
    }
    assert.deepEqual(env, { SystemRoot: 'C:/Windows', BASH_ENV: INIT, bash_env: 'E:/external/other.sh' })
  })

  for (const failingKey of KEYS) {
    test(`rolls back every original key when writing ${failingKey} fails after deletion`, () => {
      const original = { SystemRoot: 'C:/Windows', bash_env: PREVIOUS, nul_guard_native_curl: 'old curl', nul_guard_previous_bash_env: '', Path: 'E:/wrappers' }
      let failOnce = true
      const env = new Proxy({ ...original }, {
        set(target, key, value) {
          if (key === failingKey && failOnce) {
            failOnce = false
            throw new Error('injected write failure')
          }
          target[key] = value
          return true
        },
      })
      const { stat } = fakeFiles(CURL, INIT, PREVIOUS)
      assert.throws(() => install(env, stat), /injected write failure/)
      assert.deepEqual({ ...env }, original)
      const retry = install(env, stat)
      try {
        assert.equal(retry.enabled, true)
        assert.equal(env.NUL_GUARD_NATIVE_CURL, CURL)
      } finally {
        retry.dispose()
      }
      assert.deepEqual({ ...env }, original)
    })
  }
})
