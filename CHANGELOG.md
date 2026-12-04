# Changelog

## 0.4.0

- 新增默认关闭的 `nativeCurl.enabled`，通过 DSH 进程的 `BASH_ENV` 让后续非交互 Bash 中的 `curl` / `curl.exe` 使用 Windows System32 版本，避免命中 Cygwin 或旧包装器。
- 保留已有初始化脚本、参数、输出和退出码；支持重复加载与卸载恢复，不改 PATH、注册表或 dsh-ops 缓存，NUL 防护保持原有行为。
- 增加环境生命周期、失败恢复及真实 Bash 的命令/脚本入口测试，说明作用范围与显式绕过函数的限制。

### English

- Add opt-in `nativeCurl.enabled`: use process-local `BASH_ENV` so subsequent non-interactive Bash calls to `curl` / `curl.exe` use Windows System32 instead of Cygwin or stale wrappers.
- Chain an existing initializer, preserve arguments, streams and exit codes, and restore owned environment values on disposal. No PATH, registry or dsh-ops cache changes; existing NUL protection remains active.
- Cover environment ownership, failure recovery, and real Bash command/script entries with tests; document scope and calls that bypass shell functions.

## 0.3.4

- 补齐中英文首页的命令示例、平台与工具范围、工作目录选择、清理时机和常用配置，让用户和 AI 只读 README 也能正确使用。
- 修正 Git 提交身份，统一关联仓库维护者；保留原有代码、提交说明和提交时间。插件运行行为不变。

### English

- Make both READMEs self-contained for users and AI agents, with command examples, platform and tool coverage, directory selection, cleanup timing and common settings.
- Correct Git authorship and committer identity to the repository maintainer, preserving existing code, commit messages and dates. Plugin runtime behavior is unchanged.

## 0.3.3

- 精简中英文首页，集中说明 Windows `nul` 难删除的问题、错误命令拦截、空闲清理和安装方式。
- 将配置、运行机制和开发说明移至独立中英文文档，并随 npm 包提供。插件行为不变。

### English

- Shorten both READMEs to focus on stubborn Windows `nul` files, command checks, idle cleanup and installation.
- Move configuration, runtime details and development notes into separate bilingual guides, included in the npm package. Plugin behavior is unchanged.

## 0.3.2

- 准备首个 npm 公开发行包：补齐匿名贡献者、官方 registry 和公开发布设置，保留准确的仓库、Issues、许可证与检索关键词。
- 中英文安装说明增加 npm 包名、明确的 Desktop / Web profile 命令、宿主启用或重启提示；源码 `link:` 安装保留给本地开发。
- 增加市场 PNG 图标、脱敏实机截图与 `screenshots.json`，并按 Awesome 的字段要求准备收录 YAML。
- 记录常见市场的公开要求、同步关系及仓库满一天条件；不把 npm 发布等同于市场已收录。
- 无清理或拦截行为变更，保持 Windows-only、单路径查询、空闲延迟和既有安全边界。

### English

- Prepare the first public npm package with anonymous contributor attribution, explicit public access and the official registry, retaining accurate repository, issues, license and search metadata.
- Add npm installation instructions for the correct Desktop / Web profile in both READMEs, including host enable/restart guidance; retain source links for local development.
- Include a PNG icon, a cropped real capture and `screenshots.json`, plus an Awesome-compatible YAML entry.
- Document public directory requirements, catalog sharing and repository-age eligibility without claiming a completed listing.
- No cleanup or prevention behavior changes: retain Windows-only operation, one-path lookup, idle delay and existing safety boundaries.

## 0.3.1

- 延迟清理同时复核捕获时和当前会话目录的授权范围，切换目录后不沿用旧权限边界；复核只读内存。
- 同目录按会话保留有限请求，取消或关闭一个会话不再覆盖其他有效来源；使用实际授权来源的路径，单个来源被中止后可保留其他请求。
- 只有成功入队才记录首次目录检查；队列满后允许下一步骤重试。未开始文件检查的请求不再消耗节流间隔。
- 区分“普通前台非零退出”和“执行状态未知”，修复一次普通命令失败后该工作区永久暂停清理的问题。后台未知状态仍保留暂停。
- 保持单路径查询、30 秒空闲延迟、60 秒检查间隔和有界内存队列；不增加目录枚举、活动期间磁盘查询或周期轮询。

### English

- Recheck both captured and current workspace boundaries before delayed cleanup, using memory only, so directory changes cannot retain stale scope.
- Keep bounded requests per session for shared directories. Cancelling or closing one session no longer overwrites another valid request; use the selected owner's authorized path and preserve surviving requests after cancellation.
- Mark an initial directory check only after queue admission, allowing a later step to retry when the queue was full. Requests that never start a filesystem check no longer consume the cooldown.
- Distinguish an ordinary foreground nonzero exit from an unknown execution outcome, fixing a permanent workspace hold after a normal command failure. Unknown background outcomes still retain their holds.
- Keep one-path lookup, the 30-second idle delay, 60-second check interval and bounded memory queues, without directory enumeration, activity-time disk queries or periodic polling.

## 0.3.0

