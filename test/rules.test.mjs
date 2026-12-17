import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  DEVICE_NAME,
  PREDEFINED_RULES,
  PREDEFINED_RULE_IDS,
  compileCustomRule,
  describeHit,
  evaluateCommand,
  isSystemTarget
} from '../src/rules.js'

const win = { platform: 'win32' }
const bash = { ...win, toolName: 'bash' }
const pwsh = { ...win, toolName: 'pwsh' }
const cmd = { ...win, toolName: 'cmd' }
const linux = { platform: 'linux', toolName: 'bash' }
const hitId = (command, options = win) => evaluateCommand(command, options)?.id ?? null

// These are strings passed only to pure functions, never executed by a shell.
describe('DEVICE_NAME: safe automatic cleanup classification', () => {
  for (const name of [
    'nul', 'NUL', 'nUl.txt', 'nul.tar.gz', 'con', 'CON.txt', 'aux', 'prn',
    'COM1', 'com9.log', 'LPT1', 'lpt9.dat', 'COM¹', 'COM².txt', 'COM³',
    'LPT¹', 'LPT².log', 'LPT³', 'NUL ', 'NUL.', 'NUL... ', 'NUL . ', 'NUL.txt. '
  ]) it(`matches reserved entry ${JSON.stringify(name)}`, () => assert.equal(DEVICE_NAME.test(name), true))

  for (const name of [
    '', 'null', 'nulls.txt', 'console.log', 'auxiliary.txt', 'prnfile', 'COM0',
    'COM10', 'COM11.txt', 'LPT0', 'LPT10', 'COM⁴', 'LPT⁹', 'COM１', 'COM11',
    ' NUL', 'NUL .txt', 'NULsuffix', 'file.nul', 'NUL/tab', 'NUL\\file',
    './nul', 'C:NUL', 'NUL:stream', 'NUL\n', 'NUL.txt\n', 'NUL\t',
    'NUL?x', 'NUL.*', 'NUL.<txt>', 'CONIN$', 'CONOUT$.txt', 'CONOUT$'
  ]) it(`preserves ordinary/ambiguous entry ${JSON.stringify(name)}`, () => assert.equal(DEVICE_NAME.test(name), false))
})

describe('nul-output: curl static output options', () => {
  for (const command of [
    'curl -s -o /dev/null https://example.com',
    'curl -s -o /dev/nul https://example.com',
    'curl -s -o nul https://example.com',
    'curl -s -o NUL https://example.com',
    'curl -s --output=/dev/null https://example.com',
    'curl -s -o/dev/null https://example.com',
    'curl --output nul.txt https://example.com',
    'curl --output="./NUL.txt" https://example.com',
    'curl -o"./nul" https://example.com',
    "curl -o './nul.log' https://example.com",
    'curl -sSonul https://example.com',
    'curl -Lso "./dir/nul.log" https://example.com',
    'curl -o "C:\\temp\\NUL.txt" https://example.com',
    'curl -o C:NUL https://example.com',
    'curl -o "NUL . " https://example.com',
    'curl -o ./NUL.tar.gz https://example.com',
    'curl -o ./nul. https://example.com',
    'curl -o ./nul/payload.txt https://example.com',
    'curl -o ./dir/NUL https://example.com',
    'curl.exe --output NUL https://example.com',
    '"C:\\Program Files\\curl.exe" -o NUL https://example.com',
    'sudo -u tester curl -o NUL https://example.com',
    'env LANG=C curl -o NUL https://example.com',
    'LANG=C command curl -o NUL https://example.com',
    'echo ready && curl -o NUL https://example.com',
    'echo ready | curl -o NUL https://example.com',
    'echo ready\ncurl -o NUL https://example.com'
  ]) it(command, () => assert.equal(hitId(command), 'nul-output'))
})

