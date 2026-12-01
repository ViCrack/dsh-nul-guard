# DSH NUL Guard

English · [简体中文](README.md)

[![ci](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Keep accidental `nul` files out of your Windows projects.**

DSH NUL Guard is a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that catches common commands that can create real NUL files, then cleans up leftovers after the command finishes. It checks known NUL paths in the command's working directory without listing project files.

- **Catch the mistake before it runs.** Check common curl/wget output options, redirects and PowerShell file-output commands. Explain the problem and suggest a correction.
- **Follow the execution directory.** Handle the current session directory as well as an explicit `workdir` or `cwd` supplied to a local shell tool.
- **Keep lookup work bounded.** Probe up to eight NUL case variants, regardless of how many files the directory contains. No directory enumeration or recursion.
- **Clean up after work has settled.** Delay and coalesce requests, wait for tracked jobs, and recheck permissions, paths and file identity before deletion.
- **Run only on Windows.** On Linux, macOS and other platforms, register no hooks, check no commands and perform no cleanup I/O.

Supports local `bash`, `ops_bash` / `ops-bash`, `pwsh`, `ops_pwsh` / `ops-pwsh` and related shell tools. All built-in rules, custom rules and cleanup are Windows-only. Zero runtime dependencies; requires Node.js 22.19.0+ and DSH 0.1.0-rc.5+.

## Why a real nul file appears

`NUL` is a reserved Win32 device name. Programs built for different Windows runtimes do not always interpret it the same way. We reproduced this with **MSYS bash calling Cygwin curl**: MSYS converted the `/dev/null` argument to `nul`, and Cygwin curl wrote the response body into a real file in the working directory.

The result depends on the curl build, MSYS argument conversion and the shell. This is not a claim that every Windows curl behaves that way.

```bash
# Can go wrong across runtimes
curl -s -o /dev/null https://example.com

# In Bash, let the shell open the null device
curl -s https://example.com > /dev/null
```

In PowerShell, `curl.exe https://example.com | Out-Null` discards the output. If you also need curl's `--write-out` result, redirecting stdout discards that too. Write the response body to an ordinary temporary file or use an HTTP API that exposes the body separately.

Windows also reserves forms such as `NUL.txt`. Ordinary file operations may resolve these names as devices, which can make a real file difficult to inspect or delete. The cleaner addresses exact filesystem paths such as `\\?\<working-directory>\nul` and never calls `readdir` or `opendir`.

**Automatic deletion is limited to bare `nul`, including case variants.** It preserves `nul.txt`, `con`, `aux`, `prn`, `com1` and other names. Command prevention still flags NUL output paths with extensions.

## Before a command runs

The plugin listens to `tools/pre-execute`. A matching command receives a `deny` decision with a reason and a suggested fix. Logged arguments are not rewritten, and alternative commands are not executed automatically.

NUL checks cover literal output paths in download options, common file-writing commands and redirects. They recognize quoting, spaces, compact short options, long options with `=`, relative paths, case variants and NUL extensions. For example:

```bash
curl -o NUL URL
curl -o/dev/null URL
curl --output=./nul.txt URL
wget -O nul URL
wget --output-document=nul URL
```

Bash `> /dev/null`, PowerShell `> $null` / `Out-Null` and ordinary file outputs are allowed. The `/dev/nul` typo gets a correction hint. NUL prevention is deliberately conservative: even if a native program currently handles `NUL` correctly, the plugin recommends an explicit method suitable for the active shell.

The plugin also includes common destructive-command checks: `rm-recursive-root`, `win-delete-drive-root`, `format-volume`, `disk-layout-tool`, `dd-raw-device`, `raw-device-overwrite`, `powershell-disk-write` and `powershell-root-delete`. These catch common mistakes; they are not a full shell interpreter or an OS sandbox. Disable individual rules by id or add custom regular expressions.

## Delayed cleanup in the right directory

The cleaner looks up `<working-directory>/nul` directly. It does not list even one level of directory entries, and there is no recursion-depth setting. With a session directory of `E:/repo`, the default target is `E:/repo/nul`; passing `workdir: sub` checks `E:/repo/sub/nul`.

- Queue cleanup when an agent step starts in a new session directory, and after a local shell call completes. Merely opening a folder without starting an agent step does not trigger it.
- Resolve `workdir` first, then `cwd`, `working_directory` and `workingDirectory`. Relative paths use the captured session directory. Windows paths, MSYS paths such as `/e/project`, and UNC project paths are supported. Never fall back to the plugin process's cwd. A `cd` / `Set-Location` inside the command string does not change the cleanup target; use the tool's `workdir` / `cwd` to specify that directory.
- Wait **1,500 ms** by default, merge repeat requests, and leave at least **10 seconds** between completed checks of the same directory. One worker runs per plugin instance.
- Hold cleanup while tracked commands run in the same or overlapping directories. For background jobs, subscribe to the host's `settled` events and check `jobs.get` to cover fast completion. Do not poll or consume job output. Only `completed` / `killed` release the hold. A `failed` record does not prove the process stopped, so it keeps cleanup on hold.
- Probe the **eight ASCII case variants** of `nul`. When none exists, stop there. Only a hit requires checking the parent chain, canonical path and file identity; process each file identity once.
- Use a **250 ms** cooperative budget and **32 pending directories**. History and running-command tracking each have a separate limit of **128 entries**. Exceeding the running-command limit disables cleanup until the plugin is reloaded. Use asynchronous `lstat`, `realpath` and `unlink`, with unreferenced timers. Disposal cancels pending work and subscriptions. The budget is checked between I/O operations; it cannot interrupt an in-flight disk or network operation.

## Deletion boundaries

Cleanup permanently removes the target NUL file; it does not send it to the Recycle Bin. Set `sanitize.enabled: false` in projects that intentionally keep NUL fixtures.

1. Require an explicit session or execution directory. Reject volume roots, UNC share roots, device namespaces and ambiguous drive-relative paths. Unknown or read-only host policy means no cleanup. Under `workspace-write`, only paths inside the session workspace qualify; an outside directory needs an existing `danger-full-access` grant. Requesting elevation in tool arguments is not a grant.
2. Verify parent-directory identity and canonical paths after a candidate is found. Skip symlinks, junctions and detectable reparse points. Never recursively delete a directory.
3. Delete only an exact NUL regular file. Preserve hard links (`nlink != 1`), recent or future timestamps, ambiguous trailing dots/spaces, and objects whose identity cannot be established. By default, require at least one second without modification.
4. Recheck the parent chain and file `dev/ino/size/mtime/ctime`, permissions and cancellation immediately before deletion. Skip changed, missing or inaccessible objects. A deletion candidate is a single-use, in-memory capability returned by the scanner; a fabricated object is not accepted.

Node's standard APIs do not provide an atomic “compare inode and unlink” operation or expose every Windows reparse tag. These checks reduce path-replacement races but cannot prevent all concurrent malicious replacements. Do not enable automatic deletion in directories under active hostile modification. External processes, `cd` / `Set-Location` inside a command, and detached processes started by a script are outside host job tracking.

## Install

Install from a GitHub checkout or a local directory. **This package is not published to npm.**

```bash
git clone https://github.com/ViCrack/dsh-nul-guard.git
cd dsh-nul-guard
# Replace this absolute path with the location of your checkout
dsh plugin --profile desktop add link:E:/MyProject/dsh-nul-guard
```

The installer registers the dependency and bundle. `link:` uses this checkout directly, so keep the directory and run `git pull` there to update it. In our local pnpm 11.28.5 test, reinstalling a `file:` directory could retain an old copy; the `link:` installation above was verified to load the current source.

**Restart DSH** to replace a plugin already loaded into the host; refreshing a browser page does not reload host plugins. Replace `desktop` if you use a different profile.

## Configure

Example configuration for the bundle entry. Edit the existing `dsh-nul-guard` entry rather than inserting a duplicate id; the surrounding patch operation depends on your DSH version.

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
    delayMs: 1500
    throttleMs: 10000
    maxDurationMs: 250
    minAgeMs: 1000
    maxPending: 32
    maxTracked: 128
    log: true
```

Legacy `depth`, `maxEntries` and `skipDirs` are ignored with a warning: there are no directory entries to enumerate. Extending `shellToolPattern` can expand command prevention, but remote MCP calls never trigger local cleanup.

## Verify and develop

```bash
npm run check
npm test
```

Tests cover NUL command detection and false positives, fixed-count lookup without enumeration, replacement before deletion, directory links, hard links, out-of-scope paths, permission revocation, cancellation and time budgets. Virtual clocks check delay, throttling, coalescing and queue limits. Host adapters check execution directories, foreground/background completion, disposal and permission changes. CI runs on Windows and Ubuntu with Node.js 22; non-Windows hosts verify inert behavior and use injected fixtures for Windows-specific logic.

Prevention inspects command strings supplied to tools. It does not read a `script_path` file or evaluate variables, `eval`, encoded commands or arbitrary nested interpreters. Script calls can still schedule cleanup in their explicit working directory. Permission checks, limits or conservative identity checks may leave a file in place; successful loading alone does not prove deletion.

Since 0.2.0, the public cleanup APIs are asynchronous: `await scanDeviceNames(root, options)` and `await sweepDeviceNames(root, options)`. Direct `removeDeviceEntry` calls require the scanner's original `expected` object and `root`. Inspect `removed`, `failed`, `skipped`, `truncated` and `aborted` rather than ignoring failures.

References: [Windows file naming](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file), [Node.js filesystem APIs](https://nodejs.org/docs/latest-v22.x/api/fs.html).

MIT. See [LICENSE](LICENSE).
