# Installs the threads layout into Herdr App (~/.config/herdr-app, or $env:HERDR_APP_HOME).
#   .\install.ps1          sync the shared model into each mod, then copy everything
#   .\install.ps1 -Sync    only sync (for committing): threads/shared/*.js into the mods, the icons
#                          into the mods also shared on their own, and those mods into their
#                          folders at the repo's top (agent-console/, herdr-claude-bot/, threads-files/, threads-new/)
param([switch]$Sync)
$ErrorActionPreference = 'Stop'
$repo = Join-Path $PSScriptRoot 'threads'
$home_ = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $HOME '.config\herdr-app' }

# One model, copied beside each mod that uses it (Herdr mods can't import across folders).
$users = 'threads-sidebar', 'threads-header', 'threads-details', 'threads-panel', 'threads-agents', 'threads-new', 'threads-menu', 'threads-files', 'threads-mentions', 'threads-goto', 'threads-peek', 'threads-update', 'threads-strays'
$shared = Get-ChildItem (Join-Path $repo 'shared') -Filter *.js
foreach ($m in $users) { foreach ($f in $shared) { Copy-Item -Force $f.FullName (Join-Path $repo "mods\$m\$($f.Name)") } }
# The header shares the Console switch sizes and motion.
Copy-Item -Force (Join-Path $repo 'mods\agent-console\look.js') (Join-Path $repo 'mods\threads-header\look.js')

# Mods also shared on their own, for any layout: each carries a copy of threads-sidebar's icons
# (the source), and the repo's top folder of the same name holds a copy of the mod.
$solo = 'agent-console', 'herdr-claude-bot', 'threads-files', 'threads-new'
foreach ($m in $solo) {
  $icons = Join-Path $repo "mods\$m\icons"
  if (Test-Path $icons) { Remove-Item -Recurse -Force $icons }
  Copy-Item -Recurse (Join-Path $repo 'mods\threads-sidebar\icons') $icons
  $out = Join-Path $PSScriptRoot "$m\mods\$m"
  if (Test-Path $out) { Remove-Item -Recurse -Force $out }
  New-Item -ItemType Directory -Force (Split-Path $out) | Out-Null
  Copy-Item -Recurse (Join-Path $repo "mods\$m") $out
}
if ($Sync) { Write-Host 'Synced' $shared.Count 'shared files into' $users.Count 'mods, and' $solo.Count 'mods into their own folders.'; return }

if (-not (Test-Path $home_)) { throw "Herdr App home not found: $home_ (start Herdr once first)" }
foreach ($d in 'mods', 'layouts', 'themes') { New-Item -ItemType Directory -Force (Join-Path $home_ $d) | Out-Null }

# Herdr reloads a mod at each save of one of its files, and may read a file while it is being
# written (a mod that loaded half a file stays broken until one of its files changes again). So a
# file is copied only when it differs, through a temporary name and a rename (never half there),
# and each mod's main.js last, so its last reload finds the rest new already.
$staging = Join-Path $home_ 'data\threads-install'
New-Item -ItemType Directory -Force $staging | Out-Null
function Install-File($from, $to) {
  if ([IO.File]::Exists($to)) {
    $a = [IO.File]::ReadAllBytes($from); $b = [IO.File]::ReadAllBytes($to)
    if ($a.Length -eq $b.Length -and [Linq.Enumerable]::SequenceEqual([byte[]]$a, [byte[]]$b)) { return }
  }
  New-Item -ItemType Directory -Force (Split-Path $to) | Out-Null
  $tmp = Join-Path $staging ([IO.Path]::GetRandomFileName())
  Copy-Item -LiteralPath $from $tmp -Force
  Move-Item -LiteralPath $tmp $to -Force
}
Get-ChildItem (Join-Path $repo 'mods') -Directory | ForEach-Object {
  $src = $_.FullName
  $dest = Join-Path $home_ "mods\$($_.Name)"
  Get-ChildItem -LiteralPath $src -Recurse -File | Sort-Object { if ($_.FullName -eq (Join-Path $src 'main.js')) { 2 } elseif ($_.Name -like 'usage-relay.*') { 0 } else { 1 } } | ForEach-Object {
    Install-File $_.FullName (Join-Path $dest $_.FullName.Substring($src.Length + 1))
  }
}
Install-File (Join-Path $repo 'themes\threads.json') (Join-Path $home_ 'themes\threads.json')
Install-File (Join-Path $repo 'layouts\threads.svg') (Join-Path $home_ 'layouts\threads.svg')
# The installed layout file also changes at run time (the panel's watch tab): never copy it back here.
Install-File (Join-Path $repo 'layouts\threads.json') (Join-Path $home_ 'layouts\threads.json')

