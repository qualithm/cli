# Checks a compiled scripts/check-keychain.ts on Windows, for what unit tests can't show:
#   1. at a desktop sign-in every keychain step passes, and no window opens;
#   2. at a sign-in with no keychain it fails fast and says why.
# Usage: powershell -File scripts/windows/check-keychain.ps1 -Exe <check-keychain.exe>
param([Parameter(Mandatory)][string]$Exe)
$ErrorActionPreference = 'Stop'
$Exe = (Resolve-Path $Exe).Path

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class VisibleWindows {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder name, int size);
  public static Dictionary<long, string> Now() {
    var found = new Dictionary<long, string>();
    EnumWindows((window, data) => {
      if (IsWindowVisible(window)) {
        var name = new StringBuilder(256);
        GetClassNameW(window, name, name.Capacity);
        found[window.ToInt64()] = name.ToString();
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@

# Runs a program and returns the classes of the windows that opened while it ran.
function Watch-Windows([scriptblock]$Start) {
  $before = [VisibleWindows]::Now()
  $opened = @{}
  $process = & $Start
  # Reading the handle now keeps the exit code readable once the process is gone.
  $null = $process.Handle
  $deadline = (Get-Date).AddMinutes(8)
  while (-not $process.HasExited) {
    if ((Get-Date) -gt $deadline) { $process.Kill(); throw 'the program never ended' }
    foreach ($window in [VisibleWindows]::Now().GetEnumerator()) {
      if (-not $before.ContainsKey($window.Key)) { $opened[$window.Key] = $window.Value }
    }
    Start-Sleep -Milliseconds 20
  }
  [pscustomobject]@{ ExitCode = $process.ExitCode; Opened = @($opened.Values) }
}

Write-Host '== control: a console of its own must be seen'
$control = Watch-Windows { Start-Process powershell.exe -ArgumentList '-NoProfile', '-Command', '"Start-Sleep 3"' -PassThru }
Write-Host "opened: $($control.Opened -join ', ')"
if ($control.Opened.Count -eq 0) { throw 'this session shows no windows, so it cannot show that none opened' }

Write-Host '== at a desktop sign-in'
$out = New-TemporaryFile
$err = New-TemporaryFile
$desktop = Watch-Windows {
  Start-Process $Exe -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
}
Get-Content $out, $err | Write-Host
if ($desktop.ExitCode -ne 0) { throw "the keychain check exited with $($desktop.ExitCode)" }
if ($desktop.Opened.Count -ne 0) { throw "a window opened: $($desktop.Opened -join ', ')" }
Write-Host 'no window opened'

Write-Host '== at a sign-in with no keychain'
# A remote session is a network sign-in: Credential Manager has none for it, as over SSH.
$name = 'keychaincheck'
$bytes = New-Object byte[] 24
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$password = ConvertTo-SecureString ('aA1!' + [Convert]::ToBase64String($bytes)) -AsPlainText -Force
New-LocalUser -Name $name -Password $password -AccountNeverExpires | Out-Null
try {
  Add-LocalGroupMember -SID 'S-1-5-32-544' -Member $name
  Enable-PSRemoting -Force -SkipNetworkProfileCheck | Out-Null
  $shared = Join-Path $env:ProgramData 'check-keychain.exe'
  Copy-Item $Exe $shared -Force
  $credential = New-Object Management.Automation.PSCredential("$env:COMPUTERNAME\$name", $password)
  $remote = Invoke-Command -ComputerName localhost -Credential $credential -ScriptBlock {
    $started = Get-Date
    $text = & $using:shared 2>&1 | Out-String
    [pscustomobject]@{
      ExitCode = $LASTEXITCODE
      Text     = $text
      Seconds  = ((Get-Date) - $started).TotalSeconds
    }
  }
} finally {
  Remove-LocalUser -Name $name
}
Write-Host $remote.Text
Write-Host "exit $($remote.ExitCode) after $([math]::Round($remote.Seconds, 1)) s"
if ($remote.ExitCode -ne 1) { throw 'the check should have failed without a keychain' }
if ($remote.Text -notmatch 'QUALITHM_API_TOKEN') { throw 'the failure does not name QUALITHM_API_TOKEN' }
if ($remote.Text -match 'encodedcommand') { throw 'the failure prints the encoded command' }
Write-Host 'failed fast, and said why'
