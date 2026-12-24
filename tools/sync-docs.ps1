<#
.SYNOPSIS
    文档同步门禁：把 README / CHANGELOG 对齐到「最新 git tag」这一唯一事实源。

.DESCRIPTION
    问题（真实事故，本仓库自己踩的）：
      README 头部写「版本：v1.4.1」，而 `git tag` 最新已是 v1.4.2。
      版本号靠人手工维护、tag 由 git 记录，两者必然分叉；更糟的是
      **没有任何检查会因此变红**，所以漂移可以无声地活很久。

    本脚本不发明"文档里的版本"，而是从 git 推导，让版本号只有一个来源：

      1. README 版本行           ← 最新可达 tag（AUTO-SYNC:version 区块）
      2. README §5 状态标题       ← 最新可达 tag（AUTO-SYNC:status 区块）
      3. CHANGELOG 有 [Unreleased] 段落
      4. CHANGELOG 有最新 tag 的版本条目（可从 tag 注释自动生成草稿）
      5. README 提到了仓库里实际存在的顶层目录 / docs / tools / templates /
         scaffold / prompts / deploy 脚本 / .github 文件
         （防止"新增了工具但 README 的目录地图没更新"这类漂移）

    模式：
      默认     只检查：有漂移 → 逐条列出 → exit 1（pre-push 钩子与 CI 用这个）
      -Fix     自动修复 1~4（可从 git 安全推导的部分）；第 5 项只报告，
               因为它需要人/AI 判断"这句话该写在哪"——脚本不编造文档。

    为什么不让脚本连第 5 项也自动写：自动往目录地图里插行会生成读不懂的文案，
    而"看起来对但说不通"的文档比缺失更糟。所以脚本负责**发现**与**机械修复**，
    语义补充留给 agent（见 AGENTS.md §3）。

.PARAMETER Fix
    自动修复可从 git 安全推导的部分（版本号 / 状态标题 / CHANGELOG 草稿）。
    不传则为只检查模式，不写任何文件。

.PARAMETER Version
    覆盖"最新 tag"的版本号（发布前预写用，如 -Version 1.5.0）。
    正常推送流程不需要它；只有"先提交文档、再打 tag"的发版场景才用。

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File tools\sync-docs.ps1

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File tools\sync-docs.ps1 -Fix

.NOTES
    退出码：0 = 一致；1 = 仍有漂移；2 = 环境错误（非 git 仓库 / 缺文件）。
#>
[CmdletBinding()]
param(
    [switch]$Fix,
    [string]$Version
)

$ErrorActionPreference = 'Stop'

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$ReadmePath = Join-Path $Root 'README.md'
$ChangelogPath = Join-Path $Root 'CHANGELOG.md'

$problems = New-Object System.Collections.ArrayList
$fixes = New-Object System.Collections.ArrayList
$notes = New-Object System.Collections.ArrayList

function Add-Problem([string]$m) { [void]$problems.Add($m) }
function Add-Fix([string]$m) { [void]$fixes.Add($m) }
function Add-Note([string]$m) { [void]$notes.Add($m) }

# ---------------------------------------------------------------- 文件读写
# 只改内容，不改文件既有编码习惯：README / CHANGELOG 是无 BOM 的 CRLF，
# 写回时保持原样。BOM 与换行符本身由 tools/verify-framework.ps1 负责检查。
function Read-TextFile {
    param([string]$Path)
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    $bom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
    $text = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
    $eol = "`n"
    if ($text -match "`r`n") { $eol = "`r`n" }
    return [pscustomobject]@{ Text = $text; Bom = $bom; Eol = $eol }
}

function Write-TextFile {
    param([string]$Path, [string]$Text, [bool]$Bom)
    [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($Bom)))
}

function Invoke-Git {
    param([string[]]$GitArgs)
    $out = & git -C $Root @GitArgs 2>&1
    $code = $LASTEXITCODE
    $lines = @()
    foreach ($o in $out) { $lines += [string]$o }
    return [pscustomobject]@{ Code = $code; Lines = $lines }
}

function ConvertTo-TagVersion {
    param([string]$Tag)
    if ($Tag -match '^[vV](\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z][0-9A-Za-z.\-]*))?$') {
        return [pscustomobject]@{
            Tag   = $Tag
            Major = [int]$Matches[1]
            Minor = [int]$Matches[2]
            Patch = [int]$Matches[3]
            Pre   = $Matches[4]
        }
    }
    return $null
}

