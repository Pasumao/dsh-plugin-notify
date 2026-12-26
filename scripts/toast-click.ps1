# toast-click.ps1 - dshnotify:// protocol handler.
#
# ASCII-only on purpose: Windows PowerShell 5.1 reads .ps1 as the system ANSI
# code page. Windows launches this via conhost --headless (no console window).
# It validates the session id, writes the click mailbox consumed by the host
# plugin, then asks DSH Desktop to focus itself (dsh://open).
param(
  [Parameter(Position = 0)]
  [string]$Uri = ''
)

$ErrorActionPreference = 'Stop'

function Write-HandlerError {
  param([string]$Message)
  try {
    $dir = Join-Path $env:LOCALAPPDATA 'dsh-notify'
    if (-not (Test-Path -LiteralPath $dir)) {
      New-Item -ItemType Directory -Force -Path $dir | Out-Null
    }
    $log = Join-Path $dir 'click-handler-error.log'
    $stamp = [DateTimeOffset]::UtcNow.ToString('o')
    [System.IO.File]::AppendAllText($log, "$stamp $Message`r`n", (New-Object System.Text.UTF8Encoding($false)))
  } catch {
    # Never surface errors from the background handler.
  }
}

$sessionId = ''

try {
  if ($Uri -match '^dshnotify://open/?\?(.*)$') {
    $query = $Matches[1]
    foreach ($pair in $query.Split('&')) {
      if (-not $pair) { continue }
      $parts = $pair.Split('=', 2)
      if ($parts.Length -eq 2 -and $parts[0] -eq 'session') {
        $sessionId = [System.Uri]::UnescapeDataString($parts[1])
        break
      }
    }
  }

  if ($sessionId -and $sessionId -match '^[A-Za-z0-9._-]{1,128}$') {
    $dir = Join-Path $env:LOCALAPPDATA 'dsh-notify'
    if (-not (Test-Path -LiteralPath $dir)) {
      New-Item -ItemType Directory -Force -Path $dir | Out-Null
    }
    $target = Join-Path $dir 'click.json'
    $temp = Join-Path $dir ("click.{0}.tmp" -f [Guid]::NewGuid().ToString('N'))
    $payload = [ordered]@{
      sessionId = $sessionId
      clickedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      version   = 1
    } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($temp, $payload, (New-Object System.Text.UTF8Encoding($false)))
    Move-Item -Force -LiteralPath $temp -Destination $target
  }
} catch {
  Write-HandlerError ('click mailbox failed: ' + $_.Exception.Message)
}

try {
  if ($Uri -match '^dshnotify://' -and $env:DSH_NOTIFY_CLICK_NO_FOCUS -ne '1') {
    Start-Process -FilePath 'dsh://open' -ErrorAction SilentlyContinue
  }
} catch {
  Write-HandlerError ('focus dsh failed: ' + $_.Exception.Message)
}

exit 0
