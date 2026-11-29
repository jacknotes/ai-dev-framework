# ============================================================
# ASCII-only bootstrap launcher (intentionally contains NO non-ASCII)
#
# WHY THIS FILE EXISTS
#   Windows PowerShell 5.1 decodes a .ps1 file WITHOUT a UTF-8 BOM using
#   the system ANSI code page (GBK on Chinese Windows). Any non-ASCII
#   character can then be misdecoded into an ASCII quote or brace, which
#   breaks parsing with errors that do NOT point at encoding at all.
#
#   Editing tools silently drop the BOM. That makes this a recurring,
#   self-inflicted failure: the very script that runs the self-check can
#   become unparseable, so the self-check cannot run to report the problem
#   (chicken-and-egg).
#
#   This launcher breaks that cycle permanently:
#     - it is pure ASCII, so it can never be broken by a missing BOM
#     - it repairs the BOM on every other .ps1 before running anything
#     - therefore "remember to check the BOM" is no longer required
#
# USAGE
#   powershell -ExecutionPolicy Bypass -File tools\run.ps1 verify
#   powershell -ExecutionPolicy Bypass -File tools\run.ps1 verify -Fix
#   powershell -ExecutionPolicy Bypass -File tools\run.ps1 new-project -Name demo -Stack react-python -Path D:\ai\demo
#   powershell -ExecutionPolicy Bypass -File tools\run.ps1 check
#
#   check  : only scan and repair BOMs, do not run anything
#   verify : repair BOMs, then run tools\verify-framework.ps1
#   <name> : repair BOMs, then run tools\<name>.ps1
# ============================================================
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string]$Target = 'verify',

    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Rest
)

$ErrorActionPreference = 'Stop'

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Utf8Bom = New-Object System.Text.UTF8Encoding($true)
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Get-Ps1Files {
    param([string]$BaseDir)
    @(Get-ChildItem $BaseDir -Recurse -File -Filter *.ps1 -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notmatch 'node_modules|[\\/]\.git[\\/]' })
}

function Test-HasBom {
    param([byte[]]$Bytes)
    return ($Bytes.Length -ge 3 -and $Bytes[0] -eq 0xEF -and $Bytes[1] -eq 0xBB -and $Bytes[2] -eq 0xBF)
}

function Test-HasNonAscii {
    param([byte[]]$Bytes)
    foreach ($b in $Bytes) {
        if ($b -gt 0x7F) { return $true }
    }
    return $false
}

# Repair BOM on every non-ASCII .ps1 under $Root.
# Returns: number repaired, number failed.
function Repair-AllBom {
    param([string]$BaseDir)

    $repaired = 0
    $failed = 0
    $files = Get-Ps1Files -BaseDir $BaseDir

    foreach ($f in $files) {
        $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
        if (Test-HasBom -Bytes $bytes) { continue }
        if (-not (Test-HasNonAscii -Bytes $bytes)) { continue }   # pure ASCII: BOM not required

        $rel = $f.FullName.Substring($BaseDir.Length + 1)
        try {
            # Decode strictly: if the file is not valid UTF-8 we must NOT
            # rewrite it, otherwise mojibake becomes permanent.
            $strict = New-Object System.Text.UTF8Encoding($false, $true)
            $text = $strict.GetString($bytes)
            $text = $text -replace "`r`n", "`n"   # .gitattributes requires LF
            [System.IO.File]::WriteAllText($f.FullName, $text, $Utf8Bom)

            # Verify by reading back from disk instead of trusting the write.
            $v = [System.IO.File]::ReadAllBytes($f.FullName)
            if (Test-HasBom -Bytes $v) {
                Write-Host "  [repaired] $rel" -ForegroundColor Yellow
                $repaired++
            } else {
                Write-Host "  [FAILED]   $rel (write did not take effect)" -ForegroundColor Red
                $failed++
            }
        } catch {
            Write-Host "  [FAILED]   $rel ($($_.Exception.Message))" -ForegroundColor Red
            $failed++
        }
    }
    return @{ Repaired = $repaired; Failed = $failed; Scanned = $files.Count }
}

Write-Host "==> BOM guard (ASCII-only launcher, cannot itself lose its BOM)" -ForegroundColor Cyan
Write-Host "    root: $Root" -ForegroundColor DarkGray

$result = Repair-AllBom -BaseDir $Root
Write-Host "    scanned=$($result.Scanned) repaired=$($result.Repaired) failed=$($result.Failed)" -ForegroundColor DarkGray

if ($result.Failed -gt 0) {
    Write-Host "!! BOM repair failed for $($result.Failed) file(s). Fix them manually before continuing." -ForegroundColor Red
    exit 1
}

if ($Target -eq 'check') {
    Write-Host "[run] BOM check complete (no script executed)." -ForegroundColor Green
    exit 0
}

# Map target to script file. Allow both "verify" and "verify-framework".
$candidates = @(
    (Join-Path $Root "tools\$Target.ps1"),
    (Join-Path $Root "tools\$Target-framework.ps1"),
    (Join-Path $Root "$Target.ps1")
)
$scriptPath = $null
foreach ($c in $candidates) {
    if (Test-Path $c) { $scriptPath = $c; break }
}
if (-not $scriptPath) {
    Write-Host "!! Cannot find script for target '$Target'." -ForegroundColor Red
    Write-Host "   Tried: $($candidates -join ', ')" -ForegroundColor DarkGray
    exit 2
}

Write-Host "[run] -> $($scriptPath.Substring($Root.Length + 1))" -ForegroundColor Cyan
if ($Rest -and $Rest.Count -gt 0) {
    Write-Host "[run]    args: $($Rest -join ' ')" -ForegroundColor DarkGray
}

# Invoke in a child process so exit codes and $LASTEXITCODE behave normally.
$argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath)
if ($Rest) { $argList += $Rest }

$exe = (Get-Process -Id $PID).Path
if (-not $exe -or $exe -notmatch 'powershell|pwsh') { $exe = 'powershell.exe' }

& $exe @argList
exit $LASTEXITCODE
