# Configuration and usage

[Back to the homepage](../README.en.md) · [简体中文](usage.md)

DSH NUL Guard supports local `bash`, `ops_bash` / `ops-bash`, `pwsh`, `ops_pwsh` / `ops-pwsh` and related shell tools. All built-in rules, custom rules and cleanup are Windows-only. Zero runtime dependencies; requires Node.js 22.19.0+ and DSH 0.1.0-rc.5+.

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

Windows also reserves forms such as `NUL.txt`. Ordinary file operations may resolve these names as devices, which can make a real file difficult to inspect or delete. The cleaner probes the exact filesystem path `\\?\<working-directory>\nul` and does not call `readdir` or `opendir`.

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

The plugin also includes common destructive-command checks: `rm-recursive-root`, `win-delete-drive-root`, `format-volume`, `disk-layout-tool`, `dd-raw-device`, `raw-device-overwrite`, `powershell-disk-write`, `powershell-readonly-home-assignment` and `powershell-root-delete`. On PowerShell, it blocks direct assignment to the read-only `$HOME` variable (including case variants such as `$home`) and recursive `Remove-Item -Recurse $HOME`, preventing later statements in that invocation from running after an assignment error. These catch common mistakes; they are not a full shell interpreter or an OS sandbox. Disable individual rules by id or add custom regular expressions.

## Delayed cleanup in the right directory

The cleaner looks up `<working-directory>/nul` directly, without enumeration or recursion. With a session directory of `E:/repo`, the default target is `E:/repo/nul`; passing `workdir: sub` checks `E:/repo/sub/nul`.

- Queue cleanup at the first admitted agent step, when a later step observes a directory change, and after a local shell call completes. Merely opening a folder without starting an agent step does not trigger it.
- Resolve `workdir` first, then `cwd`, `working_directory` and `workingDirectory`. Relative paths use the captured session directory. Windows paths, MSYS paths such as `/e/project`, and UNC project paths are supported. Never fall back to the plugin process's cwd. A `cd` / `Set-Location` inside the command string does not change the cleanup target; use the tool's `workdir` / `cwd` to specify that directory.
- While an agent is `running`, hold related cleanup for its original project directory, current session directory and explicit execution directories until it becomes `idle`. Sessions in the same plugin scope coordinate holds for matching, parent and child directories. A directory-change event immediately holds the new directory.
- When the plugin loads or reloads with agents already running, their earlier explicit execution directories may be unknown. Pause all cleanup until those agents become idle, then wait the default 30 seconds. During normal operation, non-overlapping workspaces follow their own activity states.
- Read cwd synchronously from the host's in-memory `workingDirectory.get(session)` during activity. Do not call `ensure` or issue a disk `stat` just to obtain the directory.
- By default, wait **30 seconds** after the last request or the end of related activity; new requests restart that delay. Leave at least **60 seconds** after a completed check before checking the same directory again. Run one check at a time per plugin instance. `delayMs` accepts **1000–600000 ms**. With no pending directories, there is no timer and no periodic scanning.
- Tracked commands hold both their workspace and actual execution directory. An ordinary foreground command releases its hold after a confirmed normal exit, even with a nonzero exit code: unknown side effects do not mean the process is still running. For background jobs, subscribe to the host's `settled` events and check `jobs.get` without polling or consuming output. Background holds release only for `completed` / `killed`; `failed` or unknown execution outcomes keep them in place.
- Keep separate requests from sessions sharing a directory, so cancelling or closing one session does not discard another valid request. Repeated requests from the same session still merge. A full queue does not mark an initial check as admitted; a later step can try again. Requests that never start a filesystem check do not incur the 60-second cooldown.
- Probe only the lowercase `nul` path. If absent, the check ends after one `lstat`. Windows is case-insensitive by default, so this lookup can also find `NUL` / `NuL`. Other spellings may remain in a case-sensitive directory; the plugin makes no extra probes to find them. A candidate still requires parent-chain, canonical-path, link and file-identity checks, with permissions checked again before deletion.
- Use a **250 ms** cooperative budget and **32 pending directories**. History, running commands, running agents, directory tracking and request owners per directory are bounded by `maxTracked`, which defaults to **128 entries**. Full pending-directory or request-owner queues reject new requests; exceeding activity-tracking limits disables cleanup until the plugin is reloaded. Use asynchronous `lstat`, `realpath` and `unlink`, with unreferenced timers. Disposal cancels pending work and subscriptions. The budget is checked between I/O operations; it cannot interrupt an in-flight disk or network operation.

