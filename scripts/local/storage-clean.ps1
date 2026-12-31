param([string[]]$Approved=@())
# Only absolute paths returned by a prior preview may be removed. Always audit again.
$ErrorActionPreference='Stop'
. "$PSScriptRoot/storage-maintain.ps1"
$roots=@('..\..\.local-work','..\..\..\ZTools-dev\.local-work')|ForEach-Object {
    $folder=Get-Item -LiteralPath (Join-Path $PSScriptRoot $_)
    if($folder.LinkType -or $folder.Parent.LinkType){throw 'Workspace junction refused'}
    $folder.FullName
}
$inventory=@(& "$PSScriptRoot/storage-preview.ps1" -Workspaces $roots)
$refs=[Collections.Generic.HashSet[string]]::new()
function Add-Reference([string]$Value) {
    foreach($m in [regex]::Matches($Value,'(?i)(?:releases|backups)[\\/]+(\d{8}-\d{6})')){
        $null=$refs.Add($m.Groups[1].Value)
    }
}
if(!('ZToolsLink' -as [type])){Add-Type -LiteralPath "$PSScriptRoot/../../resources/WindowsLink.cs"}
# An exact link in another workspace must not lock an unrelated copy with the same timestamp.
$specific=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
function Read-ShortcutReference([string]$Path) {
    $l=[ZToolsLink]::Read($Path)
    $resolved=Get-LinkedRelease $l.TargetPath $roots
    if($resolved -and !$l.Arguments -and (!$l.WorkingDirectory -or $l.WorkingDirectory -eq (Split-Path $l.TargetPath))){
        $null=$specific.Add($resolved)
        return
    }
    Add-Reference ($l.TargetPath+' '+$l.Arguments+' '+$l.WorkingDirectory)
}
foreach($proc in (Get-CimInstance Win32_Process)){Add-Reference ($proc.ExecutablePath+' '+$proc.CommandLine)}
foreach($service in (Get-CimInstance Win32_Service)){Add-Reference $service.PathName}
foreach($task in (Get-ScheduledTask)){
    foreach($a in $task.Actions){Add-Reference ($a.Execute+' '+$a.Arguments+' '+$a.WorkingDirectory)}
}
foreach($base in 'HKCU:\Software','HKLM:\Software','HKLM:\Software\WOW6432Node'){
    foreach($path in 'Run','RunOnce','App Paths\ZTools.exe'){
        $key=Join-Path $base "Microsoft\Windows\CurrentVersion\$path"
        if(Test-Path -LiteralPath $key){
            $reg=Get-Item -LiteralPath $key
            foreach($name in $reg.GetValueNames()){Add-Reference $reg.GetValue($name)}
        }
    }
}
$links=@('Desktop','CommonDesktopDirectory','StartMenu','CommonStartMenu','SendTo')|ForEach-Object {[Environment]::GetFolderPath($_)}
$links+=@("$env:APPDATA\Microsoft\Internet Explorer\Quick Launch","$HOME\.ztools\application-launchers")
foreach($dir in ($links|Sort-Object -Unique)){
    if(!$dir -or !(Test-Path -LiteralPath $dir)){continue}
    foreach($file in (Get-ChildItem -LiteralPath $dir -Filter '*.lnk' -File -Recurse -Force)){Read-ShortcutReference $file.FullName}
}
# This helper returns only referenced timestamps. It cannot supply any deletion path.
Push-Location (Join-Path $PSScriptRoot '../..')
try{
    $ids=& node -e 'const env=require(''lmdb'').open({path:require(''path'').join(require(''os'').homedir(),''.ztools'',''lmdb'',''device''),readOnly:true,maxDbs:6,compression:false,encoding:''binary''});const db=env.openDB({name:''main'',encoding:''binary'',create:false});let out=new Set();for (const {key,value} of db.getRange()){if(!String(key).includes(''ZTOOLS/''))continue;for (const hit of value.toString().matchAll(/(?:releases|backups)[\\/]+(\d{8}-\d{6})/ig))out.add(hit[1])}console.log(JSON.stringify([...out]));env.close()'
    if($LASTEXITCODE -or !$ids){throw 'Could not audit local launcher records'}
    foreach($stamp in ($ids|ConvertFrom-Json)){ $null=$refs.Add($stamp) }
}finally{Pop-Location}
# Keep every known fallback, recent snapshot, special backup and unknown layout.
$protected=@('20261219-013842','20261219-162832')
foreach($row in $inventory){
    $dir=Get-Item -LiteralPath $row.Folder
    if ($row.Reason -ne 'review' -or $dir.Name -in $protected){continue}
    if($dir.LinkType -or $dir.Parent.LinkType -or $dir.Parent.Parent.FullName -notin $roots){throw 'Unrecognized managed folder'}
    $kids=Get-ChildItem -LiteralPath $dir.FullName -Force
    if($row.Kind -eq 'releases'){
        if('manifest.json' -notin $kids.Name -or 'win-unpacked' -notin $kids.Name -or
           @($kids|Where-Object Name -notmatch '^(win-unpacked|builder-debug.yml|calculation-paper-next-[\d.]+\.zip|manifest.json|ready-v1\.txt|quiet-login-v1\.txt|search-ready-v1\.txt|update-quit-v1\.txt)$').Count){$row.Reason='special';continue}
        $manifest=Get-Content (Join-Path $dir.FullName 'manifest.json') -Raw|ConvertFrom-Json
        $known=[Collections.Generic.HashSet[string]]::new([string[]]$manifest.path,[StringComparer]::OrdinalIgnoreCase)
        $null=$known.Add('manifest.json')
        foreach($file in (Get-ChildItem -LiteralPath $dir.FullName -File -Force -Recurse)){
            if(!$known.Contains([IO.Path]::GetRelativePath($dir.FullName,$file.FullName))){$row.Reason='untracked';break}
        }
    }else{
        if('profile' -notin $kids.Name -or @($kids|Where-Object Name -notmatch '^(profile|managed-shortcut-\d+\.lnk|managed-shortcuts\.json|active-release\.json|run-target\.txt|previous-[a-z-]+\.(txt|json)|startup-and-database-before\.json)$').Count){$row.Reason='special';continue}
    }
    if(@(Get-ChildItem -LiteralPath $dir.FullName -Attributes ReparsePoint -Recurse -Force).Count){$row.Reason='reparse'}
}
# Retained snapshots may themselves reference earlier snapshots. Follow those edges to a fixed point.
$read=@{}
do{
    $before=$refs.Count+$specific.Count
    foreach($row in $inventory){
        $stamp=Split-Path $row.Folder -Leaf
        if($row.Reason -eq 'review' -and ($specific.Contains($row.Folder) -or $refs.Contains($stamp) -or $stamp -in $protected)){$row.Reason='reference'}
        if($row.Kind -ne 'backups' -or $read[$row.Folder] -or ($row.Reason -eq 'review' -and (!$Approved.Count -or $row.Folder -in $Approved))){continue}
        $read[$row.Folder]=$true
        if((Get-Item $row.Folder).LinkType){continue}
        foreach($file in (Get-ChildItem -LiteralPath $row.Folder -File -Force)){
            if($file.Extension -eq '.lnk'){Read-ShortcutReference $file.FullName}
            if($file.Extension -in '.json','.txt'){Add-Reference (Get-SnapshotReferences $file.Name (Get-Content -LiteralPath $file.FullName -Raw))}
        }
    }
}while(($refs.Count+$specific.Count) -gt $before)
if(!$Approved.Count){return $inventory}
$eligible=@($inventory|Where-Object Reason -eq 'review')
foreach($path in $Approved){if($path -notin $eligible.Folder){throw 'Approval no longer matches safe candidates'}}
foreach($row in ($eligible|Where-Object Folder -In $Approved|Sort-Object Kind)){
    $dir=Get-Item -LiteralPath $row.Folder
    $absolute=(Resolve-Path -LiteralPath $row.Folder).Path
    if($dir.Name -notmatch '^\d{8}-\d{6}$' -or $dir.FullName -ne $absolute -or $dir.Parent.Name -ne $row.Kind -or
       $dir.Parent.Parent.FullName -notin $roots -or $dir.LinkType -or $dir.Parent.LinkType -or $dir.Parent.Parent.LinkType -or
        $specific.Contains($absolute) -or $refs.Contains($dir.Name) -or @(Get-ChildItem -LiteralPath $absolute -Recurse -Attributes ReparsePoint -Force).Count){throw 'Target changed'}
    if($row.Kind -eq 'releases' -and !(Test-ReleaseContent $absolute)){throw 'Release content changed; keeping folder'}
    Remove-Item -LiteralPath $absolute -Recurse -Force
    if(Test-Path -LiteralPath $absolute){throw 'Cleanup incomplete'}
    $row
}
