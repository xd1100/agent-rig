<#
  fsops.ps1 — Safe reversible file operations for Windows AI Agents (PowerShell 7+).

  Usage (preview by default; pass -Execute to apply):
    pwsh -File extras/windows/fsops.ps1 quarantine <path>... [-Reason "..."] [-Agent name] [-Execute]
    pwsh -File extras/windows/fsops.ps1 move <src> -Dest <dst> [-Reason "..."] [-Agent name] [-Execute]
    pwsh -File extras/windows/fsops.ps1 undo -Batch <batchId> [-Execute]
    pwsh -File extras/windows/fsops.ps1 list [-Batch <batchId>] [-Last 20]
    pwsh -File extras/windows/fsops.ps1 purge [-OlderThanDays 30 | -Batch <batchId>] [-Execute]

  Env overrides (zero hardcoded personal paths):
    FSOPS_HOME   : journal directory (default: $env:LOCALAPPDATA\agent-rig\fsops)
    FSOPS_QROOT  : override quarantine root directory (optional; default: <drive>:\_quarantine)
    FSOPS_CONFIG : optional JSON file with { hardExact: [], hardTree: [], softTree: [] }
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [ValidateSet('quarantine', 'move', 'undo', 'list', 'purge', 'help')]
  [string]$Action = 'help',
  [Parameter(Position = 1, ValueFromRemainingArguments = $true)]
  [string[]]$Paths,
  [string]$Dest,
  [string]$Batch,
  [string]$Reason = '',
  [string]$Agent = $(if ($env:FSOPS_AGENT) { $env:FSOPS_AGENT } else { 'unknown' }),
  [int]$OlderThanDays = 30,
  [int]$Last = 20,
  [switch]$AllowProtected,
  [switch]$Execute
)

$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'fsops requires PowerShell 7 (pwsh).' }

$DefaultHome = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'agent-rig\fsops' } else { Join-Path ([IO.Path]::GetTempPath()) 'agent-rig-fsops' }
$JournalDir = if ($env:FSOPS_HOME) { $env:FSOPS_HOME } else { $DefaultHome }
$Journal = Join-Path $JournalDir 'journal.jsonl'
$Utf8 = New-Object System.Text.UTF8Encoding($false)