“Idle” means the agent states and tracked jobs visible within the same DSH process and plugin scope; it is not an OS-wide idle guarantee. Host maintenance that still reports `idle` cannot be distinguished this way. Activity in another DSH process, and background jobs that predate plugin loading whose cwd cannot be obtained, are also outside this coordination guarantee.

## Deletion boundaries

Cleanup permanently removes the target NUL file; it does not send it to the Recycle Bin. Set `sanitize.enabled: false` in projects that intentionally keep NUL fixtures.

1. Require an explicit session or execution directory. Reject volume roots, UNC share roots, device namespaces and ambiguous drive-relative paths. Unknown or read-only host policy means no cleanup. Under `workspace-write`, a target must remain inside both the captured session workspace and the workspace in effect when cleanup runs. A directory change cannot retain stale scope; this recheck reads memory only. An outside directory needs an existing `danger-full-access` grant. Requesting elevation in tool arguments is not a grant. The original project directory participates only in activity coordination and never widens cleanup permissions.
2. Verify parent-directory identity and canonical paths after a candidate is found. Skip symlinks, junctions and detectable reparse points. Never recursively delete a directory.
3. Delete only an exact NUL regular file. Preserve hard links (`nlink != 1`), recent or future timestamps, ambiguous trailing dots/spaces, and objects whose identity cannot be established. By default, require at least one second without modification.
4. Recheck the parent chain and file `dev/ino/size/mtime/ctime`, permissions and cancellation immediately before deletion. Skip changed, missing or inaccessible objects. A deletion candidate is a single-use, in-memory capability returned by the scanner; a fabricated object is not accepted.

Node's standard APIs do not provide an atomic “compare inode and unlink” operation or expose every Windows reparse tag. These checks reduce path-replacement races but cannot prevent all concurrent malicious replacements. Do not enable automatic deletion in directories under active hostile modification. External processes, `cd` / `Set-Location` inside a command, and detached processes started by a script are outside host job tracking.

## Installation and logs

