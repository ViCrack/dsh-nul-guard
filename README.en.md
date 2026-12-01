# DSH NUL Guard

<img src="https://github.com/ViCrack/dsh-nul-guard/raw/refs/heads/main/assets/icon-180.png" width="90" height="90" alt="DSH NUL Guard icon">

English · [简体中文](README.md)

[![npm](https://img.shields.io/npm/v/dsh-nul-guard)](https://www.npmjs.com/package/dsh-nul-guard) [![ci](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Deal with stubborn `nul` files in Windows projects.**

When an AI runs commands, some Windows shell and tool combinations can leave behind a real `nul` file that Explorer struggles to delete. DSH NUL Guard adds command checks and idle cleanup to [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), reducing the need to remove these files by hand.

- **Catch common mistakes early**: flag common output mistakes in curl, wget and PowerShell, with an explanation and a suggested fix for the AI.
- **Clean up leftovers automatically**: follow the session directory and the directory specified by the command tool. By default, wait 30 seconds after related AI activity and commands finish.
- **No project scans**: check only the `nul` path in each directory, then stop if it is absent. No directory scans or periodic polling.
- **Catch other risky commands**: block common forms of root-directory deletion, disk formatting and similar destructive commands.

![NUL output blocked in a real DSH session](https://github.com/ViCrack/dsh-nul-guard/raw/refs/heads/main/assets/screenshot-interception.png)

## Install

Add `dsh-nul-guard` through the DSH plugin manager, or run:

```bash
dsh plugin --profile desktop add dsh-nul-guard@latest --registry=https://registry.npmjs.org/
```

For a standalone Web host, replace `desktop` with `web`; use your own name for a custom profile. Follow the host's enable or restart prompt. No API key or extra service is needed.

Runs only on Windows and supports local Bash, PowerShell and related shell tools.

[Configuration and usage](docs/usage.en.md) · [Changelog](CHANGELOG.md) · [Plugin directories](docs/marketplaces.md) · [Report an issue](https://github.com/ViCrack/dsh-nul-guard/issues) · [MIT](LICENSE)
