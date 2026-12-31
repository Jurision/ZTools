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

# Only retiredExecutables is an alias list, never a launch or rollback target.
# Preserve every other field including unknown future recovery metadata.
function Get-SnapshotReferences([string]$FileName,[string]$Content) {
    if($FileName -ne 'active-release.json' -or !$Content){return $Content}
    try {
        $state=ConvertFrom-Json -InputObject $Content -AsHashtable -ErrorAction Stop
        if($state -isnot [Collections.IDictionary] -or !$state.releaseExe -or
            $state.retiredExecutables -isnot [array]){return $Content}
        foreach($path in $state.retiredExecutables){
            if($path -isnot [string] -or $path -notmatch '(?i)\\releases\\\d{8}-\d{6}\\win-unpacked\\ZTools\.exe$'){return $Content}
        }
        $state.Remove('retiredExecutables')
        return ($state|ConvertTo-Json -Compress -Depth 50)
    }catch{return $Content}
}

# Resolve only a direct child of a separately verified project root. Unknown paths
# and all indirect or relative references continue to protect both workspaces.
function Get-LinkedRelease([string]$File,[string[]]$Roots) {
    if($File -notmatch '^(?<root>[a-z]:\\.+?)\\\.local-work\\releases\\(?<stamp>\d{8}-\d{6})\\win-unpacked\\ZTools\.exe$'){return}
    $root=$Matches.root
    $stamp=$Matches.stamp
    try{
        $project=Get-Item -LiteralPath $root -Force -ErrorAction Stop
        if($project.LinkType){$project=$project.ResolveLinkTarget($true)}
        $workspace=Join-Path $project.FullName '.local-work'
        if($workspace -notin $Roots){return}
        $cursor=$project.FullName
        foreach($part in '.local-work','releases',$stamp,'win-unpacked','ZTools.exe'){
            $cursor=Join-Path $cursor $part
            if((Get-Item -LiteralPath $cursor -Force -ErrorAction Stop).Attributes -band [IO.FileAttributes]::ReparsePoint){return}
        }
        return (Join-Path $workspace "releases\$stamp")
    }catch{return}
}

# Re-read every listed file and reject additions, missing files and altered payloads.
function Test-ReleaseContent([string]$Folder) {
    $manifest=Join-Path $Folder 'manifest.json'
    $expected=@{}
    foreach($entry in (Get-Content -LiteralPath $manifest -Raw|ConvertFrom-Json)){
        if(!$entry.path -or $expected.ContainsKey($entry.path) -or $entry.sha256 -notmatch '^[0-9a-f]{64}$'){return $false}
        $expected[$entry.path]=$entry.sha256
    }
    if(!$expected.ContainsKey('win-unpacked\ZTools.exe')){return $false}
    foreach($item in (Get-ChildItem -LiteralPath $Folder -Recurse -Force)){
        if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){return $false}
        if($item.PSIsContainer -or $item.FullName -eq $manifest){continue}
        $name=[IO.Path]::GetRelativePath($Folder,$item.FullName)
        if(!$expected.ContainsKey($name) -or (Get-FileHash -LiteralPath $item.FullName).Hash -ne $expected[$name]){return $false}
        $expected.Remove($name)
    }
    return $expected.Count -eq 0
}
