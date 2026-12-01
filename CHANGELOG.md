# Changelog

## 0.1.0

首个可用版本（原仓库名 `dsh-command-guard`，发布前改名为 `dsh-nul-guard`，聚焦 Windows 非法设备名）。

- `tools/pre-execute` 拦截：`nul-output`（`-o /dev/null`、`-o nul`、`--output=...`、`-O nul` 等写法）、`rm-recursive-root`、`win-delete-drive-root`、`format-volume`、`disk-layout-tool`、`dd-raw-device`、`raw-device-overwrite`、`powershell-disk-write`、`powershell-root-delete`。
- Windows 工作目录非法设备名自动清理（`agent/pre-step` + `tools/post-execute`，按目录节流，`\\?\` 扩展路径 `unlink`）。
- 自定义规则与 `disabledRules` 配置。
- `src/sanitize.js`：注入式 `fs`，可用假文件系统测试。
- 44 个 `node --test` 用例，覆盖规则表、扫描/删除、以及 `apply` 的挂载行为。
