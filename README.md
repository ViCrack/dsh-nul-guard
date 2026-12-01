# DSH NUL Guard

<img src="https://github.com/ViCrack/dsh-nul-guard/raw/refs/heads/main/assets/icon-180.png" width="90" height="90" alt="DSH NUL Guard 图标">

[English](README.en.md) · 简体中文

[![npm](https://img.shields.io/npm/v/dsh-nul-guard)](https://www.npmjs.com/package/dsh-nul-guard) [![ci](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**处理 Windows 项目里难删除的 `nul` 文件。**

AI 执行命令时，某些 Windows shell 与工具组合会意外生成 `nul` 文件，资源管理器可能提示“无效的文件名”或“找不到该项目”。DSH NUL Guard 为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供执行前拦截和空闲后清理，减少反复手动处理这类文件的麻烦。

- **提前拦住常见错误**：识别 curl、wget 和 PowerShell 等常见输出写法，告诉 AI 原因和改法。
- **遗留文件自动清理**：按会话目录和命令指定目录处理，默认等相关 AI 活动与命令结束 30 秒后再检查。
- **不遍历项目文件**：每轮只查目录里的 `nul`，没有就结束，不做周期扫描。
- **兼顾高风险命令**：拦截常见的根目录删除、磁盘格式化等危险写法。

![DSH 实机拦截 NUL 输出的提示](https://github.com/ViCrack/dsh-nul-guard/raw/refs/heads/main/assets/screenshot-interception.png)

## 安装

在 DSH 插件管理页添加 `dsh-nul-guard`，或运行：

```bash
dsh plugin --profile desktop add dsh-nul-guard@latest --registry=https://registry.npmjs.org/
```

独立 Web 宿主把 `desktop` 换成 `web`，自定义 profile 填自己的名称。安装后按宿主提示启用或重启 DSH，无需 API Key 或额外服务。

仅在 Windows 启用，支持 Bash、PowerShell 等本机 shell 工具。

[配置与使用说明](docs/usage.md) · [更新记录](CHANGELOG.md) · [市场收录](docs/marketplaces.md) · [反馈问题](https://github.com/ViCrack/dsh-nul-guard/issues) · [MIT](LICENSE)