The npm package is [`dsh-nul-guard`](https://www.npmjs.com/package/dsh-nul-guard). Desktop users can add that name through their host's plugin manager. When using the CLI, select the profile your host actually runs:

```bash
# Desktop; use the host's plugin manager if it manages this profile exclusively
dsh plugin --profile desktop add dsh-nul-guard@latest --registry=https://registry.npmjs.org/

# A standalone dsh web host uses the web profile
dsh plugin --profile web add dsh-nul-guard@latest --registry=https://registry.npmjs.org/
```

Run only the command for your host. Replace `desktop` / `web` for a custom profile; installing into a different profile will not activate the plugin in the current host. The package ships runnable JavaScript and needs no install-time build, API key or extra service. The installer registers the dependency and bundle. Follow the host's enable/restart prompt; a page refresh alone does not guarantee that an already loaded backend plugin is updated.

The plugin inspects command arguments and, by default, permanently removes verified bare `nul` files within the host's granted scope. See [deletion boundaries](#deletion-boundaries) for permissions and skip conditions. The plugin itself makes no network requests, uploads no commands or file contents, and starts no extra shell. Routine logs record rule IDs and cleanup results, including the target directory path; denial messages include the blocked command.

For development or a local checkout:

```bash
git clone https://github.com/ViCrack/dsh-nul-guard.git
cd dsh-nul-guard
# Replace this absolute path with the location of your checkout
dsh plugin --profile desktop add link:E:/MyProject/dsh-nul-guard
```

`link:` uses the checkout directly, so keep that directory. Update with `git pull`, then reload the plugin or restart the host. In our local pnpm 11.28.5 test, reinstalling a `file:` directory could retain an old copy, so local development uses `link:`. An npm installation does not depend on this local directory.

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
  nativeCurl:
    enabled: false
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

Legacy `depth`, `maxEntries` and `skipDirs` are ignored with a warning: there are no directory entries to enumerate. Extending `shellToolPattern` can expand command prevention, but remote MCP calls never trigger local cleanup.

## Native curl initialization

Non-interactive Bash in DSH can load a shared initialization script through `BASH_ENV`. With `nativeCurl.enabled: true`, the plugin sets it in the current DSH process and uses the bundled `src/native-curl.sh`. No changes to system PATH, the user registry or dsh-ops runtime caches are needed. Configure the existing plugin entry:

```yaml
- id: dsh-nul-guard
  config:
    nativeCurl:
      enabled: true
```

Reload the plugin through the host, or restart DSH. Then run `type curl curl.exe` and `curl --version` in `ops_bash`: both names should be functions, and curl should report the Windows native version. Scripts launched with `script_path` are covered too. Already running shells are unaffected.

The option affects the DSH process and its subsequent descendants, not just one session. It is disabled by default. Disposal restores environment values still owned by this plugin. An existing `BASH_ENV` must be a readable absolute file path and runs first. Startup expressions containing `$` or backticks are rejected with a warning rather than changing their meaning. Initialization failure leaves NUL protection active.

Both functions forward arguments, stdout, stderr and exit codes. They do not rewrite download destinations or hide failures. `command curl`, `env curl`, explicit paths, PowerShell and programs spawning curl directly do not use these functions.

The inspected dsh-ops 0.5.7 has no `curlPath` or arbitrary environment initialization option; `bashPath` selects the shell, not curl. Do not put `BASH_ENV` in project or home `.env` files loaded automatically by DSH: its product loader rejects startup variables there. Without this plugin, a DSH-specific launcher can inherit a trusted `BASH_ENV` script instead. Avoid broad Windows user environment changes solely for DSH.

## Verify and develop

```bash
npm run check
npm test
```

Tests cover NUL command detection and false positives, single-path lookup and case-sensitivity boundaries, replacement before deletion, directory links, hard links, out-of-scope paths, permission revocation, cancellation and time budgets. Virtual clocks check delay, throttling, coalescing and queue limits. Host adapters check execution directories, foreground/background completion, disposal and permission changes. CI runs on Windows and Ubuntu with Node.js 22; non-Windows hosts verify inert behavior and use injected fixtures for Windows-specific logic.

Prevention inspects command strings supplied to tools. It does not read a `script_path` file or evaluate variables, `eval`, encoded commands or arbitrary nested interpreters. Script calls can still schedule cleanup in their explicit working directory. Permission checks, limits or conservative identity checks may leave a file in place; successful loading alone does not prove deletion.

Since 0.2.0, the public cleanup APIs are asynchronous: `await scanDeviceNames(root, options)` and `await sweepDeviceNames(root, options)`. Direct `removeDeviceEntry` calls require the scanner's original `expected` object and `root`. Inspect `removed`, `failed`, `skipped`, `truncated` and `aborted` rather than ignoring failures.

## Images and directory listings

The homepage image is an excerpt from a user-provided capture, retaining only the denial and rule ID. Local paths, the request URL and an older explanation were cropped out. Exact wording depends on the version.

The repository includes a storefront icon and a real capture, with display images declared in the root `screenshots.json`. The npm `repository` field points back here. Publishing to npm does not itself complete market listing; see [market requirements and submission material](marketplaces.md).

References: [Windows file naming](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file), [Node.js filesystem APIs](https://nodejs.org/docs/latest-v22.x/api/fs.html).

MIT. See [LICENSE](../LICENSE).
