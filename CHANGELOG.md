# Changelog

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
