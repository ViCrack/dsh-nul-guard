# dsh-nul-guard

[![ci](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/ViCrack/dsh-nul-guard/actions/workflows/ci.yml) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> 专治 Windows 上那个**删不掉的 `nul`**：在 DSH 里拦住会生成它的写法，一旦落盘再自动清掉。

`nul` 只是代表。`con`、`aux`、`prn`、`com1..com9`、`lpt1..lpt9`（含 `nul.txt` 这种带扩展名的形式）是同一类东西：Win32 的保留设备名。本插件对它们一视同仁。

适用场景：DeepSeek Harness + MSYS bash（Windows）。在其他平台加载不会报错，只是不启用这两件事。

---

## 问题长什么样

三步连环坑，缺一步都不至于这么难缠：

**1. 它真的会被创建出来。** MSYS bash 把 `/dev/null` 这个**参数**转成字符串 `nul`，再交给非 MSYS 程序。如果你的 `curl` 是 cygwin 构建，它不认 Windows 设备名，于是把 `nul` 当成普通文件名，在当前目录写下一个真文件：

```console
$ D:/App/cygwin64/bin/curl.exe -s -o /dev/null https://example.com
$ ls -l
-rwxrwxrwx 1 user 577 Dec  1 10:59 nul     # ← 内容就是响应体
```

**2. 普通的文件工具看不见它。** 一旦落盘，Win32 路径解析层就把它当设备名处理：`ls` 列不出、`[ -e nul ]` 为假、资源管理器里也没有。

**3. 常规删除手段基本失效。** 实测记录：

| 手段 | 结果 |
| --- | --- |
| `rm -f nul` | 返回 0，**没删掉** |
| `del "\\?\C:\...\nul"`（带引号） | `The specified path is invalid.` |
| `File.Delete("\\?\...")` | 被规范化回 `\\.\nul` → `Access to the path '\\.\nul' is denied.` |
| `Remove-Item -LiteralPath \\?\...` | `Cannot find drive. A drive with the name '\?\C' does not exist.` |
| `os.remove(r"\\?\...")` | `PermissionError: [WinError 5]` |

唯一可靠的做法是绕开路径规范化，把扩展长度路径原样交给 `DeleteFileW`；Node 的 `fs.unlinkSync` 正好原样传递字符串：

```js
fs.unlinkSync('\\\\?\\E:\\work\\nul')   // 实测可删，nul / con / com1 / nul.txt 同理
```

（手工救急可用 `cmd /c del \\?\C:\...\nul`，注意**不要加引号**。）

---

## 拦截：把常见错误写法挡在执行前

`tools/pre-execute` 在命令派发前检查一次，命中就 `deny`，并把「为什么错 + 该怎么写」回给模型。

| 写法 | 实际结果 | 插件行为 |
| --- | --- | --- |
| `curl -s -o /dev/null URL` | 当前目录多出 `nul` | **拦截** |
| `curl --output /dev/null URL` | 同上 | **拦截** |
| `curl --output=/dev/null URL` | 同上 | **拦截** |
| `curl -o nul URL` / `-o NUL` | 落盘 `nul` / `NUL` | **拦截** |
| `curl -o/dev/null URL`（紧凑写法） | 落盘 `nul` | **拦截** |
| `wget -O nul URL` | 落盘 `nul` | **拦截** |
| `curl -s URL > /dev/null` | 安全，由 shell 处理重定向 | 放行 |
| `curl -s -o page.html URL` | 安全，写普通文件 | 放行 |
| `echo x > nul`（bash / PowerShell） | 安全，不会建文件 | 放行 |

规则只在 Windows 上判定（Linux/macOS 上 `/dev/null` 本该这么用）。想确认某条命令会不会被拦：

```bash
node -e "import('dsh-nul-guard/rules').then(m=>console.log(m.evaluateCommand('curl -o /dev/null x',{platform:'win32'})?.id))"
```

---

## 自动清理：已经落盘的也能收拾

Windows 上，会话第一步和每次 shell 调用之后，插件扫描当前工作目录（默认 3 层、最多 5000 个条目、跳过 `.git`/`node_modules`），把名字命中保留设备名的条目用扩展路径删掉：

```
[dsh-nul-guard] 已清理 2 个非法设备名条目（E:\MyProject\demo）：nul, con
```

判定只看名字，不碰内容：`^(?:nul|con|aux|prn|com[1-9]|lpt[1-9])(?:\..*)?$`，所以 `console.log`、`nulls.txt`、`nullable.js` 不会被误删。同一目录 2 秒内不重复扫（节流），端口式清理不会拖慢会话。

手动跑一次同样的清理：

```bash
node -e "import('dsh-nul-guard/sanitize').then(m=>console.log(m.sweepDeviceNames(process.cwd(),{platform:'win32'})))"
```

---

## 顺带管一下破坏性命令

同一张规则表里还有几条刹车，避免模型抄错一个路径就不可逆：

`rm-recursive-root`（`rm -rf /`、`rm -rf /e/`）、`win-delete-drive-root`（`rd /s /q C:\`、`del /f /s /q C:\*`）、`format-volume`、`disk-layout-tool`（`diskpart`/`fdisk`/`parted`）、`dd-raw-device`、`raw-device-overwrite`（`> /dev/sda`）、`powershell-disk-write`（`Format-Volume`/`Clear-Disk`）、`powershell-root-delete`（`Remove-Item -Recurse -Force C:\`）。

不需要可以按 id 关掉，见下面的 `disabledRules`。

---

## 安装

```bash
# 从 npm（发布后）
dsh plugin add dsh-nul-guard

# 本地开发版
dsh plugin add file:E:/MyProject/dsh-nul-guard
```

`dsh plugin add` 会根据包里的 `cordis.patch.yml` 自动登记到 profile，**重开 DSH 生效**。启动日志里出现 `dsh-nul-guard` 即加载成功。

手工注册的等价写法：

```yaml
- insert:
    - id: dsh-nul-guard
      name: dsh-nul-guard
```

---

## 配置

全部可选，写在 patch 的 `config:` 下：

```yaml
- insert:
    - id: dsh-nul-guard
      name: dsh-nul-guard
      config:
        enabled: true

        # 哪些工具算「执行 shell 命令」，按工具名匹配
        shellToolPattern: '^(?:bash|ops_bash|pwsh|ops_pwsh|powershell|shell|exec)$'

        # 从参数里取命令文本的键，按顺序取第一个非空字符串
        commandKeys: ['command', 'script', 'cmd', 'commandLine']

        # 按 id 停用内置规则
        disabledRules: ['raw-device-overwrite']

        # 自定义规则（正则字符串，编译时去掉 g/y 标志，默认 i）
        customRules:
          - id: no-prod-sql
            pattern: 'drop\s+database'
            title: 禁止删库
            reason: 生产库不在 agent 的操作范围内
            fix: 走工单流程

        sanitize:
          enabled: true      # Windows 上自动清理非法设备名
          depth: 3           # 向下扫描几层目录
          maxEntries: 5000   # 单次扫描的条目上限
          skipDirs: ['.git', 'node_modules', '.pnpm-store', '.cache']
          throttleMs: 2000   # 同一目录两次扫描的最小间隔
          log: true          # 清理结果写进日志
```

---

## 拦截后的样子

被拒绝时模型收到的是这段文本，不是静默改写：

```
[nul-guard] 已拦截：把下载输出写进 Windows 空设备名
规则：nul-output
原因：Windows 上没有 /dev/null：MSYS 会把该参数转成字符串 nul 交给 curl.exe，
      而 cygwin 版 curl 不认设备名，于是当前目录里会多出一个真实的 nul 文件（内容就是响应体）。
建议：改用 shell 重定向：`curl -s URL > /dev/null`；需要正文时写 `-o page.html` 再读文件。
命令：curl -s -o /dev/null https://example.com
```

**为什么是拒绝而不是偷偷改写命令**：DSH 的 `tools/pre-execute` 契约里，`PreToolDecision` 只有 `allow` / `deny` / `cancel` / `ask` 四种，源码注释写得很明确——"Input rewriting is excluded because arguments are already logged and presented."（参数已经落盘并展示，事后偷偷改会和日志对不上）。所以护栏只能拒绝并给出正确写法。

---

## 已知限制

- 只拦截，不改写命令（契约限制，见上）。
- 只覆盖参数里有命令文本的工具；MCP 远程执行要显式加进 `shellToolPattern`，例如 `execute_command$`。
- 自动清理仅 Windows 生效，范围是工作目录前 `depth` 层，不是整块盘。
- 清理依赖 `fs.unlinkSync` + `\\?\` 前缀，Windows 7 及以上有效；在非 NTFS 挂载点未见反例。
- 与 `dsh-safeguard` 之类插件可以共存，但会各拦一次，建议只留一个。

---

## 开发

```bash
npm test      # node --test，44 个用例，无需 DSH 运行时
npm run check # 语法检查
```

测试不依赖真实设备名文件：`src/sanitize.js` 的 `fs` 是注入的，`test/sanitize.test.mjs` 用假 fs 驱动扫描与删除逻辑；真实删除路径由 `sweepDeviceNames` 本身负责，已在 Windows + cygwin 生成的真实 `nul`/`con` 上验证过。

## License

MIT
