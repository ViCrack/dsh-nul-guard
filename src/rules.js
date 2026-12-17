/**
 * Pure interception rules for shell-like tool calls.
 * Built-ins inspect static simple commands; custom regular expressions still
 * inspect the original text. Rule order determines the first reported hit.
 * @module dsh-nul-guard/rules
 */

/**
 * Compatibility classifier for a SINGLE directory-entry name, not a cleanup
 * policy. Do not trim leading whitespace or accept paths, streams, COM10, or
 * arbitrary digits. Output prevention below intentionally targets only NUL.
 * Windows ignores trailing ASCII spaces/dots and reserves extensions too.
 * https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file
 */
export const DEVICE_NAME = /^(?:nul|con|aux|prn|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]*|\.[^\\/:<>"|?*\x00-\x1f]*)(?![\s\S])/i

const SYSTEM_DIRS = new Set([
  '/', '/*', '~', '~/*', '$home', '/root',
  'usr', 'etc', 'bin', 'sbin', 'boot', 'lib', 'lib64', 'var', 'opt',
  'sys', 'proc', 'dev', 'home', 'root',
  'windows', 'users', 'system32', 'program files', 'program files (x86)', 'programdata'
])

function normaliseTarget(raw) {
  const trimmed = String(raw).trim().replace(/^["']|["']$/g, '').replace(/\\/g, '/').toLowerCase()
  if (trimmed === '') return ''
  return trimmed.replace(/\/+$/, '') || '/'
}

/** True when `target` names a filesystem root, a home, or a system directory. */
export function isSystemTarget(target) {
  const t = normaliseTarget(target)
  if (t === '') return false
  if (t === '/' || t === '~' || t === '$home' || t === '/*') return true
  if (/^[a-z]:$/.test(t) || /^[a-z]:\/\*?$/.test(t)) return true
  if (/^\/[a-z](?:\/\*?)?$/.test(t)) return true
  return SYSTEM_DIRS.has(t.replace(/^\//, ''))
}

function shellKind(toolName = '') {
  const name = String(toolName).replace(/\.exe$/i, '').split(/[.:/\\]/).pop().toLowerCase()
  if (/(?:^|[_-])(?:pwsh|powershell)$/.test(name)) return 'pwsh'
  if (/(?:^|[_-])bash$/.test(name)) return 'bash'
  if (/(?:^|[_-])cmd$/.test(name)) return 'cmd'
  return 'unknown'
}

/**
 * Small lexer, NOT a shell interpreter: quotes, escapes, comments, redirects,
 * newlines and ; & && | || separate static simple commands. Parenthesised/
 * braced expressions and substitutions stay opaque. A here-document/string
 * stops inspection of the remaining script, so its body is never executed by
 * this detector. No variable expansion, aliases, functions, eval, -c scripts,
 * encoded commands, external script/config files, or control-flow analysis.
 */
function splitCommands(source, shell) {
  const statements = []
  let tokens = []
  let value = ''
  let started = false
  let literal = true
  let leadingQuoted = false
  let quote = ''
  let invoked = false
  const pushWord = () => {
    if (started) tokens.push({ value, literal, leadingQuoted, kind: 'word' })
    value = ''; started = false; literal = true; leadingQuoted = false
  }
  const finish = () => {
    pushWord()
    if (tokens.length) statements.push({ tokens, invoked })
    tokens = []; invoked = false
  }
  const opaqueEnd = (start, open, close) => {
    let depth = 1
    let quoted = ''
    for (let j = start + 1; j < source.length; j += 1) {
      const c = source[j]
      if ((c === '\\' && shell !== 'pwsh') || (c === '`' && shell === 'pwsh')) { j += 1; continue }
      if (quoted) { if (c === quoted) quoted = ''; continue }
      if (c === '"' || c === "'") { quoted = c; continue }
      if (c === open) depth += 1
      if (c === close) { depth -= 1; if (depth === 0) return j }
    }
    return source.length - 1
  }
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i]
    const next = source[i + 1]
    if (quote) {
      if (quote === '"' && c === '$' && next === '(') {
        const end = opaqueEnd(i + 1, '(', ')')
        value += source.slice(i, end + 1); literal = false; i = end; continue
      }
      if (c === quote) {
        if (shell === 'pwsh' && next === quote) { value += c; i += 1; continue }
        quote = ''; continue
      }
      const escape = quote === '"' && ((c === '\\' && shell === 'bash' && /["\\$`\r\n]/.test(next ?? ''))
        || (c === '`' && shell === 'pwsh'))
      if (escape && next !== undefined) {
        if (next !== '\n' && next !== '\r') value += next
        else if (next === '\r' && source[i + 2] === '\n') i += 1
        i += 1; continue
      }
      if (quote === '"' && ((c === '$' && /[\w{(?]/.test(next ?? '')) || (c === '`' && shell !== 'pwsh'))) literal = false
      value += c; continue
    }
    if ((c === '\\' && shell === 'bash') || (c === '`' && shell === 'pwsh') || (c === '^' && shell === 'cmd')) {
      if (next !== undefined) {
        if (next === '\n' || next === '\r') { if (next === '\r' && source[i + 2] === '\n') i += 1 }
        else { value += next; started = true }
        i += 1; continue
      }
    }
    if ((c === '<' && next === '<') || (shell === 'pwsh' && c === '@' && (next === '"' || next === "'"))) {
      finish()
      return statements
    }
    if (shell === 'pwsh' && c === '<' && next === '#') {
      const end = source.indexOf('#>', i + 2)
      if (end === -1) return statements
      pushWord(); i = end + 1; continue
    }
    if (c === '#' && !started && shell !== 'cmd') {
      while (i < source.length && source[i] !== '\n') i += 1
      finish(); continue
    }
    if (c === '"' || (c === "'" && shell !== 'cmd')) {
      if (!started) leadingQuoted = true
      started = true; quote = c; continue
    }
    if (c === '(' || c === '{') {
      const end = opaqueEnd(i, c, c === '(' ? ')' : '}')
      value += source.slice(i, end + 1); literal = false; started = true; i = end; continue
    }
    if (c === '`' && shell !== 'pwsh') {
      const end = source.indexOf('`', i + 1)
      if (end === -1) return statements
      value += source.slice(i, end + 1); literal = false; started = true; i = end; continue
    }
    if ((c === '$' && /[\w{(?]/.test(next ?? '')) || (shell === 'cmd' && (c === '%' || c === '!'))) literal = false
    if (c === '>' || c === '<' || (c === '&' && next === '>')) {
      if (/^(?:\d+|\*)$/.test(value)) { value = ''; started = false }
      pushWord()
      let op = c
      if (c === '&') { op += next; i += 1 }
      if (source[i + 1] === '>' || source[i + 1] === '<') op += source[++i]
      if (source[i + 1] === '&' || source[i + 1] === '|') op += source[++i]
      tokens.push({ kind: 'redirect', value: op }); continue
    }
    if (/[;&|\r\n]/.test(c) && !(shell === 'cmd' && c === ';')) {
      if (c === '&' && !started && tokens.length === 0 && shell === 'pwsh') { invoked = true; continue }
      finish()
      if ((c === '&' || c === '|') && next === c) i += 1
      continue
    }
    if (/\s/.test(c)) { pushWord(); continue }
    value += c; started = true
  }
  if (!quote) finish()
  return statements
}

function commandsOf(source, shell) {
  return splitCommands(source, shell).map(({ tokens, invoked }) => {
    const words = []
    const redirects = []
    for (let i = 0; i < tokens.length; i += 1) {
      if (tokens[i].kind === 'redirect') {
        if (tokens[i + 1]?.kind === 'word') redirects.push({ op: tokens[i].value, target: tokens[++i] })
      } else words.push(tokens[i])
    }
    let index = 0
    const assignments = () => { while (/^[a-z_]\w*=/i.test(words[index]?.value ?? '')) index += 1 }
    if (shell !== 'pwsh') assignments()
    let name = ''
    while (words[index]?.literal) {
      if (shell === 'pwsh' && words[index].leadingQuoted && !invoked) break
      name = words[index].value.split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase()
      index += 1
      if (shell === 'pwsh' || !['sudo', 'env', 'command'].includes(name)) break
      if (name === 'sudo') {
        while (words[index]?.value.startsWith('-')) {
          const flag = words[index++].value
          if (['-u', '-g', '--user', '--group'].includes(flag)) index += 1
          else if (!['--', '-n', '-E', '-H', '-S'].includes(flag) && !/^--(?:user|group)=/.test(flag)) return { name: '', args: [], redirects }
        }
      } else if (name === 'command') {
        if (['--', '-p'].includes(words[index]?.value)) index += 1
      } else {
        if (['--', '-i', '--ignore-environment'].includes(words[index]?.value)) index += 1
        assignments()
      }
      name = ''
    }
    return { name, args: words.slice(index), redirects }
  })
}

function hasNulPath(word) {
  if (!word?.literal) return false
  const path = word.value.replace(/^[a-z]:/i, '')
  return path.split(/[\\/]/).some((part) => /^nul(?:[ .]|$)/i.test(part) && DEVICE_NAME.test(part))
}

function unsafeOutput(word) {
  return hasNulPath(word) || (word?.literal && /^\/dev\/nul(?:l)?\/?$/i.test(word.value))
}

function unsafeWriteOut(word, shell) {
  if (!word) return false
  for (const match of word.value.matchAll(/%%|%output\{([^}]*)\}/g)) {
    if (match[0] === '%%') continue
    const destination = match[1].replace(/^>>/, '')
    // Braces make a shell token non-literal in the lexer; still inspect a
    // static destination, but do not guess through shell-specific expansion.
    const dynamic = shell === 'cmd' ? /[%!]/.test(destination)
      : shell === 'bash' || shell === 'pwsh' ? /[$`]/.test(destination)
        : /[$`!%]/.test(destination)
    if (!word.literal && dynamic) continue
    if (unsafeOutput({ ...word, value: destination, literal: true })) return true
  }
  return false
}

const CURL_VALUES = new Set('output url header proxy-header data data-ascii data-binary data-raw data-urlencode form form-string request user user-agent referer proxy proxy-user cookie cookie-jar config connect-timeout max-time retry retry-delay retry-max-time retry-max-timeout resolve connect-to cert key cacert capath ciphers tls13-ciphers limit-rate range dump-header trace trace-ascii stderr libcurl write-out output-dir upload-file request-target'.split(' '))
const CURL_FLAGS = new Set('silent show-error location location-trusted insecure fail fail-with-body fail-early head include verbose globoff compressed append list-only netrc proxytunnel remote-time parallel remote-name remote-header-name remote-name-all create-dirs no-progress-meter progress-bar http1.0 http1.1 http2 http3 tlsv1.0 tlsv1.1 tlsv1.2 ipv4 ipv6 next version help'.split(' '))
const CURL_SHORT_FLAGS = 'sSILivfkqgN#OJj046VBGanpRZl123'
const CURL_WRITE_OUT_SHORT = new RegExp(`^-[${CURL_SHORT_FLAGS}]*w`)
const WGET_VALUES = new Set('output-document output-file append-output input-file header user-agent referer post-data post-file body-data body-file method user password http-user http-password proxy-user proxy-password timeout connect-timeout read-timeout dns-timeout tries wait directory-prefix cut-dirs accept reject domains exclude-domains limit-rate execute load-cookies save-cookies'.split(' '))
const WGET_FLAGS = new Set('quiet verbose no-verbose debug recursive continue timestamping mirror page-requisites no-parent spider server-response save-headers content-disposition trust-server-names no-check-certificate no-clobber no-host-directories no-directories force-directories version help'.split(' '))

/** Known option arities prevent a header/body value from becoming an option. */
function downloaderOutput({ name, args }, shell = 'unknown') {
  if (name !== 'curl' && name !== 'wget') return false
  const curl = name === 'curl'
  const wget = !curl
  const values = curl ? CURL_VALUES : WGET_VALUES
  const flags = curl ? CURL_FLAGS : WGET_FLAGS
  const shortValues = curl ? 'oHduUAebcKmxXDFTzrtYyCwEPQ' : 'OoailDtTwUPeIAXQn'
  const shortFlags = curl ? CURL_SHORT_FLAGS : 'qvdrcNmpkKHSbVh'
  const outputs = curl
    ? new Set(['output', 'dump-header', 'cookie-jar', 'trace', 'trace-ascii', 'stderr', 'libcurl', 'o', 'D', 'c'])
    : new Set(['output-document', 'output-file', 'append-output', 'save-cookies', 'O', 'o', 'a'])
  let curlOutputDirs = []
  let curlFileOutput = false
  const wgetDirectoryPrefixes = []
  let wgetSpider = false
  let wgetStdout = false
  const curlDirectoryIsUnsafe = () => curlFileOutput && curlOutputDirs.some(unsafeOutput)
  const resetCurlTransfer = () => { curlOutputDirs = []; curlFileOutput = false }

  for (let i = 0; i < args.length; i += 1) {
    const word = args[i]
    if (curl && (word.value === '--next' || word.value === '-:')) {
      if (curlDirectoryIsUnsafe()) return true
      resetCurlTransfer()
      continue
    }
    const writeOutLong = curl && word.value.startsWith('--write-out=')
    const writeOutShort = curl && CURL_WRITE_OUT_SHORT.test(word.value)
    if ((!word.literal && !writeOutLong && !writeOutShort) || !word.value.startsWith('-')) continue
    if (curl && word.value === '--write-out') {
      const format = args[++i]
      if (unsafeWriteOut(format, shell)) return true
      continue
    }
    if (curl && word.value.startsWith('--write-out=')) {
      if (unsafeWriteOut({ ...word, value: word.value.slice('--write-out='.length) }, shell)) return true
      continue
    }
    if (word.value === '--') break
    if (word.value.startsWith('--')) {
      const equal = word.value.indexOf('=')
      const option = word.value.slice(2, equal === -1 ? undefined : equal)
      if (equal !== -1) {
        const target = { ...word, value: word.value.slice(equal + 1) }
        if (curl && option === 'output-dir') curlOutputDirs.push(target)
        else if (wget && option === 'directory-prefix') wgetDirectoryPrefixes.push(target)
        else if (outputs.has(option) && unsafeOutput(target)) return true
        if (curl && option === 'output') curlFileOutput = true
        if (wget && option === 'output-document' && target.value === '-') wgetStdout = true
      } else if (values.has(option)) {
        const target = args[++i]
        if (curl && option === 'output-dir') curlOutputDirs.push(target)
        else if (wget && option === 'directory-prefix') wgetDirectoryPrefixes.push(target)
        else if (outputs.has(option) && unsafeOutput(target)) return true
        if (curl && option === 'output') curlFileOutput = true
        if (wget && option === 'output-document' && target?.value === '-') wgetStdout = true
      } else if (!flags.has(option)) break // Unknown option arity: stop guessing.
      if (curl && (option === 'remote-name' || option === 'remote-name-all')) curlFileOutput = true
      if (wget && option === 'spider') wgetSpider = true
      continue
    }
    for (let j = 1; j < word.value.length; j += 1) {
      const flag = word.value[j]
      if (shortValues.includes(flag)) {
        const target = j + 1 < word.value.length ? { ...word, value: word.value.slice(j + 1) } : args[++i]
        if (curl && flag === 'w' && unsafeWriteOut(target, shell)) return true
        if (curl && flag === 'o') curlFileOutput = true
        if (wget && flag === 'P') wgetDirectoryPrefixes.push(target)
        else if (outputs.has(flag) && unsafeOutput(target)) return true
        if (wget && flag === 'O' && target?.value === '-') wgetStdout = true
        break
      }
      if (curl && flag === 'O') curlFileOutput = true
      if (!shortFlags.includes(flag)) return false
    }
  }
  if (curl && curlDirectoryIsUnsafe()) return true
  if (wget && !wgetSpider && !wgetStdout && wgetDirectoryPrefixes.some(unsafeOutput)) return true
  return false
}

function powershellOutput({ name, args }) {
  const outputParams = {
    'invoke-webrequest': ['outfile'], 'invoke-restmethod': ['outfile'],
    'out-file': ['filepath', 'literalpath', 'path'],
    'set-content': ['path', 'literalpath'], 'add-content': ['path', 'literalpath']
  }[name]
  if (!outputParams) return false
  const switches = new Set(['append', 'force', 'noclobber', 'nonewline', 'passthru', 'whatif', 'confirm', 'verbose', 'debug', 'usebasicparsing', 'disablekeepalive', 'skipcertificatecheck', 'skiphttperrorcheck', 'resume'])
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i]
    if (!word.literal || word.leadingQuoted) continue
    const match = /^-([a-z]+)(?::(.*))?$/i.exec(word.value)
    if (!match) continue
    const name = match[1].toLowerCase()
    const target = match[2] !== undefined ? { ...word, value: match[2] } : switches.has(name) ? undefined : args[++i]
    if (outputParams.includes(name) && unsafeOutput(target)) return true
  }
  return false
}

function assignsReadOnlyHome({ name, args }) {
  if (name !== '' || args[0]?.leadingQuoted) return false
  const first = args[0]?.value ?? ''
  if (/^\$home\s*(?:[+\-*/%]?=)/i.test(first)) return true
  return /^\$home$/i.test(first) && /^(?:=|\+=|-=|\*=|\/=|%=)$/.test(args[1]?.value ?? '')
}

function recursiveRm({ name, args }) {
  if (name !== 'rm') return false
  let recursive = false
  let options = true
  const targets = []
  for (const word of args) {
    if (options && word.value === '--') { options = false; continue }
    if (options && word.value.startsWith('-')) {
      if (word.value === '--recursive' || /^-[^-]*[rR]/.test(word.value)) recursive = true
    } else targets.push(word)
  }
  return recursive && targets.some((word) => (word.literal || /^\$home$/i.test(word.value)) && isSystemTarget(word.value))
}

function deletesDriveRoot({ name, args }) {
  return /^(?:del|erase|rd|rmdir)$/.test(name)
    && args.some((word) => /^\/(?:[sqf]|fs)(?::|$)/i.test(word.value))
    && args.some((word) => word.literal && /^[a-z]:[\\/]?\*?$/i.test(word.value))
}

function rawDevice(path) {
  return /^\/dev\/(?:[shv]d[a-z]+\d*|xvd[a-z]+\d*|nvme\d+n\d+(?:p\d+)?|mmcblk\d+(?:p\d+)?|r?disk\d+(?:s\d+)*|(?:md|loop)\d+|dm-\d+|(?:mapper|zvol|disk\/by-[^/]+)\/.+)$/i.test(path)
}

function commandContext(command, context) {
  return context ?? { shell: 'unknown', commands: commandsOf(command, 'unknown') }
}

/**
 * @typedef {object} Rule
 * @property {string} id
 * @property {string} title
 * @property {string} reason
 * @property {string} fix
 * @property {RegExp} [pattern] raw text, especially for custom rules
 * @property {(command: string, context?: object) => boolean} [when]
 * @property {boolean} [windowsOnly]
 * @property {boolean} [custom]
 */

/** @type {readonly Rule[]} */
export const PREDEFINED_RULES = Object.freeze([
  {
    id: 'nul-output',
    title: '输出目标使用 Windows NUL 设备名',
    windowsOnly: true,
    when: (text, context) => {
      const { commands, shell } = commandContext(text, context)
      return commands.some((command) => downloaderOutput(command, shell) || powershellOutput(command)
        || ((shell === 'bash' || shell === 'pwsh') && command.redirects.some(({ op, target }) => op.includes('>') && hasNulPath(target))))
    },
    reason: 'NUL（含扩展）不是普通文件名。下载器文件参数、PowerShell 文件输出与不同 Windows '
      + 'shell/工具版本的处理可能不同，可能失败或遗留难以处理的 nul 文件；/dev/null 也不能当作通用 Windows 文件参数。',
    fix: '写入正常文件名；丢弃输出时 bash 用 `curl -s URL > /dev/null`，PowerShell 用 `> $null` 或 `| Out-Null`。wget 的 -O 是正文文件，-o 是日志文件。'
  },
  {
    id: 'rm-recursive-root', title: '递归删除系统根目录',
    when: (text, context) => commandContext(text, context).commands.some(recursiveRm),
    reason: '`rm -rf` 指向根目录、家目录或系统目录，会不可逆地清空整盘或整机配置。',
    fix: '把目标收窄到具体项目子目录，例如 `rm -rf ./dist`；确需清理时先 `ls` 确认路径。'
  },
  {
    id: 'win-delete-drive-root', title: '删除盘符根目录', windowsOnly: true,
    when: (text, context) => commandContext(text, context).commands.some(deletesDriveRoot),
    reason: '`del /s /q C:\\` 或 `rd /s /q D:\\` 会连同子目录一起清空整个盘。',
    fix: '指定具体目录，例如 `rd /s /q .\\build`。'
  },
  {
    id: 'format-volume', title: '格式化卷',
    when: (text, context) => commandContext(text, context).commands.some(({ name, args }) => name === 'format'
      && /^(?:[a-z]:|\/(?:q|fs|p|v)(?::|$))/i.test(args[0]?.value ?? '')),
    reason: '`format` 会写空整个卷，数据无法恢复。',
    fix: '确实要格式化时请在 Windows 磁盘管理里手动操作，不要经由 agent 执行。'
  },
  {
    id: 'disk-layout-tool', title: '直接改写磁盘分区表',
    when: (text, context) => commandContext(text, context).commands.some(({ name }) => /^(?:diskpart|mkfs(?:\.[a-z0-9]+)?|wipefs|mke2fs|fdisk|sgdisk|parted)$/.test(name)),
    reason: '这些工具会重建分区表或文件系统，一次误操作即报废整块磁盘。',
    fix: '分区操作请人工执行；agent 只在已挂载的普通文件上工作。'
  },
  {
    id: 'dd-raw-device', title: '向块设备直接写数据',
    when: (text, context) => commandContext(text, context).commands.some(({ name, args }) => name === 'dd'
      && args.some((word) => word.literal && word.value.startsWith('of=') && rawDevice(word.value.slice(3)))),
    reason: '`dd of=/dev/sdX` 等写入已知块设备路径，绕过文件系统直接覆盖磁盘。',
    fix: '写到普通文件里再校验，例如 `dd of=./image.bin`。'
  },
  {
    id: 'raw-device-overwrite', title: '重定向覆盖块设备',
    when: (text, context) => commandContext(text, context).commands.some(({ name, args, redirects }) =>
      redirects.some(({ op, target }) => op.includes('>') && target.literal && rawDevice(target.value))
      || (name === 'tee' && args.some((word) => word.literal && rawDevice(word.value)))),
    reason: '把数据重定向进 /dev/sdX 这类节点等于直接破坏磁盘内容。',
    fix: '写到普通文件：`> ./out.bin`。'
  },
  {
    id: 'powershell-disk-write', title: 'PowerShell 磁盘/卷破坏性命令',
    when: (text, context) => commandContext(text, context).commands.some(({ name }) => /^(?:format-volume|clear-disk|initialize-disk|remove-partition)$/.test(name)),
    reason: '这些 cmdlet 会清空磁盘、分区表或卷数据。',
    fix: '需要重建磁盘时请人工在磁盘管理中操作。'
  },
  {
    id: 'powershell-readonly-home-assignment', title: '给 PowerShell 只读 $HOME 赋值', windowsOnly: true,
    when: (text, context) => context?.shell === 'pwsh' && commandContext(text, context).commands.some(assignsReadOnlyHome),
    reason: 'PowerShell 变量名不区分大小写，$home 与内置只读 $HOME 是同一个变量；赋值失败后，后续语句仍可能继续使用原有用户主目录。',
    fix: '将临时目录变量改名为 $testHome 等普通变量后重试。'
  },
  {
    id: 'powershell-root-delete', title: 'PowerShell 递归强删根目录',
    when: (text, context) => commandContext(text, context).commands.some(({ name, args }) => name === 'remove-item'
      && args.some((word) => /^-(?:recurse|r)$/i.test(word.value))
      && args.some((word) => (word.literal && !word.value.startsWith('$') && isSystemTarget(word.value))
        || (!word.literal && (/^\$home$/i.test(word.value)
          || /^\$env:(?:systemdrive|systemroot|windir)(?:[\\/]|$)/i.test(word.value))))),
    reason: '`Remove-Item -Recurse -Force C:\\` 会清空整卷，且不经过回收站。',
    fix: '把路径限死到项目子目录，例如 `Remove-Item -Recurse .\\tmp`。'
  }
])

/** Rule ids, for config validation and documentation. */
export const PREDEFINED_RULE_IDS = Object.freeze(PREDEFINED_RULES.map((rule) => rule.id))

/**
 * Compile a user-supplied rule from JSON/YAML config.
 * @param {{ id?: string, pattern: string, flags?: string, title?: string, reason?: string, fix?: string, windowsOnly?: boolean }} spec
 * @returns {Rule}
 */
export function compileCustomRule(spec) {
  if (spec === null || typeof spec !== 'object') throw new TypeError('custom rule must be an object')
  if (typeof spec.pattern !== 'string' || spec.pattern === '') throw new TypeError('custom rule needs a non-empty "pattern" string')
  const id = typeof spec.id === 'string' && spec.id !== '' ? spec.id : `custom:${spec.pattern}`
  const flags = typeof spec.flags === 'string' ? spec.flags.replace(/[gy]/g, '') : 'i'
  return {
    id,
    title: typeof spec.title === 'string' ? spec.title : '自定义规则命中',
    reason: typeof spec.reason === 'string' ? spec.reason : '命令命中用户自定义的拦截规则。',
    fix: typeof spec.fix === 'string' ? spec.fix : '换个写法，或在配置里停用该规则。',
    pattern: new RegExp(spec.pattern, flags), windowsOnly: spec.windowsOnly === true, custom: true
  }
}

/**
 * Evaluate one command on Windows. Other platforms return null before any
 * built-in/custom rule or lexer runs. All inspection is static/pure.
 * @param {string} command raw command text
 * @param {object} [options]
 * @param {NodeJS.Platform|string} [options.platform] defaults to `process.platform`
 * @param {string} [options.toolName] bash/ops_bash/pwsh/powershell/cmd, optionally namespaced;
 * omitted/unknown retains legacy matching without shell-specific device redirection checks
 * @param {readonly Rule[]} [options.rules] defaults to {@link PREDEFINED_RULES}
 * @param {readonly string[]} [options.disabled] rule ids to skip
 * @returns {Rule | null} the first matching rule
 */
export function evaluateCommand(command, options = {}) {
  const { platform = process.platform, toolName, rules = PREDEFINED_RULES, disabled = [] } = options
  if (platform !== 'win32' || typeof command !== 'string' || command.trim() === '') return null
  const off = new Set(disabled)
  const shell = shellKind(toolName)
  const context = { toolName, shell, commands: commandsOf(command, shell) }
  for (const rule of rules) {
    if (off.has(rule.id)) continue
    if (rule.pattern !== undefined && !rule.pattern.test(command)) continue
    if (rule.when !== undefined && !rule.when(command, context)) continue
    return rule
  }
  return null
}

/** Render the message the model sees as the tool error. */
export function describeHit(rule, command, limit = 300) {
  const shown = command.length > limit ? `${command.slice(0, limit)}…` : command
  return [
    `[dsh-nul-guard] 已拦截：${rule.title}`, `规则：${rule.id}`,
    `原因：${rule.reason}`, `建议：${rule.fix}`, `命令：${shown}`
  ].join('\n')
}