function Normalize-Body([string]$s) {
    if ($null -eq $s) { return '' }
    return ((($s -split "`r?`n") -join "`n").Trim())
}

function Get-BlockBody {
    param([string]$Text, [string]$Name)
    $begin = "<!-- AUTO-SYNC:BEGIN $Name -->"
    $end = "<!-- AUTO-SYNC:END $Name -->"
    $m = [regex]::Match($Text, [regex]::Escape($begin) + '(?s)(.*?)' + [regex]::Escape($end))
    if (-not $m.Success) { return $null }
    return $m.Groups[1].Value
}

function Set-BlockBody {
    param([string]$Text, [string]$Name, [string]$Body, [string]$Eol)
    $begin = "<!-- AUTO-SYNC:BEGIN $Name -->"
    $end = "<!-- AUTO-SYNC:END $Name -->"
    $norm = Normalize-Body $Body
    $norm = ($norm -split "`n") -join $Eol
    $replacement = $begin + $Eol + $norm + $Eol + $end
    $pattern = [regex]::Escape($begin) + '(?s).*?' + [regex]::Escape($end)
    if (-not [regex]::IsMatch($Text, $pattern)) { return $null }
    $evaluator = [System.Text.RegularExpressions.MatchEvaluator] { param($m) $replacement }
    return [regex]::Replace($Text, $pattern, $evaluator)
}

# ---------------------------------------------------------------- 环境检查
Write-Host "==> 文档同步检查（事实源：最新 git tag）" -ForegroundColor Cyan
Write-Host "    仓库: $Root"

$probe = Invoke-Git @('rev-parse', '--git-dir')
if ($probe.Code -ne 0) {
    Write-Host "[错误] 不是 git 仓库，无法判定最新 tag。" -ForegroundColor Red
    exit 2
}

# ---------------------------------------------------------------- 版本推导
$allTags = @()
foreach ($t in (Invoke-Git @('tag', '--list', 'v*')).Lines) { if ($t.Trim()) { $allTags += $t.Trim() } }

$mergedTags = @()
foreach ($t in (Invoke-Git @('tag', '--merged', 'HEAD', '--list', 'v*')).Lines) { if ($t.Trim()) { $mergedTags += $t.Trim() } }

$parsed = @()
foreach ($t in $mergedTags) {
    $v = ConvertTo-TagVersion $t
    if ($v) { $parsed += $v }
}

$latest = $null
$prev = $null
if ($parsed.Count -gt 0) {
    $sorted = @($parsed | Sort-Object -Property Major, Minor, Patch -Descending)
    $latest = $sorted[0]
    if ($sorted.Count -gt 1) { $prev = $sorted[1] }
}

$expected = ''
if ($Version) {
    $expected = ($Version -replace '^[vV]', '').Trim()
} elseif ($latest) {
    $expected = "$($latest.Major).$($latest.Minor).$($latest.Patch)"
    if ($latest.Pre) { $expected = "$expected-$($latest.Pre)" }
}

if (-not $expected) {
    Add-Note "仓库还没有 v* 标签，跳过版本一致性检查（首次发版后自动生效）"
} else {
    Add-Note "最新可达 tag: $(if ($latest) { $latest.Tag } else { '（无，使用 -Version 覆盖）' }) → 期望版本 v$expected"
}

# tag 存在但不可达：不是"没有 tag"，而是真的有问题，必须报出来
if ($allTags.Count -gt 0 -and $parsed.Count -eq 0) {
    Add-Problem "存在 v* tag（$($allTags -join ', ')），但没有一个可从 HEAD 到达——版本判定会失效"
}

