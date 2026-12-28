# Compile a separate test entry point. It creates only hidden controls and a fake clipboard.
$ErrorActionPreference = 'Stop'
$net = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$exe = Join-Path ([IO.Path]::GetTempPath()) ("ztools-selection-" + [Guid]::NewGuid().ToString('N') + '.exe')
try {
    & "$net\csc.exe" /nologo /codepage:65001 /main:SelectionCheck "/out:$exe" /r:System.Web.Extensions.dll /r:Microsoft.CSharp.dll "/r:$net\WPF\UIAutomationClient.dll" "/r:$net\WPF\UIAutomationTypes.dll" "/r:$net\WPF\WindowsBase.dll" "$PSScriptRoot\PanelCopy.cs" "$PSScriptRoot\PanelSelection.cs" "$root\tests\main\PanelSelectionCheck.cs"
    if ($LASTEXITCODE) { throw 'Cannot build selection checks' }
    & $exe
    if ($LASTEXITCODE) { throw 'Hidden selection checks failed' }
} finally {
    if (Test-Path -LiteralPath $exe) { Remove-Item -LiteralPath $exe -Force }
}