describe('nul-output: additional curl file outputs', () => {
  for (const option of ['-D', '--dump-header', '-c', '--cookie-jar', '--trace', '--trace-ascii', '--stderr', '--libcurl']) {
    for (const target of ['NUL', './nul.txt', '/dev/null']) {
      const command = `curl ${option} ${target} https://example.com`
      it(command, () => assert.equal(hitId(command, bash), 'nul-output'))
    }
  }
  for (const command of [
    'curl -sDNUL https://example.com',
    'curl -sc./nul.txt https://example.com',
    'curl --dump-header=./NUL https://example.com',
    'curl --cookie-jar=NUL https://example.com',
    'curl --trace=NUL https://example.com',
    'curl --trace-ascii=NUL https://example.com',
    'curl --stderr=NUL https://example.com',
    'curl --libcurl=NUL https://example.com',
    'curl --output-dir NUL -O https://example.com/file',
    'curl --output-dir=NUL -O https://example.com/file',
    'curl --output-dir NUL --remote-name https://example.com/file',
    'curl --output-dir NUL --remote-name-all https://example.com/file',
    'curl -O --output-dir NUL https://example.com/file',
    'curl --output-dir NUL --output safe.html https://example.com',
    'curl --write-out="%output{NUL}" https://example.com',
    'curl --write-out=%output{./NUL.txt} https://example.com',
    'curl --write-out %output{>>NUL} https://example.com',
    'curl -w%output{NUL} https://example.com',
    'curl -w "%output{./nul}" https://example.com',
    'curl -Bw%output{NUL} https://example.com',
    'curl -Gw%output{NUL} https://example.com',
    'curl -iw%output{NUL} https://example.com',
    'curl -lw%output{NUL} https://example.com',
    'curl -1w%output{NUL} https://example.com',
    'curl -2w%output{NUL} https://example.com',
    'curl -3w%output{NUL} https://example.com',
    'curl -anpRZw%output{NUL} https://example.com',
    'curl -anpRZ -o NUL https://example.com',
    'curl --write-out=%output{NUL.%txt} https://example.com'
  ]) it(command, () => assert.equal(hitId(command, bash), 'nul-output'))

  for (const command of [
    'curl --write-out="%%output{NUL}" https://example.com',
    'curl --write-out="%{http_code}" https://example.com',
    'curl --write-out $format https://example.com',
    'curl --write-out=%output{$target} https://example.com',
    'curl --output-dir NUL https://example.com',
    'curl --output-dir NUL https://example.com/first --next -O https://example.com/second',
    'curl --output-dir NUL https://example.com/first -: -O https://example.com/second'
  ]) it(`does not treat escaped, ordinary, dynamic, or unused output paths as files: ${command}`, () => assert.equal(hitId(command, bash), null))

  it('keeps percent-based cmd environment expansion dynamic', () => {
    assert.equal(hitId('curl --write-out=%output{NUL.%TEMP%} https://example.com', cmd), null)
  })

  for (const command of [
    'curl -D - -c - --trace % --stderr - https://example.com',
    'curl -D headers.txt -c cookies.txt --trace trace.txt --trace-ascii ascii.txt --stderr stderr.txt --libcurl client.c https://example.com',
    'curl --cookie NUL --config NUL --upload-file NUL https://example.com',
    "curl -H '--trace' NUL https://example.com",
    "curl --trace '--output' NUL https://example.com",
    'curl --stderr $target https://example.com',
    'curl --TRACE NUL https://example.com',
    'curl -- --trace NUL'
  ]) it(`preserves input data and safe destinations: ${command}`, () => assert.equal(hitId(command, bash), null))
})