# Mods this layout no longer has (threads-preview became part of threads-files; threads-herdr-bot
# became herdr-claude-bot).
foreach ($old in 'threads-preview', 'threads-herdr-bot') {
  $dir = Join-Path $home_ "mods\$old"
  if (Test-Path (Join-Path $dir 'mod.json')) { Remove-Item -Recurse -Force $dir }
}

# Retire old views only after Console and its layout are installed. Preserve
# user data and any relay paths that a running Claude process may still call.
$modsRoot = Get-Item -LiteralPath (Join-Path $home_ 'mods')
$archive = Get-Item -LiteralPath $staging
foreach ($name in 'terminal-chat', 'agent-chat', 'threads-chat') {
  $old = Join-Path $modsRoot.FullName $name
  if (Test-Path -LiteralPath $old) {
    $folder = Get-Item -LiteralPath $old -Force
    if ($folder.Parent.FullName -ne $modsRoot.FullName -or $folder.Name -ne $name -or
        ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Get-ChildItem -LiteralPath $old -Force -Recurse -Attributes ReparsePoint)) {
      Write-Warning "Skipping linked or unexpected mod folder $old"
      continue
    }
  }
  if ($archive.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected archive directory $archive" }
  if (Test-Path -LiteralPath (Join-Path $old 'mod.json') -PathType Leaf) {
    $backup = Join-Path $archive.FullName ("retired-" + $name + "-" + [IO.Path]::GetRandomFileName())
    if ([IO.Path]::GetDirectoryName($backup) -ne $archive.FullName -or (Test-Path -LiteralPath $backup)) {
      throw "Unexpected archive path $backup"
    }
    Move-Item -LiteralPath $folder.FullName -Destination $backup
    Write-Host "Retired $name. Backup: $backup"
  } else {
    # Resume if installation stopped after the move but before copying the relays.
    $saved = Get-ChildItem -LiteralPath $archive.FullName -Directory -Filter "retired-$name-*" |
      Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } |
      Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $saved) { continue }
    $backup = $saved.FullName
  }
  foreach ($part in '', 'providers\claude') {
    $base = if ($part) { Join-Path $backup $part } else { $backup }
    $to = if ($part) { Join-Path $old $part } else { $old }
    foreach ($file in 'usage-relay.cjs', 'usage-relay.py', 'usage-relay.ps1') {
      if (Test-Path -LiteralPath (Join-Path $base $file) -PathType Leaf) {
        Install-File (Join-Path $repo "mods\agent-console\providers\claude\$file") (Join-Path $to $file)
      }
    }
  }
}

# Keys: add the "layout:threads" section once, as text, leaving the rest of keys.json as it is.
$keys = Join-Path $home_ 'keys.json'
$section = (Get-Content -Raw (Join-Path $repo 'keys.json')).Trim()
$section = $section.Substring(1, $section.Length - 2).Trim()
if (-not (Test-Path $keys)) {
  [IO.File]::WriteAllText($keys, "{`r`n  $section`r`n}`r`n", (New-Object Text.UTF8Encoding $false))
} else {
  $text = [IO.File]::ReadAllText($keys)
  if ($text -notmatch '"layout:threads"') {
    $at = $text.LastIndexOf('}')
    $prefix = $text.Substring(0, $at).TrimEnd()
    $comma = if ($prefix.EndsWith('{')) { '' } else { ',' }
    $text = $prefix + "$comma`r`n  $section`r`n}`r`n"
    $null = ConvertFrom-Json -InputObject $text
    [IO.File]::WriteAllText($keys, $text, (New-Object Text.UTF8Encoding $false))
  } else {
    # The section is there: add only keys it doesn't have yet, keeping the person's own bindings.
    $ours = (Get-Content -Raw (Join-Path $repo 'keys.json') | ConvertFrom-Json).'layout:threads'
    $start = $text.IndexOf('{', $text.IndexOf('"layout:threads"'))
    $end = $text.IndexOf('}', $start)
    $body = $text.Substring($start + 1, $end - $start - 1)
    $add = @()
    foreach ($p in $ours.PSObject.Properties) {
      if ($body -notmatch [regex]::Escape('"' + $p.Name + '"')) { $add += "    `"$($p.Name)`": `"$($p.Value)`"" }
    }
    if ($add.Count) {
      $comma = if ($body.Trim()) { ',' } else { '' }
      $body = $body.TrimEnd() + "$comma`r`n" + ($add -join ",`r`n") + "`r`n  "
      $text = $text.Substring(0, $start + 1) + $body + $text.Substring($end)
      $null = ConvertFrom-Json -InputObject $text
      [IO.File]::WriteAllText($keys, $text, (New-Object Text.UTF8Encoding $false))
      Write-Host 'Added keys:' ($add.Count)
    }
  }
}
Write-Host "Installed. Switch with: herdr-app do layout.switch --name threads"
