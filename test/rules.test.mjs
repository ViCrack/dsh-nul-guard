import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  PREDEFINED_RULES,
  compileCustomRule,
  describeHit,
  evaluateCommand,
  isSystemTarget
} from '../src/rules.js'

const win = { platform: 'win32' }
const linux = { platform: 'linux' }

const hitId = (command, options = win) => {
  const rule = evaluateCommand(command, options)
  return rule === null ? null : rule.id
}

describe('nul-output', () => {
  it('catches the three spellings that land a real nul file on Windows', () => {
    assert.equal(hitId('curl -s -o /dev/null https://example.com'), 'nul-output')
    assert.equal(hitId('curl -s -o nul https://example.com'), 'nul-output')
    assert.equal(hitId('curl -s -o NUL https://example.com'), 'nul-output')
    assert.equal(hitId('curl -s --output=/dev/null https://example.com'), 'nul-output')
    assert.equal(hitId('curl -s -o/dev/null https://example.com'), 'nul-output')
    assert.equal(hitId('wget -q -o nul https://example.com'), 'nul-output')
  })

  it('leaves real files, shell redirection, and non-Windows alone', () => {
    assert.equal(hitId('curl -s -o page.html https://example.com'), null)
    assert.equal(hitId('curl -s https://example.com > /dev/null'), null)
    assert.equal(hitId('curl -s -o /dev/null https://example.com', linux), null)
    assert.equal(hitId('npm run build -o /dev/null'), null)
  })
})

describe('destructive deletion', () => {
  it('catches recursive deletes of roots and system directories', () => {
    assert.equal(hitId('rm -rf /'), 'rm-recursive-root')
    assert.equal(hitId('sudo rm -rf /*'), 'rm-recursive-root')
    assert.equal(hitId('rm -fr ~'), 'rm-recursive-root')
    assert.equal(hitId('rm -rf /e/'), 'rm-recursive-root')
    assert.equal(hitId('rm -rf /c/*'), 'rm-recursive-root')
    assert.equal(hitId('rm -rf C:/'), 'rm-recursive-root')
    assert.equal(hitId('rm -rf /usr'), 'rm-recursive-root')
  })

  it('keeps project-scoped deletes working', () => {
    assert.equal(hitId('rm -rf ./dist'), null)
    assert.equal(hitId('rm -rf /e/MyProject/build'), null)
    assert.equal(hitId('rm -rf node_modules'), null)
    assert.equal(hitId('rm -f package.json'), null)
  })

  it('catches del/rd against a drive root', () => {
    assert.equal(hitId('del /s /q C:\\'), 'win-delete-drive-root')
    assert.equal(hitId('rd /s /q D:/'), 'win-delete-drive-root')
    assert.equal(hitId('rd /s /q .\\build'), null)
    assert.equal(hitId('del /q .\\dist\\*'), null)
  })
})

describe('disk-level commands', () => {
  it('catches format, partition tools, and raw device writes', () => {
    assert.equal(hitId('format C:'), 'format-volume')
    assert.equal(hitId('format /q /fs:NTFS D:'), 'format-volume')
    assert.equal(hitId('mkdir -p out && format D:'), 'format-volume')
    assert.equal(hitId('mkfs.ext4 /dev/sdb1'), 'disk-layout-tool')
    assert.equal(hitId('diskpart /s script.txt'), 'disk-layout-tool')
    assert.equal(hitId('wipefs -a /dev/nvme0n1'), 'disk-layout-tool')
    assert.equal(hitId('dd if=/dev/zero of=/dev/sda bs=1M'), 'dd-raw-device')
    assert.equal(hitId('dd if=/dev/zero of=./image.bin bs=1M'), null)
    assert.equal(hitId('cat payload > /dev/sdb'), 'raw-device-overwrite')
  })

  it('catches the PowerShell equivalents', () => {
    assert.equal(hitId('Format-Volume -DriveLetter D'), 'powershell-disk-write')
    assert.equal(hitId('Clear-Disk -Number 1 -RemoveData'), 'powershell-disk-write')
    assert.equal(hitId('Remove-Item -Recurse -Force C:\\'), 'powershell-root-delete')
    assert.equal(hitId('Remove-Item -Recurse -Force $env:SystemDrive\\Windows'), 'powershell-root-delete')
    assert.equal(hitId('Remove-Item -Recurse .\\tmp'), null)
    assert.equal(hitId('Remove-Item notes.txt'), null)
  })
})

describe('evaluateCommand', () => {
  it('ignores empty input and unknown tools', () => {
    assert.equal(evaluateCommand(''), null)
    assert.equal(evaluateCommand('   '), null)
    assert.equal(evaluateCommand(undefined), null)
    assert.equal(evaluateCommand('ls -la'), null)
  })

  it('honours disabledRules', () => {
    const rule = evaluateCommand('rm -rf /', { ...win, disabled: ['rm-recursive-root'] })
    assert.equal(rule, null)
  })

  it('orders hits by table order', () => {
    assert.equal(evaluateCommand('rm -rf /').id, PREDEFINED_RULES[1].id)
  })

  it('accepts compiled custom rules', () => {
    const custom = compileCustomRule({
      id: 'no-prod-sql',
      pattern: 'drop\\s+database',
      title: '禁止删库',
      reason: '测试规则',
      fix: '别这么干'
    })
    const rule = evaluateCommand('psql -c "drop database prod"', {
      ...win,
      rules: [...PREDEFINED_RULES, custom]
    })
    assert.equal(rule.id, 'no-prod-sql')
  })

  it('rejects custom rules without a pattern', () => {
    assert.throws(() => compileCustomRule({ id: 'x' }), TypeError)
    assert.throws(() => compileCustomRule(null), TypeError)
  })
})

describe('isSystemTarget', () => {
  it('classifies roots, homes and system directories', () => {
    for (const target of ['/', '/*', '~', '$HOME', 'C:', 'C:/', 'D:\\', '/c', '/e/', '/usr', '/Windows']) {
      assert.equal(isSystemTarget(target), true, target)
    }
    for (const target of ['./', '../', '/e/MyProject', 'dist', 'node_modules', '/tmp/work']) {
      assert.equal(isSystemTarget(target), false, target)
    }
  })
})

describe('describeHit', () => {
  it('renders a model-facing message with the safe rewrite', () => {
    const rule = evaluateCommand('curl -s -o /dev/null https://example.com', win)
    const text = describeHit(rule, 'curl -s -o /dev/null https://example.com')
    assert.match(text, /\[nul-guard\] 已拦截/)
    assert.match(text, /规则：nul-output/)
    assert.match(text, /建议：.*> \/dev\/null/)
  })

  it('truncates long commands', () => {
    const rule = evaluateCommand('rm -rf /', win)
    const text = describeHit(rule, 'rm -rf / ' + 'x'.repeat(400), 50)
    assert.ok(text.length < 400)
  })
})
