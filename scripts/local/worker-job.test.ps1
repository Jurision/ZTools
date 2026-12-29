# Run from the repository root against a development build only. No desktop or real profile.
param([string[]]$Modes=@('normal','failure','timeout','worker','runner','unresponsive'))
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/../..").Path
$cli=Join-Path $root 'node_modules/@playwright/test/cli.js'
$run=Join-Path $root ('test-results/jobs-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $run | Out-Null
$run
$previous=$env:ZTOOLS_PROBE_MODE
try {
 foreach($mode in $Modes){
    $dir=Join-Path $run $mode
    if($mode -notin @('normal','failure','timeout','worker','runner','unresponsive')){throw 'Unknown test mode'}
    $env:ZTOOLS_PROBE_MODE=$mode
    $out="$dir.out"
    $err="$dir.err"
    $runner=Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList ('"'+$cli+'" test --config=tests/guard/probe.config.ts --output="'+$dir+'"') -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
    try {
      $ready=Join-Path $dir 'ready.json'
      $end=(Get-Date).AddSeconds(100)
      while(!(Test-Path $ready) -and !$runner.HasExited -and (Get-Date) -lt $end){Start-Sleep -Milliseconds 200}
      if(!(Test-Path $ready)){Get-Content $out -Tail 14;Get-Content $err -Tail 5;throw "$mode missing ready"}
      $row=Get-Content $ready -Raw|ConvertFrom-Json
      if($row.runner -ne $runner.Id){throw 'Unexpected process ancestry'}
      # Snapshot only this fixture's descendants. Never kill by executable, port, or PID.
      $tree=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId)
      $ids=@($row.worker)
      do{
        $new=@($tree|Where-Object {$_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids}|ForEach-Object ProcessId)
        $ids+=$new
      }while($new.Count)
      if($row.pid -notin $ids -or $row.wrapper -notin $ids){throw 'Unexpected child process'}
      $sockets=@(Get-NetTCPConnection -State Listen -OwningProcess $row.pid|ForEach-Object LocalPort)
      if($sockets.Count -lt 2){throw 'Missing inspector or CDP listener'}
      $handles=@(Get-Process -Id $ids -ErrorAction SilentlyContinue)
      foreach($child in $handles){$null=$child.Handle}
      "$mode runner=$($runner.Id) worker=$($row.worker) host=$($row.pid) tree=$ids ports=$sockets"
      $total=[Diagnostics.Stopwatch]::StartNew()
      if($mode -eq 'runner'){
        # Terminate only this exact subprocess, leaving the worker for the guard to handle.
        $runner.Kill()
      }else{New-Item -ItemType File -Path "$dir/continue"|Out-Null}
      if(!$runner.WaitForExit(105000)){throw 'Harness timeout'}
      $timer=[Diagnostics.Stopwatch]::StartNew()
      $polls=0
      $end=(Get-Date).AddSeconds(12)
      do{
        $alive=@($handles|Where-Object {!$_.HasExited}|ForEach-Object Id)
        # Process handles can signal before Windows finishes retiring listening endpoints.
        $polls++
        $bound=@(Get-NetTCPConnection -State Listen|Where-Object {$_.LocalPort -in $sockets -and $_.OwningProcess -in $ids})
        if(!$alive.Count -and !$bound.Count){break}
        Start-Sleep -Milliseconds 200
      }while((Get-Date) -lt $end)
      $report=[ordered]@{mode=$mode;totalMs=$total.ElapsedMilliseconds;elapsedMs=$timer.ElapsedMilliseconds;polls=$polls;exit=$runner.ExitCode;tree=$ids;ports=$sockets;alive=$alive;listeners=$bound.Count}
      $report|ConvertTo-Json|Set-Content "$dir.json"
      if($alive.Count -or $bound.Count){throw "$mode residue: $alive / listeners=$($bound.Count)"}
      if(($mode -eq 'normal') -ne ($runner.ExitCode -eq 0)){throw "Unexpected status $mode"}
      $pattern=@{failure='intentional fixture failure';timeout='timeout of .* exceeded';worker='worker process exited unexpectedly';unresponsive='Unexpected live descendants|worker process exited unexpectedly'}
      if($pattern[$mode] -and !(Select-String -Path $out -Pattern $pattern[$mode] -Quiet)){Get-Content $out -Tail 14;throw 'Unexpected failure'}
      if($mode -eq 'unresponsive' -and (!(Select-String -Path "$dir/worker-jobs/*.log" -Pattern 'check active=([2-9]|\d\d+)' -Quiet) -or $total.Elapsed.TotalSeconds -gt 25)){throw 'Hung app was not detected and reaped promptly'}
      "$mode verified: no surviving processes or listeners"
    } finally {
      if(!$runner.HasExited){$runner.Kill()}
    }
 }
}finally{$env:ZTOOLS_PROBE_MODE=$previous}