# ---------------------------------------------------------------- README 区块
$readme = $null
$readmeText = ''
if (-not (Test-Path $ReadmePath)) {
    Add-Problem "README.md 不存在"
} else {
    $readme = Read-TextFile $ReadmePath
    $readmeText = $readme.Text
    $readmeDirty = $false

    if ($expected) {
        $verBody = "> **版本**：v$expected ← 自动同步自最新 git tag（``tools/sync-docs.ps1`` 生成，勿手改）"
        $cur = Get-BlockBody $readmeText 'version'
        if ($null -eq $cur) {
            Add-Problem "README 缺少 AUTO-SYNC:version 区块（版本号无法自动同步）"
        } elseif ((Normalize-Body $cur) -ne (Normalize-Body $verBody)) {
            $shown = ''
            $mm = [regex]::Match($cur, 'v\d+\.\d+\.\d+[0-9A-Za-z.\-]*')
            if ($mm.Success) { $shown = $mm.Value } else { $shown = (Normalize-Body $cur) }
            if ($Fix) {
                $readmeText = Set-BlockBody $readmeText 'version' $verBody $readme.Eol
                $readmeDirty = $true
                Add-Fix "README 版本行：$shown → v$expected"
            } else {
                Add-Problem "README 版本行与最新 tag 不一致（文档写 $shown，最新 tag 是 v$expected）"
            }
        }

        $statusBody = "## 5. 当前状态（v$expected）"
        $cur2 = Get-BlockBody $readmeText 'status'
        if ($null -eq $cur2) {
            Add-Problem "README 缺少 AUTO-SYNC:status 区块（§5 标题无法自动同步）"
        } elseif ((Normalize-Body $cur2) -ne (Normalize-Body $statusBody)) {
            $shown2 = (Normalize-Body $cur2)
            if ($Fix) {
                $readmeText = Set-BlockBody $readmeText 'status' $statusBody $readme.Eol
                $readmeDirty = $true
                Add-Fix "README §5 标题：$shown2 → $statusBody"
            } else {
                Add-Problem "README §5 标题与最新 tag 不一致（当前：$shown2）"
            }
        }
    }

    if ($Fix -and $readmeDirty) {
        Write-TextFile $ReadmePath $readmeText $readme.Bom
    }
}