- AI 忙时暂停相关工作区清理，空闲后再检查。跟踪 agent 的 `running` / `idle`，覆盖模型思考、工具执行、目录切换和同一插件 scope 内的跨会话活动；加载或热重载时已有 agent 在运行，则暂停全部清理，等它们空闲后再延迟检查，以覆盖先前显式执行目录未知的情况；正常运行中不重叠的工作区各自协调。
- 原始项目目录、当前会话目录和显式执行目录共同参与忙闲协调；已跟踪命令同时持有工作区和实际执行目录。原始项目目录不扩大删除授权，后台任务仍仅在 `completed` / `killed` 后释放，`failed` 或未知状态继续等待。
- 活动期间从宿主 `workingDirectory.get(session)` 同步读取内存 cwd，不调用 `ensure` 或为读取目录做磁盘 `stat`。
- 每轮只探测 `<工作目录>/nul` 一次，不枚举、不递归；不存在时只需一次 `lstat`。Windows 默认大小写不敏感时可找到 `NUL` / `NuL`；大小写敏感目录可能留下其他拼写，不额外探测。发现候选后保留身份、链接、权限和删除前复核。
- 默认等待最后一次请求或相关活动结束后 30 秒（`delayMs: 30000`，可设为 1000–600000 ms），同目录检查完成后至少间隔 60 秒（`throttleMs: 60000`）。重复请求重新计时；没有待处理目录就不启动计时器，不周期扫描、不轮询任务。
- 保持 Windows-only、原有安全检查及 250 ms 预算、32 个待处理目录和默认 128 项跟踪上限；运行 agent 和目录同样受限。文档说明 maintenance 公开状态仍为 `idle`、外部进程、另一个 DSH 进程及加载前 cwd 不明后台任务的协调边界，不承诺系统全局空闲。

### English

- Hold related workspace cleanup while the AI is busy, then check after it becomes idle. Track agent `running` / `idle` through model thinking, tool execution, directory changes and sessions in the same plugin scope; if agents are already running at load or reload, pause all cleanup until they become idle, then apply the delay because their earlier explicit execution directories may be unknown. Non-overlapping workspaces coordinate independently during normal operation.
- Coordinate activity across original project, current session and explicit execution directories. Tracked commands hold both their workspace and actual execution directory. The original project directory never widens deletion permissions; background holds still release only for `completed` / `killed`, while `failed` and unknown outcomes keep them in place.
- Read cwd synchronously through the host's in-memory `workingDirectory.get(session)` during activity, without `ensure` or disk `stat` for directory lookup.
- Probe only `<working-directory>/nul` once per check, without enumeration or recursion; an absent file costs one `lstat`. Default Windows case-insensitive lookup can find `NUL` / `NuL`; other spellings may remain in case-sensitive directories, with no additional probes. Candidates retain identity, link, permission and pre-deletion checks.
- Wait 30 seconds after the last request or related activity by default (`delayMs: 30000`, configurable from 1000–600000 ms), with at least 60 seconds after a completed check before checking that directory again (`throttleMs: 60000`). Repeat requests restart the delay. No pending directories means no timer; there is no periodic scanning or job polling.
- Retain Windows-only behavior, existing safety checks, the 250 ms budget, 32 pending directories and the default tracking limit of 128, also applied to running agents and directories. Document the limits for maintenance that still reports `idle`, external processes, another DSH process and pre-existing background jobs with unknown cwd; do not claim OS-wide idleness.

## 0.2.0

- 仅在 Windows 启用插件；Linux/macOS 不挂钩、不拦截、不清理。扩展常见 curl/wget、写文件及重定向 NUL 错误形式。
- 按命令显式工作目录直接查询裸 `nul` 的大小写变体，不枚举、不递归，不清理其他设备名或 `nul.txt`。
- 异步延迟、同目录合并、全局串行、排队目录数/耗时有上限；旧深度/枚举上限配置不再使用。
- 运行中的命令暂停重叠目录扫描；后台任务仅凭宿主 completed/killed 解除暂停，failed 或不明状态继续等待，不轮询。
- 根据宿主当前权限决定清理范围，删除前复核权限、目录链和文件身份；跳过目录、链接、过新文件、无法确定安全的对象。
- 卸载取消后续清理，补齐工作目录、任务生命周期、并发/时限及删除安全回归测试。
- 文档说明永久删除、I/O 预算与非原子路径替换的限制；公开扫描/删除 API 改为异步。

### English

- Windows only: no hooks, command checks or cleanup on Linux/macOS.
- Direct lookup of bare `nul` case variants in the session directory and explicit `workdir` / `cwd`; no directory enumeration, recursion or deletion of other device names.
- Delayed asynchronous cleanup with bounded queues, coalescing, throttling and host job tracking; failed or unknown jobs keep cleanup on hold.
- Recheck host permissions, directory identity and file identity before deletion; preserve directories, links, recent files and ambiguous targets.
- Expanded NUL command checks, corrected the host step-admission hook, and added bilingual documentation and lifecycle/safety regressions.
- Cleanup APIs are asynchronous. Legacy depth and enumeration-limit settings are ignored.

## 0.1.0

首个可用版本（原仓库名 `dsh-command-guard`，发布前改名为 `dsh-nul-guard`，聚焦 Windows 非法设备名）。

- `tools/pre-execute` 拦截：`nul-output`（`-o /dev/null`、`-o nul`、`--output=...`、`-O nul` 等写法）、`rm-recursive-root`、`win-delete-drive-root`、`format-volume`、`disk-layout-tool`、`dd-raw-device`、`raw-device-overwrite`、`powershell-disk-write`、`powershell-root-delete`。
- Windows 工作目录非法设备名自动清理（`agent/pre-step` + `tools/post-execute`，按目录节流，`\\?\` 扩展路径 `unlink`）。
- 自定义规则与 `disabledRules` 配置。
- `src/sanitize.js`：注入式 `fs`，可用假文件系统测试。
- 44 个 `node --test` 用例，覆盖规则表、扫描/删除、以及 `apply` 的挂载行为。
