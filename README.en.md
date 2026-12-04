# DSH NUL Guard

<img src="https://github.com/ViCrack/dsh-nul-guard/raw/refs/heads/main/assets/icon-180.png" width="90" height="90" alt="DSH NUL Guard icon">

English · [简体中文](README.md)

[![npm](https://img.shields.io/npm/v/dsh-nul-guard)](https://www.npmjs.com/package/dsh-nul-guard) [![ci](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Catch commands that can create `nul` files, then clean up leftovers when the workspace is idle.**

When an AI runs commands, some Windows shell and tool combinations can write a real `nul` file that Explorer struggles to delete. DSH NUL Guard is a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that combines command checks with cleanup, reducing the need to remove these files by hand.

- **Check before execution**: block common NUL output mistakes in curl, wget and PowerShell, returning a reason and suggested fix to the AI. Also catch common forms of root-directory deletion, formatting and raw disk writes.
- **Follow the working directory**: cover the session directory and the local command tool's explicit `workdir` / `cwd`, not just the project root.
- **Wait until work finishes**: by default, check 30 seconds after related AI activity and tracked commands finish, with at least 60 seconds between checks of the same directory.
- **No project scans**: check only `<working-directory>/nul` each time. If it is absent, stop. No directory enumeration, recursion or periodic polling.

![NUL output blocked in a real DSH session](https://github.com/ViCrack/dsh-nul-guard/raw/refs/heads/main/assets/screenshot-interception.png)

## Install

Add `dsh-nul-guard` through the DSH plugin manager, or run:

```bash
dsh plugin --profile desktop add dsh-nul-guard@latest --registry=https://registry.npmjs.org/
```

For a standalone Web host, replace `desktop` with `web`; use the actual name for a custom profile. Follow the host's enable or restart prompt. Refreshing the page alone may not reload the backend plugin.

**Windows only.** Requires Node.js 22.19.0+ and DSH 0.1.0-rc.5+. There are no command checks or cleanup on Linux/macOS. No API key, extra service or installation build is needed. The plugin itself makes no network requests.

## Fixing common output mistakes

With MSYS Bash calling Cygwin curl, `-o /dev/null` has been observed to become a real `nul` file after argument conversion. Behavior varies by shell and executable build, so the plugin conservatively blocks output forms such as:

```bash
curl -o /dev/null URL
curl --output=./nul.txt URL
wget -O NUL URL
```

When you only want to discard output, let the current shell handle it:

```bash
# Bash
curl -s https://example.com > /dev/null
```

```powershell
# PowerShell
curl.exe -s https://example.com | Out-Null
```

If you need to keep the status code from `curl -w`, do not discard all stdout. Write the response body to a regular temporary file and read the status code separately. Regular file output, Bash `> /dev/null`, and PowerShell `> $null` / `Out-Null` are allowed. A rule match blocks execution; the plugin does not silently rewrite commands or run replacements.

## Optional: use Windows native curl in Bash

If `curl` resolves to Cygwin or an old wrapper, a restricted process may fail with `couldn't create signal pipe, Win32 error 5`. From 0.4.0, set `nativeCurl.enabled: true` in this plugin's configuration.

The plugin sets `BASH_ENV` in the **DSH process environment**, making ordinary `curl` and `curl.exe` calls in subsequent non-interactive Bash / niubash shells use `%SystemRoot%/System32/curl.exe`. Both `command` and `script_path` entries are covered; arguments, output and exit codes pass through unchanged. Disabled by default; no changes to Windows user/system environment, PATH, Git or dsh-ops caches.

An existing `BASH_ENV` must be a readable absolute file path and runs first. Paths containing `$` or backticks are rejected with a warning. Disposal restores environment values still owned by this plugin. This affects the whole DSH process and subsequent descendants, not already running shells.

These are Bash functions: `command curl`, `env curl`, explicit paths, PowerShell calls and programs spawning curl directly are not covered. NUL output checks remain active. dsh-ops 0.5.7 has no `curlPath` setting; do not put `BASH_ENV` in DSH's automatically loaded `.env` files. See the [initialization guide](docs/usage.en.md#native-curl-initialization).

## Directories and cleanup behavior

- **Tools**: defaults cover `bash`, `ops_bash` / `ops-bash`, `pwsh`, `ops_pwsh` / `ops-pwsh`, `powershell`, `shell` and `exec`. Remote MCP calls do not trigger local cleanup.
- **Directory selection**: `workdir` takes precedence over `cwd`, `working_directory` and `workingDirectory`; otherwise the session directory is used. Relative paths resolve against the session directory: a session at `E:/repo` with `workdir: sub` checks `E:/repo/sub/nul`. A `cd` / `Set-Location` inside the command string does not change the cleanup target; set the tool's directory argument explicitly.
- **Triggers**: queue a check at the first admitted AI step, when a later step observes a directory change, or after a local shell call. Opening a folder alone does not trigger cleanup. Related running sessions or commands hold it; new activity restarts the delay. Unknown background execution states keep cleanup on hold.
- **Files removed**: only confirmed regular files named bare `nul`. Default Windows case-insensitive lookup also finds `NUL` / `NuL`; there are no extra probes for case-sensitive directories. `nul.txt`, `con`, `aux` and other device names are not automatically removed, although command checks still cover NUL extensions.
- **Permissions and retention**: recheck host permissions, directory identity and file identity before deletion. Skip roots, links, directories, recently modified files and uncertain targets. Read-only or unknown permissions disable cleanup. Deletion bypasses the Recycle Bin; turn off automatic cleanup if you need to retain NUL test fixtures.

Command checks inspect the string passed to the tool. They do not read `script_path` contents or evaluate variables, `eval` or encoded scripts. This catches common mistakes rather than replacing a system sandbox. Idle coordination covers only DSH activity visible to this plugin; it does not guarantee that other processes have stopped.

## Common settings

Command checks and cleanup are enabled by default. To change them, edit `config` in the existing `dsh-nul-guard` plugin entry rather than adding a duplicate ID:

```yaml
id: dsh-nul-guard
name: dsh-nul-guard
config:
  disabledRules: []
  nativeCurl:
    enabled: false  # Optional: Windows System32 curl for Bash
  sanitize:
    enabled: true
    delayMs: 30000
    throttleMs: 60000
    log: true
```

- Keep command checks but disable automatic deletion: set `sanitize.enabled: false`.
- Change the idle delay: set `sanitize.delayMs` in milliseconds, from 1000 to 600000.
- Disable a rule: add its ID to `disabledRules`, for example `[format-volume]`. The NUL output rule is `nul-output`.
- Adapt command checks to other tools or add rules: use `shellToolPattern`, `commandKeys` and `customRules`; see the [full configuration](docs/usage.en.md#configure).

[Full usage guide](docs/usage.en.md) · [Changelog](CHANGELOG.md) · [Plugin directories](docs/marketplaces.md) · [Report an issue](https://github.com/ViCrack/dsh-nul-guard/issues) · [MIT](LICENSE)
