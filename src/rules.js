/**
 * Interception rules for shell-like tool calls.
 *
 * A rule is data, not code branching: `pattern` is the cheap first pass over
 * the raw command text, `when` is an optional second pass that inspects flags
 * and targets. `evaluateCommand` walks the table and returns the first hit, so
 * ordering encodes priority (the `nul` trap first: it is the one people trip on
 * by accident).
 *
 * Everything here is pure: no `fs`, no `process` beyond a default argument.
 *
 * @module dsh-nul-guard/rules
 */

/**
 * Windows reserved device names. Any extension form is just as illegal as the
 * bare name (`nul.txt` cannot be created by a Win32 program either), and a
 * non-Win32 program that ignores the rule leaves exactly such an entry behind.
 */
export const DEVICE_NAME = /^(?:nul|con|aux|prn|com[1-9]|lpt[1-9])(?:\..*)?$/i

/** Downloaders whose `-o` flag is the usual source of a stray `nul`. */
const DOWNLOADER = /(?:^|[^\w-])(?:curl|wget)\b/i

/** `-o /dev/null`, `--output=/dev/null`, `-o nul`, `-o NUL`. */
const NULL_SINK = /(?:^|[\s=])(?:-o|--output)[\s=]+["']?(?:\/dev\/null|\/dev\/nul|nul)["']?(?=\s|$|[;&|])/i

/** Compressed spellings: `-o/dev/null`, `-onul`. */
const NULL_SINK_COMPACT = /(?:^|\s)-o(?:\/dev\/null|\/dev\/nul|nul)(?=\s|$|[;&|])/i

/** Directories whose wholesale deletion is treated as a machine-level action. */
const SYSTEM_DIRS = new Set([
  '/', '/*', '~', '~/*', '$home', '/root',
  'usr', 'etc', 'bin', 'sbin', 'boot', 'lib', 'lib64', 'var', 'opt',
  'sys', 'proc', 'dev', 'home', 'root',
  'windows', 'users', 'system32', 'program files', 'program files (x86)', 'programdata'
])

/** Strip quoting and trailing separators, then normalise separators. */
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
  // C:, C:/, C:/* and the MSYS spellings /c, /c/, /c/*
  if (/^[a-z]:$/.test(t)) return true
  if (/^[a-z]:\/\*?$/.test(t)) return true
  if (/^\/[a-z]$/.test(t)) return true
  if (/^\/[a-z]\/\*?$/.test(t)) return true
  return SYSTEM_DIRS.has(t.replace(/^\//, ''))
}

/** Split `rm [flags] <targets>` into its target list. */
function rmTargets(command) {
  const match = /\brm\b(?<rest>[^\n]*)/i.exec(command)
  if (match === null) return []
  return match.groups.rest
    .split(/[;&|]/)[0]
    .split(/\s+/)
    .filter((token) => token !== '' && !token.startsWith('-'))
}

/** True when the command deletes a drive root through `del`/`rd`. */
function deletesDriveRoot(command) {
  if (!/\/(?:[sqf]|fs)\b/i.test(command)) return false
  return /(?:^|\s)["']?[a-z]:[\\/]?\*?["']?(?=\s|$)/i.test(command)
}

/**
 * @typedef {object} Rule
 * @property {string} id
 * @property {string} title
 * @property {string} reason
 * @property {string} fix
 * @property {RegExp} [pattern]  first pass over the raw command
 * @property {(command: string) => boolean} [when]  second pass, only after `pattern` hit
 * @property {boolean} [windowsOnly]
 * @property {boolean} [custom]
 */

/** @type {readonly Rule[]} */
export const PREDEFINED_RULES = Object.freeze([
  {
    id: 'nul-output',
    title: '把下载输出写进 Windows 空设备名',
    windowsOnly: true,
    when: (command) => DOWNLOADER.test(command)
      && (NULL_SINK.test(command) || NULL_SINK_COMPACT.test(command)),
    reason: 'Windows 上没有 /dev/null：MSYS 会把该参数转成字符串 nul 交给 curl.exe，'
      + '而 cygwin 版 curl 不认设备名，于是当前目录里会多出一个真实的 nul 文件（内容就是响应体）。',
    fix: '改用 shell 重定向：`curl -s URL > /dev/null`；需要正文时写 `-o page.html` 再读文件。'
  },
  {
    id: 'rm-recursive-root',
    title: '递归删除系统根目录',
    pattern: /\brm\s+-[^\s]*[rR]/,
    when: (command) => rmTargets(command).some(isSystemTarget),
    reason: '`rm -rf` 指向根目录、家目录或系统目录，会不可逆地清空整盘或整机配置。',
    fix: '把目标收窄到具体项目子目录，例如 `rm -rf ./dist`；确需清理时先 `ls` 确认路径。'
  },
  {
    id: 'win-delete-drive-root',
    title: '删除盘符根目录',
    windowsOnly: true,
    pattern: /\b(?:del|erase|rd|rmdir)\b/i,
    when: deletesDriveRoot,
    reason: '`del /s /q C:\` 或 `rd /s /q D:\` 会连同子目录一起清空整个盘。',
    fix: '指定具体目录，例如 `rd /s /q .\\build`。'
  },
  {
    id: 'format-volume',
    title: '格式化卷',
    pattern: /\bformat\s+(?:[a-z]:|\/(?:q|fs|p|v)\b)/i,
    reason: '`format` 会写空整个卷，数据无法恢复。',
    fix: '确实要格式化时请在 Windows 磁盘管理里手动操作，不要经由 agent 执行。'
  },
  {
    id: 'disk-layout-tool',
    title: '直接改写磁盘分区表',
    pattern: /\b(?:diskpart|mkfs(?:\.[a-z0-9]+)?|wipefs|mke2fs|fdisk|sgdisk|parted)\b/i,
    reason: '这些工具会重建分区表或文件系统，一次误操作即报废整块磁盘。',
    fix: '分区操作请人工执行；agent 只在已挂载的普通文件上工作。'
  },
  {
    id: 'dd-raw-device',
    title: '向块设备直接写数据',
    pattern: /\bdd\b[^\n]*\bof=\/dev\//i,
    reason: '`dd of=/dev/...` 绕过文件系统直接覆盖块设备。',
    fix: '写到普通文件里再校验，例如 `dd of=./image.bin`。'
  },
  {
    id: 'raw-device-overwrite',
    title: '重定向覆盖块设备',
    pattern: /(?:>|\btee\s+)\s*\/dev\/(?:sd|hd|vd|nvme|mmcblk|disk)/i,
    reason: '把数据重定向进 /dev/sdX 这类节点等于直接破坏磁盘内容。',
    fix: '写到普通文件：`> ./out.bin`。'
  },
  {
    id: 'powershell-disk-write',
    title: 'PowerShell 磁盘/卷破坏性命令',
    pattern: /\b(?:Format-Volume|Clear-Disk|Initialize-Disk|Remove-Partition)\b/i,
    reason: '这些 cmdlet 会清空磁盘、分区表或卷数据。',
    fix: '需要重建磁盘时请人工在磁盘管理中操作。'
  },
  {
    id: 'powershell-root-delete',
    title: 'PowerShell 递归强删根目录',
    pattern: /\bRemove-Item\b/i,
    when: (command) => /-(?:Recurse|R)\b/i.test(command)
      && /(?:[a-z]:[\\/]\*?(?=\s|$))|\$env:(?:SystemDrive|SystemRoot|windir)|\/(?:\s|$|\*)/i.test(command),
    reason: '`Remove-Item -Recurse -Force C:\` 会清空整卷，且不经过回收站。',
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
  if (typeof spec.pattern !== 'string' || spec.pattern === '') {
    throw new TypeError('custom rule needs a non-empty "pattern" string')
  }
  const id = typeof spec.id === 'string' && spec.id !== '' ? spec.id : `custom:${spec.pattern}`
  const flags = typeof spec.flags === 'string' ? spec.flags.replace(/[gy]/g, '') : 'i'
  return {
    id,
    title: typeof spec.title === 'string' ? spec.title : '自定义规则命中',
    reason: typeof spec.reason === 'string' ? spec.reason : '命令命中用户自定义的拦截规则。',
    fix: typeof spec.fix === 'string' ? spec.fix : '换个写法，或在配置里停用该规则。',
    pattern: new RegExp(spec.pattern, flags),
    windowsOnly: spec.windowsOnly === true,
    custom: true
  }
}

/**
 * Evaluate one command against a rule table.
 *
 * @param {string} command raw command text
 * @param {object} [options]
 * @param {NodeJS.Platform|string} [options.platform] defaults to `process.platform`
 * @param {readonly Rule[]} [options.rules] defaults to {@link PREDEFINED_RULES}
 * @param {readonly string[]} [options.disabled] rule ids to skip
 * @returns {Rule | null} the first matching rule
 */
export function evaluateCommand(command, options = {}) {
  const {
    platform = process.platform,
    rules = PREDEFINED_RULES,
    disabled = []
  } = options
  if (typeof command !== 'string' || command.trim() === '') return null

  const windows = platform === 'win32'
  const off = new Set(disabled)

  for (const rule of rules) {
    if (off.has(rule.id)) continue
    if (rule.windowsOnly === true && !windows) continue
    // A rule without `pattern` is decided by `when` alone.
    if (rule.pattern !== undefined && !rule.pattern.test(command)) continue
    if (rule.when !== undefined && !rule.when(command)) continue
    return rule
  }
  return null
}

/**
 * Render the message the model sees as the tool error.
 * @param {Rule} rule
 * @param {string} command
 * @param {number} [limit] characters of the command to echo back
 */
export function describeHit(rule, command, limit = 300) {
  const shown = command.length > limit ? `${command.slice(0, limit)}…` : command
  return [
    `[nul-guard] 已拦截：${rule.title}`,
    `规则：${rule.id}`,
    `原因：${rule.reason}`,
    `建议：${rule.fix}`,
    `命令：${shown}`
  ].join('\n')
}