describe('nul-output: wget body and log output are case-sensitive', () => {
  for (const command of [
    'wget -O NUL https://example.com',
    'wget -ONUL https://example.com',
    'wget -qONUL https://example.com',
    'wget -nv -O NUL https://example.com',
    'wget --output-document ./nul https://example.com',
    'wget --output-document="NUL.txt" https://example.com',
    'wget -q -o nul https://example.com',
    'wget -onul https://example.com',
    'wget -qo"./NUL" https://example.com',
    'wget --output-file ./nul https://example.com',
    'wget --output-file="./NUL.log" https://example.com',
    'wget -a NUL https://example.com',
    'wget -qa./NUL.log https://example.com',
    'wget --append-output=./nul.txt https://example.com',
    'wget --save-cookies NUL https://example.com',
    'wget --save-cookies=./NUL https://example.com',
    'wget -P NUL https://example.com/file',
    'wget -PNUL https://example.com/file',
    'wget --directory-prefix=NUL https://example.com/file',
    'wget -O /dev/null https://example.com',
    'wget -o /dev/null https://example.com',
    'wget.exe --output-document NUL https://example.com'
  ]) it(command, () => assert.equal(hitId(command), 'nul-output'))

  for (const command of [
    'curl -O NUL https://example.com',
    'curl --OUTPUT NUL https://example.com',
    'wget --OUTPUT-DOCUMENT NUL https://example.com',
    'wget --OUTPUT-FILE NUL https://example.com',
    'wget --output NUL https://example.com',
    'curl --output-document NUL https://example.com',
    'wget -O page.html -o download.log https://example.com',
    'wget -O - https://example.com',
    'wget -P NUL -O - https://example.com',
    'wget --directory-prefix=NUL --output-document=- https://example.com',
    'wget -P NUL --spider https://example.com',
    'wget --load-cookies NUL https://example.com',
    'wget --save-cookies cookies.txt --append-output wget.log https://example.com'
  ]) it(`does not invent flag semantics: ${command}`, () => assert.equal(hitId(command), null))
})

describe('PowerShell read-only HOME assignment', () => {
  for (const command of [
    '$home = "C:\\workspace\\fakehome"',
    '$HOME="C:\\workspace\\fakehome"',
    '$home += "\\fakehome"',
    '$home = "C:\\workspace\\fakehome"; Remove-Item $home -Recurse -Force'
  ]) it(command, () => assert.equal(hitId(command, pwsh), 'powershell-readonly-home-assignment'))

  for (const command of [
    '$fakehome = "C:\\workspace\\fakehome"; Remove-Item $fakehome -Recurse -Force',
    "$ErrorActionPreference = 'Stop'",
    "Write-Output '$home = fake'",
    '# $home = fake',
    "Remove-Item '$HOME' -Recurse",
    'Remove-Item $HOME'
  ]) it(`allows unrelated or non-assignment use: ${command}`, () => assert.equal(hitId(command, pwsh), null))

  it('does not apply PowerShell variable semantics to other shell tools', () => {
    assert.equal(hitId('$home = "C:\\workspace\\fakehome"', bash), null)
  })
})

describe('nul-output: PowerShell static filename parameters', () => {
  for (const command of [
    'Invoke-WebRequest https://example.com -OutFile NUL',
    'invoke-webrequest https://example.com -outfile "./nul.txt"',
    "Invoke-RestMethod https://example.com -OutFile '.\\NUL'",
    'Invoke-RestMethod -OutFile:NUL -Uri https://example.com',
    "'text' | Out-File -FilePath NUL",
    "'text' | Out-File -LiteralPath './NUL.txt'",
    "'text' | Out-File -Path NUL",
    'Out-File -Append -FilePath:NUL',
    'Set-Content -Path NUL -Value text',
    'Set-Content -LiteralPath ".\\NUL.txt" -Value text',
    'Set-Content -Value text -Path NUL',
    'Add-Content -Path ./nul -Value text',
    'Add-Content -LiteralPath "NUL. " -Value text',
    "& 'C:\\tools\\curl.exe' -o NUL https://example.com",
    'curl.exe -o NUL https://example.com',
    'curl -o NUL https://example.com',
    'Invoke-WebRequest https://example.com `\n -OutFile NUL'
  ]) it(command, () => assert.equal(hitId(command, pwsh), 'nul-output'))

  for (const command of [
    'Invoke-WebRequest https://example.com -OutFile result.json',
    "'text' | Out-File -FilePath console.log",
    'Set-Content -Path nulls.txt -Value NUL',
    'Set-Content -Path COM10 -Value text',
    'Add-Content -LiteralPath LPT10 -Value text',
    "Set-Content -Value '-Path' NUL",
    "Invoke-WebRequest -Body '-OutFile' NUL",
    'Write-Output "Out-File -FilePath NUL"',
    "'Invoke-WebRequest -OutFile NUL'",
    "'curl' -o NUL",
    '# Invoke-WebRequest -OutFile NUL',
    '<# Set-Content -Path NUL #> Write-Output okay',
    'Invoke-WebRequest https://example.com; Write-Output -OutFile NUL',
    "Write-Output @'\nSet-Content -Path NUL\n'@",
    '$script = { Set-Content -Path NUL }',
    'Set-Content -Path $target -Value text'
  ]) it(`allows non-output/static-data case: ${command}`, () => assert.equal(hitId(command, pwsh), null))
})

