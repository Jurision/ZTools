$ErrorActionPreference='Stop'
. "$PSScriptRoot/recovery.ps1"
if ($IsWindows) {
    & node (Join-Path $PSScriptRoot 'runtime-guard.test.cjs')
    if ($LASTEXITCODE) { throw 'Isolated Windows runtime guard checks failed' }
}
if (!(Test-StartupPhases @('ready') $false)) { throw 'Legacy rollback blocked' }
if (Test-StartupPhases @('ready') $true) { throw 'Blank renderer accepted' }
if (!(Test-StartupPhases @('search-ready','ready') $true)) { throw 'Healthy renderer rejected' }
foreach ($failure in 'main-exception','renderer-gone','exit') {
    $caught=$false
    try { Test-StartupPhases @('ready','search-ready',$failure) $true } catch { $caught=$true }
    if (!$caught) { throw "Startup failure ignored: $failure" }
}
# All mutable targets are isolated fixtures. Never consult the user profile or real startup.
$testRoot=Join-Path ([IO.Path]::GetTempPath()) ('zt-recovery-'+[guid]::NewGuid())
$work=Join-Path $testRoot '.local-work'
$releases=Join-Path $work 'releases'
$backup=Join-Path $work 'backups\20260101-010101'
New-Item -ItemType Directory -Path $backup -Force | Out-Null
try {
    foreach($i in 1..6){
        $bin=Join-Path $releases "20260101-01010$i\win-unpacked"
        New-Item -ItemType Directory -Path $bin -Force | Out-Null
        Set-Content (Join-Path $bin 'ZTools.exe') stub
    }
    $old=Join-Path $releases '20260101-010101\win-unpacked\ZTools.exe'
    $new=Join-Path $bin 'ZTools.exe'
    $twin = Join-Path $testRoot 'legacy\20260101-010101'
    New-Item -ItemType Directory -Path $twin | Out-Null
    @{path='win-unpacked\ZTools.exe';sha256=(Get-FileHash $old).Hash}|ConvertTo-Json|Set-Content (Join-Path $twin 'manifest.json')
    Copy-Item (Join-Path $twin 'manifest.json') (Split-Path (Split-Path $old))
    if ((Get-LocalFallback $twin $releases) -ne $old) {throw 'Invalid migration target'}
    Set-Content $old corrupt
    $caught=$false
    try { Get-LocalFallback $twin $releases } catch { $caught=$true }
    if (!$caught) { throw 'Corrupt migration accepted' }
    Set-Content $old stub
    $previous=@{releaseExe=$old;backup=$backup}
    $previous|ConvertTo-Json|Set-Content (Join-Path $backup 'active-release.json')
    . "$PSScriptRoot/release-shortcuts.ps1"
    $runFile=Join-Path $backup 'run-target.txt'
    $other=Join-Path $releases '20260101-010102\win-unpacked\ZTools.exe'
    Set-Content $runFile ('"'+$old+'"')
    $history=@(Get-PreviousReleaseExecutables $work $new @{releaseExe=$other})
    if ($history.Count -ne 2 -or $old -notin $history -or $other -notin $history){throw 'Lost verified activation'}
    Set-Content $runFile $new
    $history=@(Get-PreviousReleaseExecutables $work $new @{releaseExe=$other})
    if ($history.Count -ne 1 -or $old -in $history){throw 'Unconfirmed historical entry accepted'}
    $history=@(Get-PreviousReleaseExecutables $work $new @{releaseExe=$other;retiredExecutables=@($new,$old,$old,'C:\Other\ZTools.exe')})
    if ($history.Count -ne 2 -or $old -notin $history -or $new -in $history){throw 'Bad rollback history'}
    $link=Join-Path $testRoot 'link.txt'
    Set-Content $link $new
    $copy=Join-Path $backup 'copy.txt'
    Set-Content $copy $old
    @{path=$link;backup=$copy}|ConvertTo-Json|Set-Content (Join-Path $backup 'managed-shortcuts.json')
    $refused=$false
    try { Get-ManagedRelease $releases (Join-Path $testRoot 'other.exe') } catch {$refused=$true}
    if(!$refused){throw 'Accepted foreign executable'}
    function Get-Process { param($Name,$Id,$ErrorAction) if($Id){return $null} }
    $failed=$false
    try { Wait-ManagedReady 128 $new $link 0 $true }catch{$failed=$true}
    if(!$failed){throw 'Missing host accepted'}
    function Get-ItemPropertyValue {param($LiteralPath,$Name) return $new}
    function Set-ItemProperty {param($LiteralPath,$Name,$Value) $script:restored=$Value}
    # Load the real recovery block with simulated SendTo and detached starter scripts.
    Copy-Item "$PSScriptRoot/recovery.ps1" $testRoot
    Set-Content (Join-Path $testRoot 'panel-send-to.ps1') 'param($Action,$ReleaseExe,$ReleasesRoot) Set-Content (Join-Path $PSScriptRoot "send.txt") $ReleaseExe'
    Set-Content (Join-Path $testRoot 'start-release-process.ps1') 'param($Executable) Set-Content (Join-Path $PSScriptRoot "started.txt") $Executable; 12'
    . (Join-Path $testRoot 'recovery.ps1')
    function Wait-ManagedReady {param($HostId,$Executable,$Log,$Since,$RequireReady) if($Executable -ne $old){throw 'Incorrect restart'}}
    Set-Content $runFile ('"'+$old+'" --ztools-quiet-login')
    Restore-ManagedRelease $previous $testRoot $releases $new 'fake' $backup $true
    if($script:restored -ne ('"'+$old+'" --ztools-quiet-login') -or (Get-Content $link) -ne $old -or
       (Get-Content (Join-Path $testRoot 'send.txt')) -ne $old -or (Get-Content (Join-Path $testRoot 'started.txt')) -ne $old){throw 'Rollback failed'}
    $report=@(& "$PSScriptRoot/storage-preview.ps1" -Workspaces @($work))
    if($report.Count -ne 7 -or @($report|Where-Object Reason -eq 'review').Count -ne 2 -or
       !(Test-Path $old) -or !(Test-Path $new)){throw 'Bad preview'}
    . "$PSScriptRoot/storage-maintain.ps1"
    $metadata=@{releaseExe=$new;previousExe=$old;backup=$backup;retiredExecutables=@('D:\mock\releases\20240101-121212\win-unpacked\ZTools.exe')}|ConvertTo-Json
    $refs=Get-SnapshotReferences 'active-release.json' $metadata
    $state=$refs|ConvertFrom-Json
    if($refs -match '121212' -or $state.previousExe -ne $old -or $state.releaseExe -ne $new -or $state.backup -ne $backup){throw 'Incomplete recovery metadata'}
    if((Get-SnapshotReferences 'unknown.json' $metadata) -ne $metadata){throw 'Foreign snapshot ignored'}
    $broken=$metadata.Replace('ZTools.exe','other.exe')
    if((Get-SnapshotReferences 'active-release.json' $broken) -ne $broken){throw 'Unknown retired target'}
    $proj=Join-Path $testRoot 'fixture'
    $ws=Join-Path $proj '.local-work'
    $dup=Join-Path $ws 'releases\20240101-121212'
    $exe=Join-Path $dup 'win-unpacked\ZTools.exe'
    $null=New-Item -ItemType Directory -Path (Split-Path $exe) -Force
    Set-Content -LiteralPath $exe -Value 'mock'
    if($IsWindows -and ((Get-LinkedRelease $exe @($ws)) -ne $dup -or (Get-LinkedRelease $exe @($work)))){throw 'Cross-workspace shortcut mismatch'}
    @{path='win-unpacked\ZTools.exe';sha256=(Get-FileHash $exe).Hash}|ConvertTo-Json|Set-Content (Join-Path $dup 'manifest.json')
    if($IsWindows -and !(Test-ReleaseContent $dup)){throw 'Valid manifest rejected'}
    Add-Content -LiteralPath $exe -Value 'changed'
    if(Test-ReleaseContent $dup){throw 'Modified release passed'}
    $oldFolder=Join-Path $work 'backups/20240101-000000'
    $rows=@(
        @{Reason='review';Kind='backups';Folder=$oldFolder}
        @{Reason='reference';Kind='releases';Folder=(Join-Path $work 'releases/20240102-000000')}
        @{Reason='review';Kind='backups';Folder=(Join-Path $testRoot 'backups/20240101-000000')}
        @{Reason='review';Kind='releases';Folder=(Join-Path $work 'releases/20240130-000000')}
    )
    $eligible=@(Get-RetentionCandidates $rows $work ([datetime]'2024-02-01'))
    if($eligible.Count -ne 1 -or $eligible[0] -ne $oldFolder){throw 'Retention scope regression'}
    $cold=Join-Path $testRoot 'archive'
    $synthetic=Join-Path $testRoot 'demo\backups\20240101-000000'
    $null=New-Item -ItemType Directory -Path $cold,(Join-Path $synthetic 'profile') -Force
    Set-Content -LiteralPath (Join-Path $synthetic 'profile\sample.txt') -Value 'sample'
    Copy-VerifiedArchive $synthetic $cold
    if((Get-Content (Join-Path $cold 'backups-20240101-000000\profile\sample.txt')) -ne 'sample'){throw 'archive missing'}
    $refused=$false
    try{Copy-VerifiedArchive $synthetic $cold}catch{$refused=$true}
    if(!$refused -or !(Test-Path $synthetic)){throw 'archive overwrite'}
    Write-Output 'Recovery, launcher redirection and read-only retention checks passed'
} finally {
    $resolved=(Resolve-Path -LiteralPath $testRoot).Path
    if((Split-Path $resolved) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and (Split-Path $resolved -Leaf) -match '^zt-recovery-[a-f0-9-]{36}$'){
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
