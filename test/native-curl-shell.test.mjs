import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'
import { NATIVE_CURL_INIT, installNativeCurl } from '../src/native-curl.js'

// DSH supplies its real executor as BASH; CI can explicitly select one.
const bash = process.env.NUL_GUARD_TEST_BASH || process.env.BASH
  || (process.platform === 'win32' ? undefined : '/bin/bash')
const available = Boolean(bash && existsSync(bash))
if ((process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true') && !available) {
  throw new Error('Bash is required in CI for native curl shell integration tests; set NUL_GUARD_TEST_BASH to an existing executable')
}
const portable = (path) => path.replaceAll('\\', '/')

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'nul-guard shell '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const previous = join(dir, 'previous init.sh')
  writeFileSync(previous, 'export NUL_GUARD_CHAIN_TEST=loaded\n')
  const env = { ...process.env, BASH_ENV: portable(NATIVE_CURL_INIT),
    NUL_GUARD_NATIVE_CURL: portable(process.execPath),
    NUL_GUARD_PREVIOUS_BASH_ENV: portable(previous) }
  delete env.NUL_GUARD_INIT_RUNNING
  return { dir, env }
}

function run(args, env) {
  const result = spawnSync(bash, args, { env, encoding: 'utf8', timeout: 10000 })
  assert.equal(result.error, undefined)
  assert.equal(result.signal, null)
  return result
}

it('real Bash preserves argv, stdout, stderr and exit code for both curl function names', { skip: !available }, (t) => {
  const { env } = fixture(t)
  for (const command of ['curl', 'curl.exe']) {
    const result = run(['-c', `${command} -e 'console.log(JSON.stringify(process.argv.slice(1))); console.error("stderr-ok"); process.exit(23)' '' 'a b' '$(echo forbidden)' 'quote"'`], env)
    assert.equal(result.status, 23, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout.trim()), ['', 'a b', '$(echo forbidden)', 'quote"'])
    assert.match(result.stderr, /stderr-ok/)
  }
})

it('real script entry chains prior init and nested non-interactive shells initialize again', { skip: !available }, (t) => {
  const { dir, env } = fixture(t)
  const script = join(dir, 'caller script.sh')
  env.NUL_GUARD_NESTED_SCRIPT = portable(join(dir, 'nested.sh'))
  writeFileSync(env.NUL_GUARD_NESTED_SCRIPT, `curl.exe -e 'process.stdout.write("nested-ok")'\n`)
  writeFileSync(script, `test "$NUL_GUARD_CHAIN_TEST" = loaded || exit 41\ncurl -e 'process.stdout.write("script-ok")'\n"$BASH" "$NUL_GUARD_NESTED_SCRIPT"\n`)
  const result = run([portable(script)], env)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, 'script-oknested-ok')
})

it('child shells launched during previous initialization still install curl without same-shell recursion', { skip: !available }, (t) => {
  const { dir, env } = fixture(t)
  env.NUL_GUARD_NESTED_SCRIPT = portable(join(dir, 'during-init.sh'))
  delete env.NUL_GUARD_CHAIN_SPAWNED
  writeFileSync(env.NUL_GUARD_NESTED_SCRIPT,
    `test "$(type -t curl)" = function || exit 43\ntest "$(type -t curl.exe)" = function || exit 44\ncurl.exe -e 'process.stdout.write("during-init;")'\n`)
  writeFileSync(env.NUL_GUARD_PREVIOUS_BASH_ENV,
    `if [ "\${NUL_GUARD_CHAIN_SPAWNED:-}" != 1 ]; then\n  export NUL_GUARD_CHAIN_SPAWNED=1\n  "$BASH" "$NUL_GUARD_NESTED_SCRIPT" || return $?\nfi\n. "$BASH_ENV"\n`)
  const result = run(['-c', `test -z "\${NUL_GUARD_INIT_RUNNING:-}" || exit 45; curl -e 'process.stdout.write("after-init")'`], env)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, 'during-init;after-init')
})

it('native initialization replaces prior curl aliases while retaining other init effects', { skip: !available }, (t) => {
  const { env } = fixture(t)
  writeFileSync(env.NUL_GUARD_PREVIOUS_BASH_ENV,
    'export NUL_GUARD_CHAIN_TEST=loaded\nshopt -s expand_aliases\nalias curl="false"\nalias curl.exe="false"\n')
  const result = run(['-c', 'test "$NUL_GUARD_CHAIN_TEST" = loaded && curl -e \'process.stdout.write("alias-ok")\' && curl.exe -e \'process.stdout.write("exe-ok")\''], env)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, 'alias-okexe-ok')
})

it('missing native curl never silently falls back to a PATH executable', { skip: !available }, (t) => {
  const { env } = fixture(t)
  env.NUL_GUARD_NATIVE_CURL = ''
  const result = run(['-c', 'curl --version'], env)
  assert.equal(result.status, 127)
  assert.match(result.stderr, /native curl path is unavailable/)
  assert.equal(result.stdout, '')
})

it('Windows process setup selects actual System32 curl for command and script entries', {
  skip: !available || process.platform !== 'win32'
}, (t) => {
  const { dir } = fixture(t)
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (['BASH_ENV', 'NUL_GUARD_NATIVE_CURL', 'NUL_GUARD_PREVIOUS_BASH_ENV', 'NUL_GUARD_INIT_RUNNING'].includes(key.toUpperCase())) delete env[key]
  }
  const before = { ...env }
  const lease = installNativeCurl({ env })
  try {
    const script = join(dir, 'version.sh')
    writeFileSync(script, 'curl.exe --version\n')
    for (const args of [['-c', 'curl --version'], [portable(script)]]) {
      const result = run(args, env)
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /^curl .*Windows/m)
      assert.match(result.stdout, /Schannel/)
    }
  } finally {
    lease.dispose()
  }
  assert.deepEqual(env, before)
})