describe('NUL-only scope leaves other reserved device names alone', () => {
  for (const name of ['CON', 'AUX', 'PRN', 'COM1', 'LPT9', 'COM².log', 'LPT³', 'CONIN$', 'CONOUT$']) {
    it(`does not intercept ${name}`, () => {
      assert.equal(hitId(`curl -o ./${name} https://example.com`, bash), null)
      assert.equal(hitId(`wget -O ${name} https://example.com`, bash), null)
      assert.equal(hitId(`Set-Content -Path ${name} -Value text`, pwsh), null)
      assert.equal(hitId(`echo text >${name}`, bash), null)
    })
  }
})

describe('shell-aware redirection', () => {
  for (const toolName of ['bash', 'ops_bash', 'ops-bash', 'functions.ops_bash', 'mcp__tools__bash', 'pwsh', 'powershell', 'ops_pwsh', 'ops-pwsh', 'pwsh.exe']) {
    it(`blocks reserved output for ${toolName}`, () => assert.equal(hitId('echo text >nul', { ...win, toolName }), 'nul-output'))
  }
  for (const command of [
    'echo text 2>NUL', 'echo text >> ./nul.txt', 'echo text &>NUL',
    'echo text 2>>"./nul.log"', '>NUL echo text', 'echo text >out 2>nul'
  ]) it(command, () => assert.equal(hitId(command, bash), 'nul-output'))

  for (const [command, options] of [
    ['curl https://example.com > /dev/null', bash],
    ['curl https://example.com > /dev/null', { ...win, toolName: 'ops_bash' }],
    ['echo text > $null', pwsh],
    ['echo text *> $null', pwsh],
    ['echo text 2>$null', pwsh],
    ['echo text > NUL', cmd],
    ['echo sample; curl -o NUL', cmd],
    ['echo text >NUL', win],
    ['echo text >nul', linux],
    ['echo text > nulls.txt', bash],
    ['echo text > console.log', bash],
    ['echo text > COM10', bash],
    ['echo text 2>&1', bash],
    ["echo '>nul'", bash],
    ['echo text # >nul', bash],
    ['echo text > "$target"', bash]
  ]) it(`allows ${options.toolName ?? 'unknown'}: ${command}`, () => assert.equal(hitId(command, options), null))
})