# ---------------------------------------------------------------- CHANGELOG
$cl = $null
$clText = ''
if (-not (Test-Path $ChangelogPath)) {
    Add-Problem "CHANGELOG.md 不存在"
} else {
    $cl = Read-TextFile $ChangelogPath
    $clText = $cl.Text
    $clDirty = $false
    $eol = $cl.Eol

    $versions = @()
    foreach ($m in [regex]::Matches($clText, '(?m)^##\s+\[([^\]]+)\]')) { $versions += $m.Groups[1].Value }

    $hasUnreleased = ($versions -contains 'Unreleased')
    if (-not $hasUnreleased) {
        if ($Fix) {
            $lines = @($clText -split "`r?`n")
            $idx = -1
            for ($i = 0; $i -lt $lines.Count; $i++) {
                if ($lines[$i] -match '^##\s+\[') { $idx = $i; break }
            }
            $block = @('## [Unreleased]', '', '### Added', '- （待补写：把本次未发布的变更写在这里）', '')
            if ($idx -lt 0) {
                $lines = @($lines + @('') + $block)
            } else {
                $head = @()
                if ($idx -gt 0) { $head = $lines[0..($idx - 1)] }
                $tail = @()
                if ($idx -le $lines.Count - 1) { $tail = $lines[$idx..($lines.Count - 1)] }
                $lines = @($head + $block + $tail)
            }
            $clText = (($lines) -join $eol)
            $clDirty = $true
            Add-Fix "CHANGELOG 补上 [Unreleased] 段落"
        } else {
            Add-Problem "CHANGELOG 缺少 [Unreleased] 段落（未发布的变更无处记录）"
        }
    }

    if ($expected -and ($versions -notcontains $expected)) {
        if ($Fix) {
            # ---- 生成发布条目草稿 ----
            # 内容只取"已经存在的事实"：tag 注释或提交记录，绝不编造。
            $tagName = ''
            if ($latest -and "$($latest.Major).$($latest.Minor).$($latest.Patch)$(if ($latest.Pre) { '-' + $latest.Pre } else { '' })" -eq $expected) {
                $tagName = $latest.Tag
            }

            $date = (Get-Date).ToString('yyyy-MM-dd')
            $bodyLines = New-Object System.Collections.ArrayList

            if ($tagName) {
                $metaRes = Invoke-Git @('for-each-ref', "refs/tags/$tagName", '--format=%(creatordate:short)')
                if ($metaRes.Code -eq 0 -and $metaRes.Lines.Count -gt 0 -and $metaRes.Lines[0].Trim()) {
                    $date = $metaRes.Lines[0].Trim()
                }
                $annRes = Invoke-Git @('for-each-ref', "refs/tags/$tagName", '--format=%(contents)')
                $annLines = @()
                if ($annRes.Code -eq 0) { $annLines = $annRes.Lines }
                if ($annLines.Count -gt 1) {
                    $rest = @($annLines[1..($annLines.Count - 1)])
                    while ($rest.Count -gt 0 -and -not $rest[0].Trim()) {
                        $rest = @($rest[1..($rest.Count - 1)])
                    }
                    while ($rest.Count -gt 0 -and -not $rest[$rest.Count - 1].Trim()) {
                        $rest = @($rest[0..($rest.Count - 2)])
                    }
                    if ($rest.Count -gt 0) {
                        [void]$bodyLines.Add("> 本节由 ``tools/sync-docs.ps1`` 从 tag ``$tagName`` 的注释自动生成，**未经人工润色**。")
                        [void]$bodyLines.Add('> 有实质变更请润色文字，但不要改版本号与日期——门禁据此判定。')
                        [void]$bodyLines.Add('')
                        foreach ($l in $rest) { [void]$bodyLines.Add($l.TrimEnd()) }
                    }
                }
            }

            if ($bodyLines.Count -eq 0) {
                # 无 tag 注释（轻量 tag 或发版前预写）：退化为提交列表，仍是事实
                $range = 'HEAD'
                if ($prev) { $range = "$($prev.Tag)..HEAD" }
                $logRes = Invoke-Git @('log', '--no-merges', '--pretty=format:- %h %s', '-n', '20', $range)
                [void]$bodyLines.Add("> 本节由 ``tools/sync-docs.ps1`` 从提交记录（``$range``）自动生成，**未经人工润色**。")
                [void]$bodyLines.Add('> 有实质变更请润色文字，但不要改版本号与日期——门禁据此判定。')
                [void]$bodyLines.Add('')
                if ($logRes.Code -eq 0 -and $logRes.Lines.Count -gt 0) {
                    foreach ($l in $logRes.Lines) { if ($l.Trim()) { [void]$bodyLines.Add($l.TrimEnd()) } }
                } else {
                    [void]$bodyLines.Add('- （无提交记录）')
                }
            }

            $entry = New-Object System.Collections.ArrayList
            [void]$entry.Add("## [$expected] - $date")
            [void]$entry.Add('')
            foreach ($l in $bodyLines) { [void]$entry.Add($l) }
            [void]$entry.Add('')

            $lines = @($clText -split "`r?`n")
            $idx = -1
            for ($i = 0; $i -lt $lines.Count; $i++) {
                if ($lines[$i] -match '^##\s+\[(?!Unreleased\])') { $idx = $i; break }
            }
            if ($idx -lt 0) {
                $lines = @($lines + @('') + $entry)
            } else {
                $head = @()
                if ($idx -gt 0) { $head = $lines[0..($idx - 1)] }
                $tail = @($lines[$idx..($lines.Count - 1)])
                $lines = @($head + $entry + $tail)
            }
            $clText = ($lines -join $eol)
            $clDirty = $true
            Add-Fix "CHANGELOG 补上 [$expected] 条目（由 tag 注释 / 提交记录生成草稿）"
        } else {
            Add-Problem "CHANGELOG 缺少 [$expected] 条目（最新 tag 已发布，但变更日志里没有它）"
        }
    }

    if ($Fix -and $clDirty) {
        Write-TextFile $ChangelogPath $clText $cl.Bom
    }
}

