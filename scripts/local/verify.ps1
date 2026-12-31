param([switch]$InstallDependencies)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
Push-Location $root
try {
    $initialFingerprint = & node scripts/local/source-fingerprint.cjs
    if ($LASTEXITCODE -or $initialFingerprint -notmatch '^[a-f0-9]{64}$') { throw 'Cannot fingerprint source' }
    # Keep each failed stage blocking; no packaging is used for E2E.
    if ($InstallDependencies) {
        & pnpm install --frozen-lockfile
        if ($LASTEXITCODE) { throw 'Root dependency installation failed' }
        & pnpm --dir internal-plugins/setting install --ignore-workspace --frozen-lockfile
        if ($LASTEXITCODE) { throw 'Settings dependency installation failed' }
    }
    if ($IsWindows) {
        # Only a signed-in desktop can exercise the actual Explorer launch broker.
        if (!$env:CI -and (Get-Process explorer -ErrorAction SilentlyContinue |
            Where-Object SessionId -eq ([Diagnostics.Process]::GetCurrentProcess().SessionId))) {
            New-Item -ItemType Directory -Path '.local-work' -Force | Out-Null
            & pwsh -NoProfile -File scripts/local/independent-session.test.ps1
            if ($LASTEXITCODE) { throw 'Desktop launch isolation failed' }
        }
        & pwsh -NoProfile -File scripts/local/selection.test.ps1
        if ($LASTEXITCODE) { throw 'Selection tests failed' }
        $env:ZTOOLS_TEST_RUNNER = Join-Path $root '.local-work/helper-check/WheelFixture.exe'
        & pwsh -NoProfile -File tools/windows-input-helper/build.ps1 -Test -OutputDirectory (Split-Path $env:ZTOOLS_TEST_RUNNER)
        if ($LASTEXITCODE) { throw 'Mouse helper tests failed' }
    }
    & pwsh -NoProfile -File scripts/local/recovery.test.ps1
    if ($LASTEXITCODE) { throw 'Recovery simulation failed' }
    & pnpm typecheck
    if ($LASTEXITCODE) { throw 'Typecheck failed' }
    & pnpm --dir internal-plugins/setting exec vue-tsc --noEmit
    if ($LASTEXITCODE) { throw 'Settings typecheck failed' }
    # Measure host-loop latency separately so parallel unit workers do not contaminate the 20ms budget.
    & pnpm exec vitest run --exclude tests/main/fileSearchWorkerBenchmark.test.ts
    if ($LASTEXITCODE) { throw 'Unit tests failed' }
    & pnpm exec vitest run tests/main/fileSearchWorkerBenchmark.test.ts --maxWorkers=1
    if ($LASTEXITCODE) { throw 'File search worker performance test failed (20ms budget)' }
    & node --test local-plugins/calculation-paper-next/core.test.cjs
    if ($LASTEXITCODE) { throw 'Calculation paper tests failed' }
    & node --test local-plugins/calculation-paper-history/history.test.cjs
    if ($LASTEXITCODE) { throw 'Original paper history tests failed' }
    & node scripts/local/build-paper-history.cjs
    if ($LASTEXITCODE) { throw 'Original paper history build failed' }
    & pnpm exec electron-vite build
    if ($LASTEXITCODE) { throw 'Source build failed' }
    $env:ZTOOLS_BACKGROUND_TEST = '1'
    & pnpm exec playwright test --config=playwright.e2e.config.ts tests/e2e/plugin-modifier-keys.spec.ts tests/e2e/search-file-thumbnail.spec.ts tests/e2e/ime-search.spec.ts tests/e2e/background-runtime.spec.ts tests/e2e/runtime-lifecycle.spec.ts tests/e2e/local-background.spec.ts tests/e2e/super-panel-layout.spec.ts tests/e2e/super-panel-send-to.spec.ts tests/e2e/quick-search.spec.ts tests/e2e/quick-provider-settings.spec.ts tests/e2e/quick-calculation-paper.spec.ts tests/e2e/file-search.spec.ts tests/e2e/application-discovery.spec.ts tests/e2e/installed-inventory.spec.ts tests/e2e/windows-launch-compatibility.spec.ts tests/e2e/home-lists.spec.ts tests/e2e/install-events.spec.ts tests/e2e/internal-api-permissions.spec.ts
    if ($LASTEXITCODE) { throw 'Background E2E failed' }
    & pnpm exec playwright test --config=playwright.e2e.config.ts tests/e2e/avatar-ai-chat.spec.ts
    if ($LASTEXITCODE) { throw 'Avatar AI E2E failed' }
    $finalFingerprint = & node scripts/local/source-fingerprint.cjs
    if ($LASTEXITCODE -or $finalFingerprint -notmatch '^[a-f0-9]{64}$') { throw 'Cannot fingerprint verified source' }
    if ($initialFingerprint -ne $finalFingerprint) { throw 'Source changed during verification; rerun after edits finish' }
    New-Item -ItemType Directory -Path '.local-work' -Force | Out-Null
    @{ verifiedAt = (Get-Date).ToString('o'); commit = (& git rev-parse HEAD); fingerprint = $finalFingerprint; note = 'Working tree verification; stage separately after review' } | ConvertTo-Json | Set-Content '.local-work/verification.json' -Encoding utf8
} finally {
    Remove-Item Env:ZTOOLS_BACKGROUND_TEST -ErrorAction SilentlyContinue
    Remove-Item Env:ZTOOLS_TEST_RUNNER -ErrorAction SilentlyContinue
    Pop-Location
}