describe('lexer boundaries and conservative omissions', () => {
  for (const command of [
    "echo 'curl -o nul'",
    'printf "%s" "wget -O NUL"',
    '# curl -o NUL https://example.com',
    'echo okay # curl -o NUL',
    'curl https://example.com; echo -o NUL',
    'curl https://example.com && echo --output=NUL',
    'curl https://example.com | echo -o nul',
    'curl https://example.com\necho -o NUL',
    "curl -H 'X-Demo: curl -o nul' -o page.html https://example.com",
    "curl -H '-o' NUL https://example.com",
    "curl --header '--output' NUL https://example.com",
    "curl -d '-o' NUL https://example.com",
    "wget --header '-O' NUL https://example.com",
    'curl -- -o NUL',
    'wget -- -O NUL',
    'curl -s -o page.html https://example.com',
    'curl -o nulls.txt https://example.com',
    'curl -o COM10 https://example.com',
    'curl -o console.log https://example.com',
    'curl -o "./NUL suffix.txt" https://example.com',
    'curl -o CONOUT$.txt https://example.com',
    'npm run build -o /dev/null',
    'mycurl -o NUL',
    'curlish --output NUL',
    "bash -c 'curl -o NUL'",
    "eval 'curl -o NUL'",
    "echo $(printf 'curl -o NUL')",
    'echo "$(curl -o NUL https://example.com)"',
    'echo "$(printf \'"; curl -o NUL; "\')"',
    'echo $(printf "%s" "curl -o NUL")',
    'echo `printf "curl -o NUL"`',
    "curl -Q '-o' NUL https://example.com",
    'cat <<EOF\ncurl -o NUL\nEOF',
    "script='curl -o NUL'",
    'curl -o "$target" https://example.com',
    'curl --unsupported-option -o NUL',
    'curl -o "NUL',
    'echo rm -rf /',
    '# format C:',
    "printf '%s' 'dd of=/dev/sda'",
    'echo Format-Volume -DriveLetter D'
  ]) it(command, () => assert.equal(hitId(command, bash), null))

  for (const command of [
    'curl -o NUL https://example.com <<EOF\npayload\nEOF',
    'wget -O NUL https://example.com <<EOF\npayload\nEOF',
    'curl -o NUL https://example.com <<< payload',
    'echo text >NUL <<EOF\npayload\nEOF',
    'rm -rf / <<EOF\npayload\nEOF'
  ]) it(`checks the command before here-document data: ${command}`, () => assert.equal(hitId(command, bash), command.startsWith('rm -rf') ? 'rm-recursive-root' : 'nul-output'))

  it('keeps PowerShell here-string contents opaque without losing preceding output parameters', () => {
    assert.equal(hitId("Set-Content -Path NUL -Value @'\npayload\n'@", pwsh), 'nul-output')
    assert.equal(hitId("Write-Output @'\ncurl -o NUL\n'@", pwsh), null)
    assert.equal(hitId('cat <<< "curl -o NUL"', bash), null)
  })

  it('handles shell line continuation without treating quoted semicolons as separators', () => {
    assert.equal(hitId('curl -s \\\n -o "./NUL" https://example.com', bash), 'nul-output')
    assert.equal(hitId("echo 'safe; curl -o NUL'; curl -o ./nul https://example.com", bash), 'nul-output')
  })
  it('keeps Windows-only output checks off on other platforms', () => {
    assert.equal(hitId('curl -o /dev/null https://example.com', linux), null)
    assert.equal(hitId('curl -o NUL https://example.com', linux), null)
  })
})

describe('destructive deletion', () => {
  for (const command of [
    'rm -rf /', 'sudo rm -rf /*', 'rm -fr ~', 'rm -rf /e/', 'rm -rf /c/*',
    'rm -rf C:/', 'rm -rf /usr', 'rm -f -r /', 'rm --recursive /',
    'rm --recursive --force "/"', "rm -rf 'C:/'", 'rm -Rf -- "/"',
    'rm ./dist --recursive /', 'rm -rf $HOME', 'rm -rf "/Program Files"'
  ]) it(command, () => assert.equal(hitId(command), 'rm-recursive-root'))

  for (const command of [
    'rm -rf ./dist', 'rm -rf /e/MyProject/build', 'rm -rf node_modules',
    'rm -f package.json', 'rm -rf ./dist; echo /', 'rm -f /; echo -r',
    "echo 'rm --recursive /'", '# rm -f -r /', 'rm -- -r /',
    'rm -rf "$target"', 'rm -rf --recursive-backup'
  ]) it(`keeps project/data command: ${command}`, () => assert.equal(hitId(command), null))

  it('catches del/rd against a drive root only in that command', () => {
    assert.equal(hitId('del /s /q C:\\'), 'win-delete-drive-root')
    assert.equal(hitId('rd /s /q D:/'), 'win-delete-drive-root')
    assert.equal(hitId('rd /s /q "D:\\"'), 'win-delete-drive-root')
    assert.equal(hitId('rd /s /q .\\build'), null)
    assert.equal(hitId('del /q .\\dist\\*'), null)
    assert.equal(hitId('rd ./build; echo /s /q C:/'), null)
  })
})

