# Bounded metadata inventory. Never execute candidates or follow junctions.
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
[Diagnostics.Process]::GetCurrentProcess().PriorityClass='BelowNormal'
$request=[Console]::In.ReadToEnd()|ConvertFrom-Json
# Probe the volume handle before enumerating non-system disks. Do not read file contents to test power.
if($request.indexed -or @($request.roots|Where-Object {$_.path.Substring(0,2) -ne $env:SystemDrive}).Count){
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class VolumePower {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)]
 static extern bool GetDevicePowerState(SafeFileHandle h,out bool on);
 public static bool Ready(string drive) {
  using(var h=CreateFile(@"\\.\"+drive,0,7,IntPtr.Zero,3,0,IntPtr.Zero)) {
    bool on;
    return !h.IsInvalid && GetDevicePowerState(h,out on) && on;
  }
 }
}
"@
}
$rows=[Collections.Generic.List[object]]::new()
$done=@()
$issues=@()
$skip='^(?:node_modules|cache|logs?|temp|tmp|data|user data|userdata|appdata|config|\.git|backup[s]?|installer[s]?|redist|assets|plugins?|driver[s]?|support|documentation|doc[s]?|example[s]?|sample[s]?|sdk[s]?|WindowsApps|ModifiableWindowsApps|Common Files|Microsoft SDKs|Windows Kits|runtime|lib[s]?|resources|__pycache__|venv|\.venv|locales|updates?|jre.*|WebView2.*|python\d*|Windows Defender.*|Windows NT|WindowsPowerShell|Windows Mail|Windows Photo Viewer|_|\..+)$'
$ignore='^(?:unins(?:[0-9].*|t|tall|taller|tall[ ._-].*)|setup.*|install(?:er)?|update.*|.*(?:crash|helper|reporter|service|updater|uninstaller|_setup|notification|_proxy|redist|browsercore|webview|repair|uninst$|_install|windbg|squirrel|cefsharp|qtwebengine|feedback|proxyhost|telemetry|elevate).*|7z.*|ffmpeg|ffprobe|createdump|rundll32|regsvr32|wscript|cscript|powershell|cmd|msiexec|javaw?|pythonw?|node|conhost|explorer|mshta|dllhost|WerFault|vshost|dotnet|curl|adb|pip|setup|.*[-_]setup)$'
function Read-EntryFolder([IO.DirectoryInfo]$dir,[int]$depth,[string]$group){
 if($depth -gt 3 -or ($dir.Attributes -band 1024) -or (!$manual -and $dir.Name -match $skip)){return}
 if(++$script:visited -gt 3500){throw 'limit'}
 try{if($single){$entries=@($single)}else{$entries=$dir.GetFileSystemInfos()}}catch [UnauthorizedAccessException]{if($depth -eq 0){throw};return}
 foreach($e in $entries){
  if($e.Attributes -band 1024){continue}
  if($e -is [IO.DirectoryInfo]){
   if($depth -eq 0){
    if(!$selection -or $selection -contains $e.Name){Read-EntryFolder $e 1 $e.Name}
   }elseif($depth -eq 1 -and (!$system -or $e.Name -match '^(bin|win64|x64|app|application|program|.*portable)$') -or ($depth -eq 2 -and $e.Name -match '^(bin|win64|x64|app|application|browser)$')){
    Read-EntryFolder $e ($depth+1) $group
   }
   continue
  }
  if(!$depth -and $selection -and $selection -notcontains $e.Name){continue}

  if(!$manual -and ($e.Extension -notmatch '^\.(exe|cmd|bat|lnk)$' -or $e.BaseName -match $ignore -or $e.Length -eq 0)){continue}
  if($rows.Count -ge 3500){throw 'limit'}
  $f=$e.FullName
  $product=$description=$version=$company=$target=''
  $gui=$false
  $machine=0
  if($e.Extension -eq '.exe'){
   try{
    $b=[IO.BinaryReader]::new([IO.File]::Open($f,'Open','Read','ReadWrite,Delete'))
    try{
     if($b.ReadUInt16() -ne 23117){continue}
     $b.BaseStream.Position=60
     $b.BaseStream.Position=$b.ReadUInt32()
     if($b.ReadUInt32() -ne 17744){continue}
     $machine=$b.ReadUInt16()
     $b.BaseStream.Position+=86
     $gui=$b.ReadUInt16() -eq 2
    }finally{$b.Dispose()}
    $meta=[Diagnostics.FileVersionInfo]::GetVersionInfo($f)
    $product=$meta.ProductName
    $description=$meta.FileDescription
    $company=$meta.CompanyName
    $version=$meta.FileVersion
   }catch{continue}
  }elseif($e.Extension -eq '.lnk'){
   try{
    if(!$script:hostShell){$script:hostShell=New-Object -ComObject WScript.Shell}
    $target=$script:hostShell.CreateShortcut($f).TargetPath
    if(!$target.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase) -or $target -notmatch '\.exe$' -or ![IO.File]::Exists($target)){continue}
   }catch{continue}
  }elseif($system){continue}
  if($single -and !$manual -and (!$gui -or !$product)){continue}
  $pairedIni=$false
  if(!$single -and !$system -and $depth -eq 2 -and $gui -and !$product -and $e.BaseName -match '^[a-z]{3,}[0-9_. -]'){
   $ini=$e.BaseName+'.ini'
   foreach($entry in $entries){
    if($entry.Name -eq $ini -and $entry -is [IO.FileInfo] -and !($entry.Attributes -band 1024)){$pairedIni=$true;break}
   }
  }
  $rows.Add(@{pairedIni=$pairedIni;external=[bool]$outside;root=$root;group=$group;path=$f;gui=$gui;machine=$machine;target=$target;product=$product;description=$description;version=$version;company=$company;born=$e.CreationTimeUtc.ToString('o')})
 }
}
foreach($r in $request.roots){
 $root=$r.path
 $selection=$r.groups
 $system=$r.system
 $script:visited=0
 try{
  if($root -notmatch '^[A-Za-z]:\\[^\\]' -or [IO.DriveInfo]::new($root).DriveType -ne 'Fixed'){throw 'drive'}
  if($root.Substring(0,2) -ne $env:SystemDrive -and ![VolumePower]::Ready($root.Substring(0,2))){throw 'offline'}
  $base=[IO.DirectoryInfo]::new($root)
  if(!$base.Exists -or ($base.Attributes -band 1024)){throw 'missing'}
  Read-EntryFolder $base 0 ''
  $done+=$root
 }catch{$issues+=$root}
}
$root='@indexed'
$selection=$null
$system=$false
$script:visited=0
$seen=@{}
foreach($row in $rows){$seen[$row.path]=$true}
foreach($candidate in $request.indexed){
 $manual=[bool]$candidate.manual
 try{
  $f=$candidate.path
  if(!$f -or $seen[$f] -or $f -notmatch '^[a-z]:\\[^:]+\.exe$' -or [IO.Path]::GetFullPath($f) -ne $f){continue}
  $drive=$f.Substring(0,2)
  if([IO.DriveInfo]::new($drive).DriveType -ne 'Fixed' -or ($drive -ne $env:SystemDrive -and ![VolumePower]::Ready($drive))){continue}
  $single=[IO.FileInfo]::new($f)
  $stack=[Collections.Generic.Stack[IO.DirectoryInfo]]::new()
  for($d=$single.Directory;$d.Parent;$d=$d.Parent){$stack.Push($d)}
  foreach($dir in $stack){if((!$manual -and $dir.Name -match $skip) -or !$dir.Exists -or ($dir.Attributes -band 0x1400)){throw 'unsafe'}}
  if(!$single.Exists -or ($single.Attributes -band 0x1400)){continue}
  $outside=$candidate.external
  Read-EntryFolder $single.Directory 1 $single.Directory.Name
 }catch{continue}
}
$store=@()
if($request.store){
 try{
  $start=Get-StartApps
  $packages=@{}
  foreach($pkg in (Get-AppxPackage -PackageTypeFilter Main)){
    if(!$pkg.NonRemovable -and !$pkg.IsFramework -and $pkg.Status -eq 'Ok'){$packages[$pkg.PackageFamilyName]=$pkg}
  }
  foreach($entry in $start){
    $id=$entry.AppID
    if($id -notmatch '^([\w.-]+_[a-z0-9]{13})![\w.-]+$' -or $request.known -contains $id){continue}
    $pkg=$packages[$Matches[1]]
    if(!$pkg -or !$pkg.InstallLocation){continue}
    $logo=$pkg.Logo
    if(!$logo -or ![IO.File]::Exists($logo)){
      try{
        $manifest=Get-AppxPackageManifest -Package $pkg.PackageFullName
        $visual=($manifest.Package.Applications.Application|Where-Object {$_.Id -eq $id.Split('!')[1]}|Select-Object -First 1).VisualElements
        $rel=$visual.Square44x44Logo
        if(!$rel -or $rel -match 'contrast'){$rel=$manifest.Package.Properties.Logo}
        if(!$rel -or $rel -match '[:]' -or $rel.Contains('..')){continue}
        $base=Join-Path $pkg.InstallLocation $rel
        $logo=Get-ChildItem -LiteralPath ([IO.Path]::GetDirectoryName($base)) -Filter ([IO.Path]::GetFileNameWithoutExtension($base)+'*.png') -File -ErrorAction Stop|Where-Object Name -NotMatch 'contrast'|Sort-Object Length -Descending|Select-Object -First 1 -ExpandProperty FullName
        if(!$logo){continue}
      }catch{continue}
    }
    $store+=@{name=$entry.Name;path="uwp:$id";icon=$logo;version=$pkg.Version.ToString()}
  }
 }catch{$store=$null}
}
@{rows=$rows;done=$done;issues=$issues;store=$store}|ConvertTo-Json -Compress -Depth 5
