# DSH NUL Guard

<img src="https://github.com/ViCrack/dsh-nul-guard/raw/refs/heads/main/assets/icon-180.png" width="90" height="90" alt="DSH NUL Guard 图标">

[English](README.en.md) · 简体中文

[![npm](https://img.shields.io/npm/v/dsh-nul-guard)](https://www.npmjs.com/package/dsh-nul-guard) [![ci](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**拦住容易生成 `nul` 的命令，在工作区空闲后清理遗留文件。**

AI 执行命令时，某些 Windows shell 与工具组合会把空设备名写成真实的 `nul` 文件，资源管理器却可能提示“无效的文件名”或“找不到该项目”。DSH NUL Guard 是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件，把命令预防和遗留文件处理放在一起，减少反复手动删除的麻烦。

- **执行前拦截**：识别 curl、wget、PowerShell 等常见 NUL 输出错误，向 AI 返回原因和改法；也拦截常见的根目录删除、格式化和原始磁盘写入。
- **跟随实际工作目录**：既处理会话目录，也处理本机命令工具指定的 `workdir` / `cwd`，不局限于项目根目录。
- **等忙完再清理**：默认在相关 AI 活动和已跟踪命令结束 30 秒后检查，同目录检查间隔至少 60 秒。
- **不遍历项目**：每轮只查 `<工作目录>/nul`。没有文件就结束，没有目录枚举、递归或周期轮询。

![DSH 实机拦截 NUL 输出的提示](https://github.com/ViCrack/dsh-nul-guard/raw/refs/heads/main/assets/screenshot-interception.png)

## 安装

在 DSH 插件管理页添加 `dsh-nul-guard`，或运行：

```bash
dsh plugin --profile desktop add dsh-nul-guard@latest --registry=https://registry.npmjs.org/
```

独立 Web 宿主把 `desktop` 换成 `web`，自定义 profile 填实际名称。安装后按宿主提示启用或重启 DSH；仅刷新页面不能保证后端插件更新。

**仅 Windows 生效。** 需要 Node.js 22.19.0+、DSH 0.1.0-rc.5+；Linux/macOS 不拦截、不清理。无需 API Key、额外服务或安装期构建，插件自身不联网。

## 常见问题命令怎么改

已在 MSYS Bash 调用 Cygwin curl 时复现：`-o /dev/null` 经参数转换后可能写成真实的 `nul` 文件。结果取决于 shell 和程序构建，因此插件保守拦截这些输出写法：

```bash
curl -o /dev/null URL
curl --output=./nul.txt URL
wget -O NUL URL
```

只想丢弃输出时，让当前 shell 处理：

```bash
# Bash
curl -s https://example.com > /dev/null
```

```powershell
# PowerShell
curl.exe -s https://example.com | Out-Null
```

如果还要保留 `curl -w` 的状态码，不要把整个 stdout 丢弃；将正文写到普通临时文件，再读取状态码。普通文件输出、Bash `> /dev/null`、PowerShell `> $null` / `Out-Null` 会放行。命中规则会阻止执行，不会偷偷改写命令或运行替代命令。

## 可选：Bash 使用 Windows 原生 curl

如果 `curl` 命中了 Cygwin 或旧包装脚本，在受限模式下可能报 `couldn't create signal pipe, Win32 error 5`。从 0.4.0 起，可在本插件配置中启用 `nativeCurl.enabled: true`。

插件通过 DSH **进程环境**中的 `BASH_ENV`，让后续非交互 Bash / niubash 的普通 `curl` 和 `curl.exe` 使用 `%SystemRoot%/System32/curl.exe`。`command` 和 `script_path` 入口均适用，参数、输出和退出码原样传递。默认关闭，不修改 Windows 用户/系统环境、PATH、Git 或 dsh-ops 缓存。

已有 `BASH_ENV` 必须是可读的绝对文件路径，会先执行原脚本；含 `$` 或反引号的路径会拒绝初始化并告警。停用时恢复仍由本插件持有的环境值。影响同一 DSH 进程及其后续子进程，已有 shell 不会追溯更新。

这是 Bash 函数机制；`command curl`、`env curl`、绝对路径、PowerShell 直接调用和程序自行启动 curl 不在覆盖范围。NUL 输出拦截继续生效。dsh-ops 0.5.7 没有 `curlPath` 配置，也不要把 `BASH_ENV` 放进 DSH 自动读取的 `.env`。详见[初始化说明](docs/usage.md#原生-curl-初始化)。

## 目录与清理规则

- **工具范围**：默认识别 `bash`、`ops_bash` / `ops-bash`、`pwsh`、`ops_pwsh` / `ops-pwsh`、`powershell`、`shell`、`exec`。远程 MCP 调用不会触发本机清理。
- **目录来源**：`workdir` 优先，其次是 `cwd`、`working_directory`、`workingDirectory`；未指定时用会话目录。相对路径基于会话目录解析，例如会话在 `E:/repo`，传 `workdir: sub` 就检查 `E:/repo/sub/nul`。命令字符串里的 `cd` / `Set-Location` 不改变清理目标，请直接传工具目录参数。
- **触发时机**：首个获准执行的 AI 步骤、后续步骤观察到目录变化、或本机 shell 调用结束时排队。仅打开文件夹不会触发。相关会话或命令还在运行时暂停；新活动会重新计时。后台状态未知时继续等待。
- **删除范围**：只自动删除确认过的裸 `nul` 普通文件。Windows 默认大小写不敏感，因此一次查询也能找到 `NUL` / `NuL`；不额外探测大小写敏感目录。`nul.txt`、`con`、`aux` 等不会自动删除，命令拦截仍覆盖 NUL 扩展名。
- **权限与保留**：删除前复核宿主权限、目录和文件身份；跳过根目录、链接、目录、近期修改或无法确认的文件。只读或权限不明时不清理。删除不进回收站，需要保留 NUL 样本时可关闭自动清理。

拦截分析工具传入的命令字符串，不读取 `script_path` 内容，也不求值变量、`eval` 或编码脚本。它是常见错误的防护，不能替代系统沙箱；空闲协调限于当前插件能观察到的 DSH 活动，不保证其他进程也已停止。

## 常用配置

默认启用拦截和清理。需要调整时，修改现有 `dsh-nul-guard` 插件条目的 `config`，不要重复添加同 id：

```yaml
id: dsh-nul-guard
name: dsh-nul-guard
config:
  disabledRules: []
  nativeCurl:
    enabled: false  # 可选：Bash 使用 Windows System32 curl
  sanitize:
    enabled: true
    delayMs: 30000
    throttleMs: 60000
    log: true
```

- 只要拦截、不要自动删除：设 `sanitize.enabled: false`。
- 调整空闲等待：改 `sanitize.delayMs`，单位毫秒，范围 1000–600000。
- 停用某条规则：在 `disabledRules` 填规则 ID，例如 `[format-volume]`；NUL 输出规则为 `nul-output`。
- 需要适配其他工具或追加规则：使用 `shellToolPattern`、`commandKeys`、`customRules`，格式见[完整配置](docs/usage.md#配置)。

[完整使用说明](docs/usage.md) · [更新记录](CHANGELOG.md) · [市场收录](docs/marketplaces.md) · [反馈问题](https://github.com/ViCrack/dsh-nul-guard/issues) · [MIT](LICENSE)
