<#
Read system-provisioned package families, ignoring version and architecture differences.
@returns A case-insensitive set. Registry access failure never blocks the launcher.
#>
function Get-ProvisionedAppFamilies {
  $families = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($branch in 'Applications','InboxApplications') {
    $key = $null
    try {
      $key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey("SOFTWARE\Microsoft\Windows\CurrentVersion\Appx\AppxAllUserStore\$branch")
      if (!$key) { continue }
      foreach ($full in $key.GetSubKeyNames()) {
        if ($full -match '^([^_]+)_\d+(?:\.\d+){3}_[^_]+_[^_]*_([^_]+)$') {
          [void]$families.Add($Matches[1] + '_' + $Matches[2])
        }
      }
    } catch {
      # A restricted system may only provide the current user's package catalog.
    } finally { if ($key) { $key.Dispose() } }
  }
  return ,$families
}
