param([switch]$SkipVerify)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
Push-Location $root
try {
    if (!$SkipVerify) { & (Join-Path $PSScriptRoot 'verify.ps1') }
    if (!(Test-Path '.local-work/verification.json')) { throw 'Run verify.ps1 successfully before staging' }
    $receipt = Get-Content '.local-work/verification.json' -Raw | ConvertFrom-Json
    $fingerprint = & node scripts/local/source-fingerprint.cjs
    if ($LASTEXITCODE -or $fingerprint -notmatch '^[a-f0-9]{64}$') { throw 'Cannot fingerprint source' }
    if ($receipt.fingerprint -ne $fingerprint) { throw 'Source changed after verification; run verify.ps1 again' }
    & pnpm build
    if ($LASTEXITCODE) { throw 'Build failed' }
    # Packaging is for delivery only, after source Electron verification.
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $release = Join-Path $root ('.local-work/releases/' + $stamp)
    # Local worktrees can lag main. Match the upcoming merge without rewriting package.json.
    $distance = git rev-list --count --first-parent eba69c8d834a2872516d2ebd7c1b329cc4fd617b..origin/main
    if ($LASTEXITCODE) { throw 'Cannot verify custom release history' }
    $revision = [int]$distance
    if ((git rev-parse HEAD) -ne (git rev-parse origin/main) -or (git status --porcelain)) { $revision++ }
    $revision = [Math]::Max(1, $revision)
    & pnpm exec electron-builder --win --dir --publish never "--config.extraMetadata.version=3.3.$revision" "--config.directories.output=$release"
    if ($LASTEXITCODE) { throw 'Package failed' }
    # --dir packages omit app-update.yml; without it ZTools treats itself as a legacy install and
    # shows the blocking "需要更新 ZTools" prompt on every start. With it, it is a portable build.
    [IO.File]::WriteAllText((Join-Path $release 'win-unpacked\resources\app-update.yml'),
        "owner: Jurision`nrepo: ZTools`nprovider: github`nupdaterCacheDirName: ztools-updater`n")
    & node scripts/local/package-plugin.cjs $release
    if ($LASTEXITCODE) { throw 'Plugin packaging failed' }
    if (!(Test-Path -LiteralPath (Join-Path $release 'win-unpacked\resources\app.asar.unpacked\out\main\PanelSelection.exe'))) { throw 'Missing selection reader' }
    if (!(Test-Path -LiteralPath (Join-Path $release 'win-unpacked\resources\app.asar.unpacked\out\main\RuntimeGuard.exe'))) { throw 'Missing Windows runtime observer' }
    Set-Content -LiteralPath (Join-Path $release 'quiet-login-v1.txt') -Value '1' -Encoding ascii
    Set-Content -LiteralPath (Join-Path $release 'ready-v1.txt') -Value '1' -Encoding ascii
    if (!(Test-Path -LiteralPath (Join-Path $release 'win-unpacked\resources\app.asar.unpacked\resources\WindowsLink.cs'))) { throw 'Missing Unicode shortcut reader' }
    Set-Content -LiteralPath (Join-Path $release 'search-ready-v1.txt') -Value '1' -Encoding ascii
    # Signal only releases that understand the single-instance update request.
    Set-Content -LiteralPath (Join-Path $release 'update-quit-v1.txt') -Value '1' -Encoding ascii
    Get-ChildItem -LiteralPath $release -Recurse -File | ForEach-Object {
        @{ path = [IO.Path]::GetRelativePath($release, $_.FullName); sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
    } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $release 'manifest.json') -Encoding utf8
    $release | Set-Content '.local-work/latest-release.txt' -Encoding utf8
    Write-Output "Staged only; running installation unchanged: $release"
} finally { Pop-Location }
