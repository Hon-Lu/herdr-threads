# Agent Console's status line relay (usage.js), for Windows without node or Python: the same as
# usage-relay.cjs. powershell -NoProfile -File usage-relay.ps1 <folder> [--quiet] | --config-dir
param([string]$Folder = "", [string]$Flag = "")
# Windows PowerShell may keep GNU-style flags in $args instead of binding them.
if ($Folder -eq "--config-dir" -or $args -contains "--config-dir") {
  $dir = [Text.Encoding]::UTF8.GetBytes([string]$env:CLAUDE_CONFIG_DIR)
  [Console]::OpenStandardOutput().Write($dir, 0, $dir.Length)
  exit 0
}
$in = [Console]::OpenStandardInput()
$ms = New-Object System.IO.MemoryStream
$in.CopyTo($ms)
$bytes = $ms.ToArray()
if ($Flag -ne "--quiet" -and $args -notcontains "--quiet") { $out = [Console]::OpenStandardOutput(); $out.Write($bytes, 0, $bytes.Length); $out.Flush() }
try {
  $j = [System.Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
  $id = ([string]$j.session_id)
  if ($Folder -and $id -match '^[A-Za-z0-9_-]+$' -and $id -ne 'relay') {
    $cw = $null
    if ($j.context_window) { $cw = [ordered]@{ context_window_size = $j.context_window.context_window_size; used_percentage = $j.context_window.used_percentage } }
    $model = $null
    if ($j.model) { $model = @{ id = $j.model.id } }
    $keep = [ordered]@{ at = [long]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()); session_id = $id; rate_limits = $j.rate_limits; context_window = $cw; model = $model }
    [System.IO.Directory]::CreateDirectory($Folder) | Out-Null
    $file = Join-Path $Folder "$id.json"
    $tmp = "$file.$PID.tmp"
    [System.IO.File]::WriteAllText($tmp, ($keep | ConvertTo-Json -Depth 6 -Compress), (New-Object System.Text.UTF8Encoding $false))
    Move-Item -LiteralPath $tmp -Destination $file -Force
  }
} catch { }
