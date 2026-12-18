param([string[]]$Workspaces=@((Join-Path $PSScriptRoot '..\..\.local-work'),(Join-Path $PSScriptRoot '..\..\..\ZTools-dev\.local-work')),
    [ValidateRange(2,100)][int]$KeepReleases=3,[ValidateRange(1,100)][int]$KeepBackups=5)
$ErrorActionPreference='Stop'
# Read-only inventory. Candidates still require a reference review before deletion.
$roots=@($Workspaces | Where-Object {Test-Path -LiteralPath $_} | ForEach-Object {(Resolve-Path -LiteralPath $_).Path} | Sort-Object -Unique)
$protected=@()
foreach($root in $roots){
    $state=Join-Path $root 'active-release.json'
    if(Test-Path -LiteralPath $state){
        $active=Get-Content -LiteralPath $state -Raw | ConvertFrom-Json
        $protected+=@($active.releaseExe,$active.previousExe,$active.backup)
    }
    $latest=Join-Path $root 'latest-release.txt'
    if(Test-Path -LiteralPath $latest){ $protected+=(Get-Content -LiteralPath $latest -Raw).Trim() }
}
$options=[IO.EnumerationOptions]::new()
$options.AttributesToSkip=[IO.FileAttributes]::ReparsePoint
$options.IgnoreInaccessible=$false
$options.RecurseSubdirectories=$true
foreach($root in $roots){
    foreach($kind in 'releases','backups'){
        $folder=Join-Path $root $kind
        if(!(Test-Path -LiteralPath $folder) -or (Get-Item -LiteralPath $folder).LinkType){continue}
        $keep=if($kind -eq 'releases'){$KeepReleases}else{$KeepBackups}
        $rank=0
        foreach($dir in (Get-ChildItem -LiteralPath $folder -Directory | Sort-Object Name -Descending)){
            $reason='review'
            if($dir.LinkType -or $dir.Name -notmatch '^\d{8}-\d{6}$'){$reason='special'}
            elseif((++$rank) -le $keep){$reason='recent'}
            foreach($item in $protected){
                if($item -and ($item -eq $dir.FullName -or $item.StartsWith($dir.FullName+'\',[StringComparison]::OrdinalIgnoreCase))){$reason='referenced'}
            }
            $bytes=0L
            if(!$dir.LinkType){
                foreach($file in $dir.EnumerateFiles('*',$options)){ $bytes+=$file.Length }
            }
            [pscustomobject]@{Folder=$dir.FullName;Kind=$kind;Reason=$reason;Bytes=$bytes}
        }
    }
}