describe('disk-level commands', () => {
  for (const [command, id] of [
    ['format C:', 'format-volume'], ['format /q /fs:NTFS D:', 'format-volume'],
    ['mkdir -p out && format D:', 'format-volume'],
    ['mkfs.ext4 /dev/sdb1', 'disk-layout-tool'], ['diskpart /s script.txt', 'disk-layout-tool'],
    ['wipefs -a /dev/nvme0n1', 'disk-layout-tool'],
    ['dd if=/dev/zero of=/dev/sda bs=1M', 'dd-raw-device'],
    ['dd of="/dev/nvme0n1" if=image.bin', 'dd-raw-device'],
    ['dd if=image.bin of=/dev/disk/by-id/ata-disk', 'dd-raw-device'],
    ['dd if=image.bin of=/dev/rdisk2', 'dd-raw-device'],
    ["dd 'of=/dev/mmcblk0' if=image.bin", 'dd-raw-device'],
    ['cat payload > /dev/sdb', 'raw-device-overwrite'],
    ['cat payload >"/dev/sda"', 'raw-device-overwrite'],
    ['tee /dev/mapper/main < payload', 'raw-device-overwrite']
  ]) it(command, () => assert.equal(hitId(command), id))

  for (const command of [
    'dd if=/dev/zero of=./image.bin bs=1M', 'dd if=/dev/zero of=/dev/null',
    'dd if=sample.bin of=/dev/zero', 'dd if=sample.bin of=/dev/tty',
    'dd if=sample.bin; echo of=/dev/sda', 'echo dd of=/dev/sda',
    'cat payload > /dev/null', 'cat payload > /dev/sda-backup',
    'echo "cat payload > /dev/sda"', 'printf diskpart',
    'format ./output.txt', 'echo format C:'
  ]) it(`allows ordinary target/data: ${command}`, () => assert.equal(hitId(command), null))

  it('catches the PowerShell equivalents and quoted roots', () => {
    assert.equal(hitId('Format-Volume -DriveLetter D', pwsh), 'powershell-disk-write')
    assert.equal(hitId('Clear-Disk -Number 1 -RemoveData', pwsh), 'powershell-disk-write')
    assert.equal(hitId('Remove-Item -Recurse -Force C:\\', pwsh), 'powershell-root-delete')
    assert.equal(hitId('Remove-Item -Recurse -Force "C:\\"', pwsh), 'powershell-root-delete')
    assert.equal(hitId('Remove-Item -Recurse -Force $HOME', pwsh), 'powershell-root-delete')
    assert.equal(hitId('Remove-Item $home -Force -Recurse', pwsh), 'powershell-root-delete')
    assert.equal(hitId('Remove-Item -Recurse $target', pwsh), null)
    assert.equal(hitId('Remove-Item -Recurse -Force $env:SystemDrive\\Windows', pwsh), 'powershell-root-delete')
    assert.equal(hitId('Remove-Item -Recurse .\\tmp', pwsh), null)
    assert.equal(hitId('Remove-Item notes.txt', pwsh), null)
    assert.equal(hitId('Remove-Item -Recurse .\\tmp; Write-Output C:\\', pwsh), null)
  })
})