# ---------------------------------------------------------------- README 覆盖度
# 这一项只报告、不自动修：往目录地图里自动插行会写出读不懂的文案，
# "看起来对但说不通"的文档比缺失更糟。语义补充由 agent 完成（见 AGENTS.md §3）。
#
# 只在【框架仓库】里做这项检查。
# 为什么：本检查的判据是"README 的目录地图必须提到仓库里每个资产"，
#   这个约定只有框架仓库的 README 才有——它是一张资产清单。
#   生成的项目继承的是【模板 README】（讲 frontend/backend/scripts 的目录结构），
#   但 new-project 又往项目里放了 pipeline/ prompts/ tools/ .githooks/ 等框架资产，
#   于是本检查会在项目里报一堆"README 未提及 prompts/xxx"——项目一推送就被 pre-push 拦住。
#   实测确认过这个误拦（生成 react-python 项目后直接跑 sync-docs，exit=1）。
#   判据用"是否存在 templates/ 目录"：那是框架仓库独有的（项目生成时不会复制它）。
$isFrameworkRepo = Test-Path (Join-Path $Root 'templates')
if (-not $isFrameworkRepo) {
    Write-Host "  提示：当前是【项目仓库】（无 templates/），跳过 README 目录地图检查" -ForegroundColor DarkGray
    Write-Host "        该项只适用于框架仓库——项目 README 讲的是代码结构，不是资产清单。" -ForegroundColor DarkGray
}
if ($readmeText -and $isFrameworkRepo) {
    $targets = New-Object System.Collections.ArrayList
    # .screenshots 是 IDE/工具截图缓存目录（非仓库资产），不能要求写进 README 目录地图
    $excludeTop = @('.git', 'sandbox', 'node_modules', '.local-env', '.screenshots')

    foreach ($e in (Get-ChildItem $Root -Force | Where-Object { $excludeTop -notcontains $_.Name })) {
        [void]$targets.Add([pscustomobject]@{ Label = $e.Name; Name = $e.Name })
    }
    foreach ($pair in @(@('docs', '*.md'), @('tools', '*'), @('scaffold', '*'), @('prompts', '*.md'))) {
        $dir = Join-Path $Root $pair[0]
        if (-not (Test-Path $dir)) { continue }
        foreach ($f in (Get-ChildItem $dir -File -Force)) {
            if ($pair[1] -ne '*' -and $f.Name -notlike $pair[1]) { continue }
            [void]$targets.Add([pscustomobject]@{ Label = "$($pair[0])/$($f.Name)"; Name = $f.Name })
        }
    }
    $tplDir = Join-Path $Root 'templates'
    if (Test-Path $tplDir) {
        foreach ($d in (Get-ChildItem $tplDir -Directory)) {
            [void]$targets.Add([pscustomobject]@{ Label = "templates/$($d.Name)"; Name = $d.Name })
        }
    }
    $depDir = Join-Path $Root 'deploy'
    if (Test-Path $depDir) {
        foreach ($f in (Get-ChildItem $depDir -Recurse -File -ErrorAction SilentlyContinue)) {
            if ($f.Extension -ne '.ps1' -and $f.Name -ne 'README.md') { continue }
            [void]$targets.Add([pscustomobject]@{ Label = "deploy/$($f.Name)"; Name = $f.Name })
        }
    }
    $ghDir = Join-Path $Root '.github'
    if (Test-Path $ghDir) {
        foreach ($f in (Get-ChildItem $ghDir -Recurse -File -ErrorAction SilentlyContinue)) {
            [void]$targets.Add([pscustomobject]@{ Label = ".github/$($f.Name)"; Name = $f.Name })
        }
    }

    $seen = @{}
    foreach ($t in ($targets | Sort-Object Label)) {
        if ($seen.ContainsKey($t.Name)) { continue }
        $seen[$t.Name] = $true
        if ($readmeText -notmatch [regex]::Escape($t.Name)) {
            Add-Problem "README 未提及 $($t.Label)（新增资产没写进目录地图 = 文档与仓库不一致）"
        }
    }
}

# ---------------------------------------------------------------- 输出
if ($fixes.Count -gt 0) {
    Write-Host "`n已自动修复：" -ForegroundColor Yellow
    foreach ($f in $fixes) { Write-Host "  ~ $f" -ForegroundColor Yellow }
}
if ($notes.Count -gt 0) {
    Write-Host "`n说明：" -ForegroundColor DarkGray
    foreach ($n in $notes) { Write-Host "  - $n" -ForegroundColor DarkGray }
}

if ($problems.Count -gt 0) {
    Write-Host "`n仍有 $($problems.Count) 项漂移（脚本不编造文档，需要人或 agent 补写）：" -ForegroundColor Red
    foreach ($p in $problems) { Write-Host "  x $p" -ForegroundColor Red }
    if (-not $Fix) {
        Write-Host "`n可先执行自动修复：" -ForegroundColor Gray
        Write-Host "  powershell -ExecutionPolicy Bypass -File tools\sync-docs.ps1 -Fix" -ForegroundColor Gray
    }
    Write-Host ""
    exit 1
}

Write-Host "`n[docs-sync] README / CHANGELOG 与最新 tag 一致 ✔" -ForegroundColor Green
Write-Host ""
exit 0