function Resolve-Full([string]$p) {
  $f = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($p)
  $f = [IO.Path]::GetFullPath($f)
  if ($f.Length -gt 3) { $f = $f.TrimEnd('\') }
  return $f
}

# ---------- Default OS safety boundaries + optional external JSON config ----------
$HardExact = @($env:USERPROFILE) | Where-Object { $_ }
if ($env:USERPROFILE) { $HardExact += (Join-Path $env:USERPROFILE 'Desktop') }
$HardTree = @($env:SystemRoot, $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramData, $JournalDir) | Where-Object { $_ }
$SoftTree = @()

if ($env:FSOPS_CONFIG -and (Test-Path -LiteralPath $env:FSOPS_CONFIG)) {
  $cfg = Get-Content -LiteralPath $env:FSOPS_CONFIG -Raw -Encoding utf8 | ConvertFrom-Json
  if ($cfg.hardExact) { $HardExact += @($cfg.hardExact) }
  if ($cfg.hardTree) { $HardTree += @($cfg.hardTree) }
  if ($cfg.softTree) { $SoftTree += @($cfg.softTree) }
}

# Normalize all protection boundaries (expands Windows 8.3 short paths such as RUNNER~1 and trailing/forward slashes)
$HardExact = @($HardExact | Where-Object { $_ } | ForEach-Object { Resolve-Full $_ })
$HardTree  = @($HardTree  | Where-Object { $_ } | ForEach-Object { Resolve-Full $_ })
$SoftTree  = @($SoftTree  | Where-Object { $_ } | ForEach-Object { Resolve-Full $_ })
function Test-Under([string]$full, [string]$base) {
  if (-not $base) { return $false }
  return ($full.TrimEnd('\') + '\').StartsWith($base.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)
}
function Find-Reparse([string]$full) {
  $cur = $full
  while ($cur) {
    if (Test-Path -LiteralPath $cur) {
      $it = Get-Item -LiteralPath $cur -Force
      if ($it.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $cur }
    }
    $parent = [IO.Path]::GetDirectoryName($cur)
    if (-not $parent -or $parent -eq $cur) { break }
    $cur = $parent
  }
  return $null
}
function Get-QRoot([string]$full) {
  if ($env:FSOPS_QROOT) { return (Resolve-Full $env:FSOPS_QROOT) }
  return (Join-Path ([IO.Path]::GetPathRoot($full)) '_quarantine')
}
function Get-QDest([string]$full, [string]$batchId) {
  $root = [IO.Path]::GetPathRoot($full)
  return (Join-Path (Join-Path (Get-QRoot $full) $batchId) $full.Substring($root.Length))
}
function Get-BlockReason([string]$full) {
  $root = [IO.Path]::GetPathRoot($full)
  if (-not $root -or $root -notmatch '^[A-Za-z]:\\$') { return 'Only local drive-letter paths are supported' }
  if ($full.TrimEnd('\') -ieq $root.TrimEnd('\')) { return 'Refusing to operate on drive root' }
  foreach ($b in $HardExact) { if ($b -and $full -ieq $b.TrimEnd('\')) { return "Refusing to operate on protected root directory: $b" } }
  foreach ($b in $HardTree) { if (Test-Under $full $b) { return "Target is inside hard-protected tree: $b" } }
  $qroot = Get-QRoot $full
  if ((Test-Under $full $qroot) -or ($full -imatch '^[A-Za-z]:\\_quarantine(\\|$)')) {
    return 'Target is inside quarantine directory (use undo or purge)'
  }
  if (-not $AllowProtected) {
    foreach ($b in $SoftTree) { if (Test-Under $full $b) { return "Target is inside soft-protected tree (requires user consent + -AllowProtected): $b" } }
  }
  $rp = Find-Reparse $full
  if ($rp) { return "Path traverses a junction/symlink: $rp (use canonical target path instead)" }
  return $null
}

# ---------- Helpers ----------
function Measure-Target([string]$full) {
  $it = Get-Item -LiteralPath $full -Force
  if ($it.PSIsContainer) {
    $files = @(Get-ChildItem -LiteralPath $full -Recurse -Force -File -ErrorAction SilentlyContinue)
    $rps = @(Get-ChildItem -LiteralPath $full -Recurse -Force -Attributes ReparsePoint -ErrorAction SilentlyContinue)
    $sum = ($files | Measure-Object -Property Length -Sum).Sum
    return [pscustomobject]@{ type = 'dir'; files = $files.Count; bytes = [int64]$sum; reparse = $rps.Count }
  }
  return [pscustomobject]@{ type = 'file'; files = 1; bytes = [int64]$it.Length; reparse = 0 }
}
function Format-Size([int64]$b) {
  if ($b -ge 1GB) { return '{0:N2} GB' -f ($b / 1GB) }
  if ($b -ge 1MB) { return '{0:N1} MB' -f ($b / 1MB) }
  if ($b -ge 1KB) { return '{0:N1} KB' -f ($b / 1KB) }
  return "$b B"
}
function New-BatchId {
  $a = ($Agent -replace '[^A-Za-z0-9_-]', '')
  if (-not $a) { $a = 'unknown' }
  return '{0:yyyyMMdd-HHmmss}-{1}-{2}' -f (Get-Date), $a, ([guid]::NewGuid().ToString('N').Substring(0, 4))
}
function Initialize-QRoot([string]$qroot) {
  if (-not (Test-Path -LiteralPath $qroot)) {
    $d = [IO.Directory]::CreateDirectory($qroot)
    if (-not $env:FSOPS_QROOT) {
      $d.Attributes = $d.Attributes -bor [IO.FileAttributes]::Hidden
    }
  }
}
function Move-Raw([string]$src, [string]$dst) {
  [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dst))
  if ((Get-Item -LiteralPath $src -Force).PSIsContainer) { [IO.Directory]::Move($src, $dst) }
  else { [IO.File]::Move($src, $dst) }
}
function Write-Record($rec, [string]$manifestDir) {
  if (-not (Test-Path -LiteralPath $JournalDir)) { [void][IO.Directory]::CreateDirectory($JournalDir) }
  $line = ($rec | ConvertTo-Json -Compress -Depth 5) + "`n"
  [IO.File]::AppendAllText($Journal, $line, $Utf8)
  if ($manifestDir) {
    [void][IO.Directory]::CreateDirectory($manifestDir)
    [IO.File]::AppendAllText((Join-Path $manifestDir '_fsops-manifest.jsonl'), $line, $Utf8)
  }
}
function Read-Journal {
  if (-not (Test-Path -LiteralPath $Journal)) { return @() }
  return @(Get-Content -LiteralPath $Journal -Encoding utf8 | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
}
function New-Record([string]$op, [string]$batchId, [string]$src, [string]$dst, $m, [string]$ref = '') {
  return [ordered]@{
    ts = (Get-Date).ToString('o'); batch = $batchId; op = $op; agent = $Agent; reason = $Reason
    src = $src; dst = $dst; type = $m.type; files = $m.files; bytes = $m.bytes; ref = $ref
  }
}
function Assert-Same($before, [string]$path, [string]$what) {
  $after = Measure-Target $path
  if ($after.files -ne $before.files -or $after.bytes -ne $before.bytes) {
    throw "$what integrity mismatch: before $($before.files) files/$($before.bytes) B, after $($after.files) files/$($after.bytes) B ($path)"
  }
}
function Stop-WithErrors([string[]]$errs) {
  Write-Host "`n[REJECTED] Pre-check failed; zero files were touched:" -ForegroundColor Red
  $errs | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
  exit 2
}
function Show-PreviewHint { Write-Host "`n[PREVIEW] Dry-run only; zero files were modified. Pass -Execute to apply." -ForegroundColor Yellow }

# ---------- Actions ----------
function Invoke-Quarantine {
  if (-not $Paths) { throw 'Usage: fsops quarantine <path>... [-Reason "..."] [-Execute]' }
  $errs = @(); $plan = @(); $batchId = New-BatchId
  foreach ($p in $Paths) {
    $full = Resolve-Full $p
    if (-not (Test-Path -LiteralPath $full)) { $errs += "Not found: $full"; continue }
    $why = Get-BlockReason $full
    if ($why) { $errs += "$full -> $why"; continue }
    if ($plan | Where-Object { (Test-Under $full $_.src) -or (Test-Under $_.src $full) }) { $errs += "Overlaps with another path in batch: $full"; continue }
    $m = Measure-Target $full
    $plan += [pscustomobject]@{ src = $full; dst = (Get-QDest $full $batchId); m = $m }
  }
  if ($errs) { Stop-WithErrors $errs }
  Write-Host "BATCH=$batchId ($($plan.Count) item(s)):"
  $plan | ForEach-Object { '{0,-5} {1,8} files {2,10}  {3}' -f $_.m.type, $_.m.files, (Format-Size $_.m.bytes), $_.src } | Write-Host
  if (-not $Execute) { Show-PreviewHint; return }
  foreach ($x in $plan) {
    $qroot = Get-QRoot $x.src; Initialize-QRoot $qroot
    Move-Raw $x.src $x.dst
    if (Test-Path -LiteralPath $x.src) { throw "Source still exists after quarantine move: $($x.src)" }
    Assert-Same $x.m $x.dst 'quarantine'
    Write-Record (New-Record 'quarantine' $batchId $x.src $x.dst $x.m) (Join-Path $qroot $batchId)
    Write-Host "  [OK] $($x.src)" -ForegroundColor Green
  }
  Write-Host "`nDone. Undo: fsops undo -Batch $batchId -Execute" -ForegroundColor Green
}

function Invoke-Move {
  if (-not $Paths -or $Paths.Count -ne 1 -or -not $Dest) { throw 'Usage: fsops move <src> -Dest <dst> [-Execute]' }
  $src = Resolve-Full $Paths[0]
  if (-not (Test-Path -LiteralPath $src)) { Stop-WithErrors @("Not found: $src") }
  $why = Get-BlockReason $src; if ($why) { Stop-WithErrors @("$src -> $why") }
  $dst = Resolve-Full $Dest
  if ((Test-Path -LiteralPath $dst) -and (Get-Item -LiteralPath $dst -Force).PSIsContainer) { $dst = Join-Path $dst (Split-Path -Leaf $src) }
  if (Test-Path -LiteralPath $dst) { Stop-WithErrors @("Destination already exists (refusing to overwrite): $dst") }
  $why = Get-BlockReason $dst; if ($why) { Stop-WithErrors @("Destination $dst -> $why") }
  if (Test-Under $dst $src) { Stop-WithErrors @('Cannot move a directory into itself') }
  $m = Measure-Target $src
  $cross = [IO.Path]::GetPathRoot($src) -ine [IO.Path]::GetPathRoot($dst)
  if ($cross -and $m.reparse -gt 0) { Stop-WithErrors @("Cross-drive move contains $($m.reparse) junction(s)/symlink(s): $src") }
  $batchId = New-BatchId
  Write-Host "BATCH=$batchId ($($m.type), $($m.files) files, $(Format-Size $m.bytes))"
  Write-Host "  FROM: $src"; Write-Host "  TO  : $dst"
  if (-not $Execute) { Show-PreviewHint; return }
  if (-not $cross) {
    Move-Raw $src $dst
    Assert-Same $m $dst 'move'
    Write-Record (New-Record 'move' $batchId $src $dst $m) $null
  } else {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dst))
    if ($m.type -eq 'dir') {
      $null = & robocopy $src $dst /E /COPY:DAT /DCOPY:DAT /XJ /R:1 /W:1 /NFL /NDL /NP /NJH /NJS
    } else {
      $tmpDir = Join-Path ([IO.Path]::GetDirectoryName($dst)) ('.fsops-tmp-' + $batchId)
      $null = & robocopy ([IO.Path]::GetDirectoryName($src)) $tmpDir (Split-Path -Leaf $src) /COPY:DAT /R:1 /W:1 /NFL /NDL /NP /NJH /NJS
      if ($LASTEXITCODE -lt 8) { [IO.File]::Move((Join-Path $tmpDir (Split-Path -Leaf $src)), $dst); [IO.Directory]::Delete($tmpDir) }
    }
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed (exit $LASTEXITCODE); source untouched." }
    Assert-Same $m $dst 'cross-drive copy'
    Write-Record (New-Record 'copy' $batchId $src $dst $m) $null
    $qroot = Get-QRoot $src; Initialize-QRoot $qroot
    $q = Get-QDest $src $batchId
    Move-Raw $src $q
    Assert-Same $m $q 'source quarantine'
    Write-Record (New-Record 'quarantine' $batchId $src $q $m) (Join-Path $qroot $batchId)
  }
  Write-Host "`nDone. Undo: fsops undo -Batch $batchId -Execute" -ForegroundColor Green
}

function Invoke-Undo {
  if (-not $Batch) { throw 'Usage: fsops undo -Batch <batchId> [-Execute]' }
  $all = Read-Journal
  if ($all | Where-Object { $_.ref -eq $Batch }) { Stop-WithErrors @("Batch $Batch was already undone") }
  $recs = @($all | Where-Object { $_.batch -eq $Batch -and $_.op -in @('quarantine', 'move', 'copy') })
  if (-not $recs) { Stop-WithErrors @("Batch not found in journal: $Batch") }
  [array]::Reverse($recs)
  $errs = @()
  foreach ($r in $recs) {
    if ($r.op -eq 'copy') { if (-not (Test-Path -LiteralPath $r.dst)) { $errs += "Copy missing: $($r.dst)" }; continue }
    if (-not (Test-Path -LiteralPath $r.dst)) { $errs += "Quarantined/moved item missing: $($r.dst)" }
    if (Test-Path -LiteralPath $r.src) { $errs += "Original path already occupied (refusing to overwrite): $($r.src)" }
  }
  if ($errs) { Stop-WithErrors $errs }
  $newId = New-BatchId
  Write-Host "UNDO BATCH=$Batch (new batch $newId):"
  if (-not $Execute) { Show-PreviewHint; return }
  foreach ($r in $recs) {
    if ($r.op -eq 'copy') {
      $m = Measure-Target $r.dst
      $qroot = Get-QRoot $r.dst; Initialize-QRoot $qroot
      $q = Get-QDest $r.dst $newId
      Move-Raw $r.dst $q
      Write-Record (New-Record 'quarantine' $newId $r.dst $q $m $Batch) (Join-Path $qroot $newId)
    } else {
      $m = Measure-Target $r.dst
      Move-Raw $r.dst $r.src
      Assert-Same $m $r.src 'undo'
      Write-Record (New-Record 'undo' $newId $r.dst $r.src $m $Batch) $null
    }
    Write-Host "  [OK] $($r.src)" -ForegroundColor Green
  }
  Write-Host "`nUndo complete." -ForegroundColor Green
}

function Invoke-List {
  $all = Read-Journal
  if (-not $all) { Write-Host 'Journal is empty.'; return }
  if ($Batch) {
    $all | Where-Object { $_.batch -eq $Batch -or $_.ref -eq $Batch } |
      Format-Table @{n = 'Time'; e = { ([datetime]$_.ts).ToString('MM-dd HH:mm') } }, op, @{n = 'Size'; e = { Format-Size $_.bytes } }, src, dst -Wrap -AutoSize
    return
  }
  $undone = @($all | Where-Object { $_.ref } | ForEach-Object { $_.ref })
  $all | Group-Object batch | Select-Object -Last $Last | ForEach-Object {
    $g = $_.Group
    [pscustomobject]@{
      Batch = $_.Name; Time = ([datetime]$g[0].ts).ToString('MM-dd HH:mm'); Ops = (($g.op | Select-Object -Unique) -join '+')
      Items = $g.Count; Size = Format-Size ([int64](($g | Measure-Object bytes -Sum).Sum)); Undone = $(if ($_.Name -in $undone) { 'yes' } else { '' })
      Reason = $g[0].reason
    }
  } | Format-Table -AutoSize -Wrap
}

function Invoke-Purge {
  $roots = if ($env:FSOPS_QROOT) {
    @(Resolve-Full $env:FSOPS_QROOT) | Where-Object { Test-Path -LiteralPath $_ }
  } else {
    Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Root -match '^[A-Za-z]:\\$' } | ForEach-Object { Join-Path $_.Root '_quarantine' } | Where-Object { Test-Path -LiteralPath $_ }
  }
  $cut = (Get-Date).AddDays(-$OlderThanDays)
  $targets = foreach ($r in $roots) {
    Get-ChildItem -LiteralPath $r -Directory -Force | Where-Object {
      if ($_.Name -notmatch '^(\d{8}-\d{6})-') { $false }
      elseif ($Batch) { $_.Name -eq $Batch }
      else { [datetime]::ParseExact($Matches[1], 'yyyyMMdd-HHmmss', $null) -lt $cut }
    }
  }
  if (-not $targets) { Write-Host 'No matching quarantine batches.'; return }
  $rows = $targets | ForEach-Object { [pscustomobject]@{ path = $_.FullName; m = (Measure-Target $_.FullName) } }
  Write-Host '[PERMANENT DELETE] The following batches will be permanently deleted:' -ForegroundColor Red
  $rows | ForEach-Object { '{0,8} files {1,10}  {2}' -f $_.m.files, (Format-Size $_.m.bytes), $_.path } | Write-Host
  if (-not $Execute) { Show-PreviewHint; return }
  foreach ($x in $rows) {
    Get-ChildItem -LiteralPath $x.path -Recurse -Force -ErrorAction SilentlyContinue | ForEach-Object {
      try { if ($_.Attributes -band [IO.FileAttributes]::ReadOnly) { $_.Attributes = $_.Attributes -band (-bnot [IO.FileAttributes]::ReadOnly) } } catch {}
    }
    [IO.Directory]::Delete($x.path, $true)
    if (Test-Path -LiteralPath $x.path) { throw "Failed to purge directory: $($x.path)" }
    Write-Record (New-Record 'purge' (Split-Path -Leaf $x.path) $x.path '' $x.m) $null
    Write-Host "  [PURGED] $($x.path)"
  }
}

switch ($Action) {
  'quarantine' { Invoke-Quarantine }
  'move' { Invoke-Move }
  'undo' { Invoke-Undo }
  'list' { Invoke-List }
  'purge' { Invoke-Purge }
  default { (Get-Content -LiteralPath $PSCommandPath -TotalCount 16 -Encoding utf8) -join "`n" | Write-Host }
}