describe('evaluateCommand API compatibility', () => {
  it('ignores empty input and unrelated commands', () => {
    for (const command of ['', '   ', undefined, null, 'ls -la']) assert.equal(evaluateCommand(command), null)
  })
  it('honours disabled rules', () => {
    assert.equal(evaluateCommand('rm -rf /', { ...win, disabled: ['rm-recursive-root'] }), null)
    assert.equal(evaluateCommand('echo text >NUL', { ...bash, disabled: ['nul-output'] }), null)
  })
  it('keeps rule ids/order stable', () => {
    assert.equal(evaluateCommand('rm -rf /', win).id, PREDEFINED_RULES[1].id)
    assert.deepEqual(PREDEFINED_RULE_IDS, [
      'nul-output', 'rm-recursive-root', 'win-delete-drive-root', 'format-volume',
      'disk-layout-tool', 'dd-raw-device', 'raw-device-overwrite', 'powershell-disk-write',
      'powershell-readonly-home-assignment', 'powershell-root-delete'
    ])
    assert.equal(hitId('rm -rf /; curl -o NUL', win), 'nul-output')
  })
  it('preserves custom regex matching on original text', () => {
    const custom = compileCustomRule({ id: 'no-prod-sql', pattern: 'drop\\s+database', title: '禁止删库', reason: '测试规则', fix: '别这么干' })
    assert.equal(evaluateCommand('psql -c "drop database prod"', { ...win, rules: [...PREDEFINED_RULES, custom] }).id, 'no-prod-sql')
  })
  it('supports legacy one-argument rule predicates and optional context', () => {
    const legacy = { id: 'legacy', when: (command) => command === 'okay' }
    assert.equal(evaluateCommand('okay', { ...win, rules: [legacy] }), legacy)
    const contextual = { id: 'context', when: (_, context) => context.shell === 'bash' }
    assert.equal(evaluateCommand('okay', { ...bash, rules: [contextual] }), contextual)
  })
  it('rejects invalid custom rules and strips stateful regex flags', () => {
    assert.throws(() => compileCustomRule({ id: 'x' }), TypeError)
    assert.throws(() => compileCustomRule(null), TypeError)
    const custom = compileCustomRule({ pattern: 'unsafe', flags: 'igy' })
    assert.equal(evaluateCommand('unsafe', { ...win, rules: [custom] }), custom)
    assert.equal(evaluateCommand('unsafe', { ...win, rules: [custom] }), custom)
  })
})

describe('Windows-only public API', () => {
  for (const platform of ['linux', 'darwin', 'freebsd', 'aix', 'unknown']) {
    it(`skips every built-in rule on ${platform}`, () => {
      for (const command of [
        'curl -o NUL https://example.com', 'rm -rf /', 'del /s /q C:/',
        'format C:', 'diskpart', 'dd of=/dev/sda', 'cat payload > /dev/sdb',
        'Format-Volume -DriveLetter C', 'Remove-Item -Recurse C:/'
      ]) assert.equal(hitId(command, { platform, toolName: 'bash' }), null)
    })
    it(`skips custom regexes and predicates on ${platform}`, () => {
      const regex = compileCustomRule({ pattern: 'unsafe' })
      const predicate = { id: 'must-not-run', when: () => assert.fail('non-Windows predicate ran') }
      assert.equal(evaluateCommand('unsafe', { platform, rules: [regex] }), null)
      assert.equal(evaluateCommand('unsafe', { platform, rules: [predicate] }), null)
    })
  }
  it('defaults to the host platform', () => {
    assert.equal(hitId('rm -rf /', {}), process.platform === 'win32' ? 'rm-recursive-root' : null)
  })
})

describe('isSystemTarget', () => {
  it('classifies roots, homes and system directories', () => {
    for (const target of ['/', '/*', '~', '$HOME', 'C:', 'C:/', 'D:\\', '/c', '/e/', '/usr', '/Windows', '"/"', "'C:/'"]) assert.equal(isSystemTarget(target), true, target)
    for (const target of ['./', '../', '/e/MyProject', 'dist', 'node_modules', '/tmp/work']) assert.equal(isSystemTarget(target), false, target)
  })
})

describe('describeHit', () => {
  it('renders a model-facing message with shell-specific safe rewrites', () => {
    const rule = evaluateCommand('curl -s -o /dev/null https://example.com', win)
    const text = describeHit(rule, 'curl -s -o /dev/null https://example.com')
    assert.match(text, /\[dsh-nul-guard\] 已拦截/)
    assert.match(text, /规则：nul-output/)
    assert.match(text, /建议：.*> \/dev\/null/)
    assert.match(text, /\$null/)
  })
  it('truncates long commands', () => {
    const rule = evaluateCommand('rm -rf /', win)
    assert.ok(describeHit(rule, 'rm -rf / ' + 'x'.repeat(400), 50).length < 400)
  })
})
