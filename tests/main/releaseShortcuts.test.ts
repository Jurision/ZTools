import { expect, it } from 'vitest'
import { mkdtemp, writeFile, rm, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

it.skipIf(process.platform !== 'win32')(
  'updates managed links before startup and retains reversible originals without touching unrelated targets',
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ztools-release-links-'))
    try {
      const script = path.join(root, 'fixture.ps1')
      await writeFile(
        script,
        `param([string]$Root,[string]$Helper)
$ErrorActionPreference='Stop'
. $Helper
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$shell=New-Object -ComObject WScript.Shell
$original=Join-Path $Root 'official/ZTools.exe'
$release=Join-Path $Root 'releases/new/ZTools.exe'
$old=Join-Path $Root 'releases/old/ZTools.exe'
$other=Join-Path $Root 'releases-other/ZTools.exe'
$backup=Join-Path $Root 'backup'
New-Item -ItemType Directory -Path $backup | Out-Null
$links=@()
foreach($entry in @(@{name='official';target=$original},@{name='old';target=$old},@{name='other';target=$other})) {
 New-Item -ItemType Directory -Force -Path (Split-Path $entry.target) | Out-Null
 New-Item -ItemType File -Path $entry.target | Out-Null
 $link=Join-Path $Root ($entry.name+'.lnk'); $s=$shell.CreateShortcut($link); $s.TargetPath=$entry.target; $s.Arguments='--fixture'; $s.Save(); $links+=$link
}
New-Item -ItemType Directory -Force -Path (Split-Path $release) | Out-Null
New-Item -ItemType File -Path $release | Out-Null
$short=(New-Object -ComObject Scripting.FileSystemObject).GetFolder($Root).ShortPath
$nonexistent = 'releases/retired/ZTools.exe'
$updated=@(Set-ReleaseShortcuts -Links $links -ReleaseExe $release -ReleasesRoot (Join-Path $short 'releases') -OriginalExe $original -BackupDirectory $backup)
if ([ZToolsLink]::Canonical((Join-Path $short $nonexistent)) -ne [ZToolsLink]::Canonical((Join-Path $Root $nonexistent))) { throw 'Unresolved short path prefix' }
@{updated=$updated.Count;targets=@($links|ForEach-Object{$shell.CreateShortcut($_).TargetPath});arguments=@($links|ForEach-Object{$shell.CreateShortcut($_).Arguments});backupTargets=@(Get-ChildItem -LiteralPath $backup -Filter '*.lnk'|ForEach-Object{$shell.CreateShortcut($_.FullName).TargetPath});expected=$release;other=$other;old=$old;original=$original}|ConvertTo-Json -Compress
`
      )
      const { stdout } = await promisify(execFile)(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          script,
          root,
          path.resolve('scripts/local/release-shortcuts.ps1')
        ],
        { windowsHide: true, timeout: 10000 }
      )
      const result = JSON.parse(stdout.replace(/^\uFEFF/, ''))
      expect(result.updated).toBe(2)
      const base = await realpath(root)
      const expected = path.join(base, 'releases', 'new', 'ZTools.exe')
      expect(await Promise.all(result.targets.map((file: string) => realpath(file)))).toEqual([
        expected,
        expected,
        path.join(base, 'releases-other', 'ZTools.exe')
      ])
      expect(result.arguments).toEqual(['--fixture', '--fixture', '--fixture'])
      expect(
        (await Promise.all(result.backupTargets.map((file: string) => realpath(file)))).sort()
      ).toEqual(
        [
          path.join(base, 'official', 'ZTools.exe'),
          path.join(base, 'releases', 'old', 'ZTools.exe')
        ].sort()
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform !== 'win32')(
  'keeps a Unicode SendTo entry and its arguments across updates',
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ztools-send-link-'))
    try {
      const script = path.join(root, 'send.ps1')
      await writeFile(
        script,
        `param($Root,$Helper)
$ErrorActionPreference='Stop'
$send=Join-Path $Root '发送到'
New-Item -ItemType Directory -Path $send | Out-Null
foreach($version in '旧版本','新版 😀'){
    $dir=Join-Path $Root $version
    New-Item -ItemType Directory -Path $dir | Out-Null
    $exe=Join-Path $dir 'ZTools.exe'
    New-Item -ItemType File -Path $exe | Out-Null
    & $Helper -Action Install -ReleaseExe $exe -ReleasesRoot $Root -Directory $send
    $all=@(Get-ChildItem -LiteralPath $send)
    if ($all.Count -ne 1 -or $all[0].Name -ne '超级面板.lnk') { throw 'Duplicate or corrupted SendTo' }
    $check=[ZToolsLink]::Read($all[0].FullName)
    if ($check.TargetPath -ne [ZToolsLink]::Canonical($exe) -or $check.Arguments -cne '--ztools-send-to-panel') { throw 'Wrong SendTo destination' }
}
Write-Output 'verified'
`
      )
      const { stdout } = await promisify(execFile)(
        'pwsh',
        [
          '-NoProfile',
          '-NonInteractive',
          '-File',
          script,
          root,
          path.resolve('scripts/local/panel-send-to.ps1')
        ],
        { windowsHide: true, timeout: 20000 }
      )
      expect(stdout.trim()).toBe('verified')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  25000
)
