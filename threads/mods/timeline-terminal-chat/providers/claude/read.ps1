# Chat mode's log reader (reader.js) on Windows with neither node nor Python: the same as read.cjs.
# powershell -File read.ps1 <file> <tail|after|before> <a> <b> <most>
param($p, $m, [long]$a, [long]$b, [long]$x)
$f = [IO.File]::Open($p, 'Open', 'Read', 'ReadWrite,Delete'); $size = $f.Length
if ($m -eq 'tail') { $to = $size; $fr = [Math]::Max(0, $size - $x) }
elseif ($m -eq 'after') { $fr = [Math]::Min($a, $size); $to = [Math]::Min($size, $a + $x) }
else { $to = [Math]::Min($b, $size); $fr = [Math]::Max(0, $to - $x) }
$n = [int][Math]::Max(0, $to - $fr); $buf = New-Object byte[] $n; [void]$f.Seek($fr, 'Begin'); $r = 0
while ($r -lt $n) { $k = $f.Read($buf, $r, $n - $r); if ($k -le 0) { break }; $r += $k }
$f.Close()
if ($r -ne $n) { throw "Short read" }
$s = 0; $e = $r
if ($fr -gt 0 -and $m -ne 'after') { $i = if ($r -gt 0) { [Array]::IndexOf($buf, [byte]10, 0, $r) } else { -1 }; if ($i -lt 0) { $s = $e } else { $s = $i + 1 } }
$e = if ($r -gt 0) { [Array]::LastIndexOf($buf, [byte]10, $r - 1, $r) + 1 } else { 0 }
if ($m -eq 'tail' -and $e -lt $r -and $s -lt $r) {
  try {
    $last = [Text.Encoding]::UTF8.GetString($buf, $e, $r - $e)
    if ($last.Trim()) { $null = ConvertFrom-Json -InputObject $last -ErrorAction Stop; $e = $r }
  } catch { }
}
if ($s -gt $e) { $e = $s }
$t = [Text.Encoding]::UTF8.GetString($buf, $s, $e - $s)
$t = [regex]::Replace($t, '"data"\s*:\s*"[A-Za-z0-9+/=]{256,}"', '"data":""')
if ([Text.Encoding]::UTF8.GetByteCount($t) -gt 6291456) { throw "Oversized record" }
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
[Console]::Out.Write("$size $($fr + $s) $($fr + $e)`n" + $t)
