# Select only stale, standard folders inside this workspace. storage-clean rechecks live
# references, rollback chains, foreign snapshots and the on-disk layout before removal.
function Get-RetentionCandidates($Rows,[string]$Workspace,[datetime]$Now) {
    foreach($row in $Rows){
        if($row.Reason -ne 'review' -or $row.Kind -notin 'releases','backups'){continue}
        $name=Split-Path $row.Folder -Leaf
        if($name -notmatch '^\d{8}-\d{6}$' -or $row.Folder -ne (Join-Path (Join-Path $Workspace $row.Kind) $name)){continue}
        $date=[datetime]::ParseExact($name,'yyyyMMdd-HHmmss',[cultureinfo]::InvariantCulture)
        if($date -lt $Now.AddDays(-7)){$row.Folder}
    }
}
# Optional cold storage is never inferred from a drive letter. Copy only to an existing
# private folder on a fixed disk, verify contents, then let the normal audit run again.
function Copy-VerifiedArchive([string]$Source,[string]$Destination) {
    $dir=Get-Item -LiteralPath $Source
    $to=Get-Item -LiteralPath $Destination
    if(!$to.PSIsContainer -or $to.FullName -notmatch '^[a-z]:\\[^\\]' -or
      [IO.DriveInfo]::new($to.FullName).DriveType -ne 'Fixed' -or
      $to.FullName -match '\\\.local-work(?:\\|$)' -or
      $to.FullName.StartsWith($dir.FullName+'\',[StringComparison]::OrdinalIgnoreCase) -or
      $dir.LinkType -or $dir.Name -notmatch '^\d{8}-\d{6}$' -or $dir.Parent.Name -notin 'backups','releases'){throw 'Unsafe archive root'}
    for($n=$to;$n;$n=$n.Parent){if($n.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Archive junction refused'}}
    $archive=Join-Path $to.FullName ($dir.Parent.Name+'-'+$dir.Name)
    if(Test-Path -LiteralPath $archive){throw 'Archive already exists'}
    $all=@(Get-ChildItem -LiteralPath $dir.FullName -Recurse -Force)
    if(!$all.Count -or @($all|Where-Object {$_.Attributes -band [IO.FileAttributes]::ReparsePoint}).Count){throw 'Archive source incomplete'}
    $null=New-Item -Path $archive -ItemType Directory -ErrorAction Stop
    foreach($entry in $all){
        $target=Join-Path $archive ([IO.Path]::GetRelativePath($dir.FullName,$entry.FullName))
        if($entry.PSIsContainer){$null=[IO.Directory]::CreateDirectory($target);continue}
        $null=[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
        [IO.File]::Copy($entry.FullName,$target,$false)
        if((Get-FileHash -LiteralPath $target).Hash -ne (Get-FileHash -LiteralPath $entry.FullName).Hash){throw 'Archive verification failed'}
    }
    if(@(Get-ChildItem -LiteralPath $dir.FullName -Recurse -Force).Count -ne $all.Count){throw 'Archive source changed'}
}
function Invoke-ReleaseRetention([string]$Workspace,[string]$ArchiveRoot) {
    $rows=@(& "$PSScriptRoot/storage-clean.ps1")
    $targets=@(Get-RetentionCandidates $rows $Workspace (Get-Date))
    if(!$targets.Count){Write-Output 'No safely removable old versions or backups';return}
    if($ArchiveRoot){foreach($target in $targets){Copy-VerifiedArchive $target $ArchiveRoot}}
    & "$PSScriptRoot/storage-clean.ps1" -Approved $targets | Select-Object Kind,Folder
}
