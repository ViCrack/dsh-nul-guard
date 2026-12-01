# DSH NUL Guard

<img src="https://github.com/ViCrack/dsh-nul-guard/raw/refs/heads/main/assets/icon-180.png" width="90" height="90" alt="DSH NUL Guard 图标">

[English](README.en.md) · 简体中文

[![npm](https://img.shields.io/npm/v/dsh-nul-guard)](https://www.npmjs.com/package/dsh-nul-guard) [![ci](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**AI 忙时不扫，空闲后单查一次 `nul`。**

DSH NUL Guard 是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 Windows 插件：拦截容易生成真实 NUL 文件的命令，等工作区内可跟踪的 AI 活动和命令结束后，再延迟清理遗留文件。每轮只探测执行目录下的 `nul` 这一个候选路径，不遍历项目文件。

*Wait while the AI is busy, then check one `nul` path after the workspace settles.*

- **执行前拦截，并给出改法。** 识别常见 curl/wget 输出参数、重定向和 PowerShell 写文件错误，返回原因与修正建议。
- **AI 忙时让路。** 模型思考、执行工具和已跟踪后台任务期间暂停相关工作区清理；同一插件范围内的多个会话共同协调。
- **只查一个路径。** 每轮只探测 `<工作目录>/nul`，没有文件就结束；发现候选后才做身份、链接和删除前权限复核。
- **跟着命令的目录走。** 既检查当前会话目录，也处理工具显式传入的 `workdir` / `cwd`。
- **仅 Windows 启用。** Linux、macOS 等平台不注册钩子、不拦截命令、不访问清理目录。

支持 `bash`、`ops_bash` / `ops-bash`、`pwsh`、`ops_pwsh` / `ops-pwsh` 等本机 shell 工具。所有内置规则、自定义规则和自动清理都只在 Windows 生效。零运行时依赖，需要 Node.js 22.19.0+、DSH 0.1.0-rc.5+。

![DSH 实机拦截 NUL 输出的提示](https://github.com/ViCrack/dsh-nul-guard/raw/refs/heads/main/assets/screenshot-interception.png)

*用户提供的实机截图节选，仅保留拦截结果和规则 ID；已裁去本机路径、请求 URL 及旧版原因说明。具体措辞随版本变化。*

## 为什么会有真实的 nul 文件

`NUL` 是 Win32 保留设备名，但跨运行时调用可能把它当作普通文件名。已在 **MSYS bash → Cygwin curl** 的组合中复现：MSYS 转换参数 `/dev/null`，Cygwin curl 收到 `nul` 后把响应正文写成工作目录里的真实文件。不同构建的 curl、MSYS 参数转换设置和 shell 会影响结果，不能把所有 Windows curl 视为相同。

```bash
# 容易出问题的跨运行时参数
curl -s -o /dev/null https://example.com

# Bash 由 shell 打开空设备，避免把该路径交给 curl 解析
curl -s https://example.com > /dev/null
```

PowerShell 可以使用 `curl.exe https://example.com | Out-Null`。如果需要 HTTP 状态码等 `--write-out` 输出，直接重定向 stdout 会连状态码一起丢弃；应把正文写入普通临时文件，或用能单独处理正文的 HTTP API。

`NUL` 是保留名，Windows 还把 `NUL.txt` 等带扩展名形式视为同一设备。普通文件操作可能被解析到设备，导致真实文件无法正常查看或删除（常见现象是资源管理器提示“无效的文件名”或“找不到该项目”）。清理器直接检查 `\\?\<工作目录>\nul` 这一个候选路径；不调用 `readdir` / `opendir`，不枚举其他条目。

**自动删除范围仅为裸文件名 `nul` 的大小写变体。** `nul.txt`、`con`、`aux`、`prn`、`com1` 等均不自动删除；命令输出预防仍拦截指向 NUL 的扩展形式。

## 执行前拦截

监听 `tools/pre-execute`，命中规则时返回 `deny`，说明原因与改法。不会修改已经记录的参数，也不会自动执行替代命令。

NUL 规则覆盖下载工具的输出参数、常见写文件命令和重定向中的字面量 NUL 路径；包含空格/引号、短选项紧凑形式、长选项 `=`、相对路径、大小写和扩展名。例子：

```bash
curl -o NUL URL
curl -o/dev/null URL
curl --output=./nul.txt URL
wget -O nul URL
wget --output-document=nul URL
```

Bash `> /dev/null`、PowerShell `> $null` / `Out-Null` 和普通文件输出会放行。`/dev/nul` 拼写错误会提示纠正。NUL 拦截采取保守策略：即使某个原生程序当前可以正确处理 `NUL`，也建议使用明确适合当前 shell 的方式。

另有破坏性命令规则：`rm-recursive-root`、`win-delete-drive-root`、`format-volume`、`disk-layout-tool`、`dd-raw-device`、`raw-device-overwrite`、`powershell-disk-write`、`powershell-root-delete`。它们用于提示常见错误，不是完整 shell 解释器或系统沙箱。可以按 id 停用，或追加自定义正则规则。

## 按执行目录延迟清理

直接定位 `<工作目录>/nul`，不枚举、不递归。会话目录为 `E:/repo` 时，默认检查 `E:/repo/nul`；命令传入 `workdir: sub` 时，单独检查 `E:/repo/sub/nul`。

- 首个获准执行的 agent 步骤、后续步骤观察到的目录变化，以及本机 shell 调用结束时会排队。仅打开文件夹而没有启动会话步骤，不会触发。
- `workdir` 优先，其次 `cwd`、`working_directory`、`workingDirectory`，相对路径基于捕获的会话目录；支持 Windows、MSYS `/e/project` 和 UNC 项目路径。不会退回到插件进程的 cwd。命令字符串内的 `cd` / `Set-Location` 不改变清理目标；请通过工具的 `workdir` / `cwd` 指定目标目录。
- agent 处于 `running` 时，原始项目目录、当前会话目录和显式执行目录都会暂停相关清理，直到 `idle`。同一插件 scope 内跨会话协调，同目录及上下级重叠目录都会等待。目录切换事件会立即暂停新目录的清理。
- 插件加载或热重载时，若已有 agent 正在运行，其先前的显式执行目录可能未知，因此先暂停全部清理，等这些 agent 都空闲后再等待默认 30 秒。正常运行中，不重叠的工作区按各自忙闲状态安排清理。
- 活动期间通过宿主 `workingDirectory.get(session)` 同步读取内存中的 cwd，不调用 `ensure`，不为取得目录而做磁盘 `stat`。
- 默认在最后一次请求或相关活动结束后等待 **30 秒**，期间有新请求就重新计时。同目录每轮检查完成后至少 **60 秒**才再次检查；同一插件实例串行执行。`delayMs` 可设为 **1000–600000 ms**。没有待处理目录就不启动计时器，不做周期扫描。
- 已跟踪命令同时暂停工作区和实际执行目录的清理。普通前台命令即使以非零退出码结束，只要宿主确认正常退出，就会解除暂停；“副作用未知”不等于进程仍在运行。收到后台 `jobId` 后，订阅宿主 `settled` 事件并核对 `jobs.get`；不轮询、不消费任务输出。后台任务仅在 `completed` / `killed` 时解除暂停；`failed` 或执行状态未知时继续等待。
- 同目录的不同会话各自保留待清理请求，一个会话取消或关闭不会丢掉其他有效请求。同一会话重复请求仍合并为一条。队列满时不会把首次检查误记为已排队，后续步骤可再次尝试；没有真正开始文件检查的请求不计入 60 秒间隔。
- 每轮只探测小写 `nul` 路径；不存在时只需一次 `lstat` 就结束。Windows 默认不区分大小写，因此同一次查询也能找到 `NUL` / `NuL`。开启大小写敏感的目录可能留下其他拼写，插件不会额外探测。发现候选后仍会核对父目录链、真实路径、链接和文件身份，并在删除前复核权限。
- 总耗时预算 **250 ms**，最多排队 **32 个目录**；历史记录、运行命令、运行 agent、目录跟踪和每目录的请求来源均受 `maxTracked` 限制，默认 **128 项**。待处理目录或请求来源满时拒绝新增请求；运行活动的安全跟踪超限会停用自动清理，需重载插件恢复。使用异步 `lstat` / `realpath` / `unlink`，计时器 `unref`。卸载插件会撤销计时器和订阅，并中止后续删除。250 ms 是 I/O 间协作检查的预算，不能强行打断一次已经提交的磁盘或网络 I/O。

这里的“空闲”以同一 DSH 进程、同一插件 scope 可观察到的 agent 状态和已跟踪任务为准，不保证操作系统全局空闲。宿主 maintenance 仍公开为 `idle` 时无法据此识别活动；另一 DSH 进程，以及插件加载前已存在且无法取得 cwd 的后台任务，也不在这一协调保证内。

## 删除安全边界

自动删除意味着永久移除目标 `nul` 文件，不进入回收站；需要保留 NUL 测试样本的项目，请设置 `sanitize.enabled: false`。

1. 只接受明确的会话/执行工作目录；拒绝盘符根、UNC 共享根、设备命名空间、模糊的盘符相对路径。未知或只读权限不清理；`workspace-write` 要求目标同时位于命令当时和清理执行时的会话工作区内；切换目录后不会沿用过期的范围。这个复核只读内存，外部目录需要宿主当前已授予 `danger-full-access`。工具参数里请求提升权限不算授权。原始项目目录仅参与忙闲协调，不扩大清理授权范围。
2. 命中后逐级核对父目录真实路径和身份，跳过符号链接、junction、可识别的 reparse point；不递归删除任何目录。
3. 只删除精确 NUL 名称的**普通文件**，跳过硬链接（`nlink != 1`）、新近/未来时间戳文件、尾部点或空格等模糊名称、无法确认身份的对象。默认要求文件至少 1 秒未修改。
4. 删除前重新核对父目录链和文件 `dev/ino/size/mtime/ctime`，再次检查授权和取消状态；改变、失踪或访问失败就跳过。扫描产生的删除凭据只在内存中单次有效，不接受外部构造的候选。

Node 标准 API 没有“核对 inode 并原子删除”的接口，也不能完整读取所有 Windows reparse tag。因此这些措施只能降低路径替换竞态风险，不能保证对抗并发恶意替换；不应在敌对进程持续改动的目录中启用自动删除。外部进程、命令内 `cd` / `Set-Location`、脚本自行启动的脱离宿主后台进程，也不在宿主任务跟踪范围内。

## 安装

npm 包名为 [`dsh-nul-guard`](https://www.npmjs.com/package/dsh-nul-guard)。Desktop 用户可在宿主的插件管理页添加该名称；命令行安装时，明确选择实际使用的 profile：

```bash
# Desktop；如果宿主管理该 profile，请使用宿主的插件安装入口
dsh plugin --profile desktop add dsh-nul-guard@latest --registry=https://registry.npmjs.org/

# 独立 dsh web 使用 web profile
dsh plugin --profile web add dsh-nul-guard@latest --registry=https://registry.npmjs.org/
```

只运行与你的宿主对应的一条。自定义 profile 替换 `desktop` / `web`；装进另一个 profile 不会让当前宿主加载它。包内已经包含可直接运行的 JavaScript，无需安装期构建、API Key 或额外服务。安装器登记依赖和 bundle；按宿主提示启用或重启 DSH，页面刷新不能保证已经加载的后端插件更新。

插件会检查命令参数，且默认允许在宿主已授权的范围内永久删除确认的裸 `nul` 文件；权限和跳过条件见[删除安全边界](#删除安全边界)。插件自身不发起网络请求，不上传命令或文件内容，也不启动额外 shell；常规日志记录规则 ID 和清理结果（包含目标目录路径），拒绝消息包含被拦截的命令。

需要开发或固定本地版本时，可从源码安装：

```bash
git clone https://github.com/ViCrack/dsh-nul-guard.git
cd dsh-nul-guard
# 按自己的位置替换绝对路径
dsh plugin --profile desktop add link:E:/MyProject/dsh-nul-guard
```

`link:` 直接引用源码目录，请保留它；更新时运行 `git pull` 后重载插件或重启宿主。本机 pnpm 11.28.5 实测中，重复安装 `file:` 目录可能保留旧副本，因此本地开发使用 `link:`。npm 安装不依赖这个本地目录。

## 插件市场

市场图标和实机截图已随仓库提供，`screenshots.json` 声明展示图片，npm 的 `repository` 指向本仓库。中英文介绍、权限说明和安装条件可供目录采集。各市场收录并不随 npm 发布自动完成；公开规则与投稿文件见[市场收录说明](docs/marketplaces.md)。

## 配置

以下为 bundle 条目的配置示例。已安装时修改现有 `dsh-nul-guard` 条目，不要重复插入同 id；完整 patch 操作形式以当前 DSH 版本为准。

```yaml
id: dsh-nul-guard
name: dsh-nul-guard
config:
  enabled: true
  shellToolPattern: '^(?:bash|ops[-_]bash|pwsh|ops[-_]pwsh|powershell|shell|exec)$'
  commandKeys: ['command', 'script', 'cmd', 'commandLine']
  disabledRules: []
  customRules: []
  sanitize:
    enabled: true
    delayMs: 30000
    throttleMs: 60000
    maxDurationMs: 250
    minAgeMs: 1000
    maxPending: 32
    maxTracked: 128
    log: true
```

旧版 `depth` / `maxEntries` / `skipDirs` 已不适用，传入时忽略并提示；现在不遍历任何目录条目。`shellToolPattern` 可以扩大**拦截**范围，但不会让远程 MCP 工具触发本机清理。

## 验证与限制

```bash
npm run check
npm test
```

测试涵盖 NUL 规则、误匹配、单路径查询和大小写边界、删除前身份替换、目录链接、硬链接、越界路径、授权撤销、中止和时限；虚拟时钟验证延迟/节流、并发合并和队列限额；模拟 DSH 钩子验证执行 cwd、前后台完成、卸载和权限变化。CI 在 Windows / Ubuntu + Node 22 上运行。

拦截只检查工具传入的命令字符串，不读取 `script_path` 指向的脚本，不求值变量、`eval`、编码命令或任意嵌套解释器。脚本调用仍可按显式工作目录安排清理。扫描因权限、上限或保守安全检查跳过时，文件可能留下；清理日志是证据，不能仅凭加载成功宣称所有文件已删除。

公开扫描 API 从 0.2.0 起为异步：`await scanDeviceNames(root, options)` / `await sweepDeviceNames(root, options)`。直接 `removeDeviceEntry` 必须传扫描返回的原始 `expected` 对象及 `root`。测试/调用方应检查 `removed`、`failed`、`skipped`、`truncated` 和 `aborted`，不要忽略失败。

依据：[Windows 文件命名规则](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file)、[Node.js 文件系统 API](https://nodejs.org/docs/latest-v22.x/api/fs.html)。

MIT，见 [LICENSE](LICENSE)。
