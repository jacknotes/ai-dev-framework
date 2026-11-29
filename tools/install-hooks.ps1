<#
.SYNOPSIS
    启用仓库自带的 git 钩子（BOM 拦截 + 推送前文档同步）。

.DESCRIPTION
    git 默认不读取仓库里的 .githooks/ 目录，必须显式把 core.hooksPath 指过去。
    新克隆的仓库执行一次本脚本即可，之后所有钩子自动生效。

    启用后有两道本地防线：
      pre-commit  ：含中文却丢了 UTF-8 BOM 的 .ps1 不允许提交（只拦不修）
      pre-push    ：文档与最新 git tag 不一致时，先自动修复；修不了则拒绝推送

    远端还有第三道防线：.github/workflows/docs-sync.yml（钩子没启用或被
    --no-verify 绕过时兜底）。

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File tools\install-hooks.ps1
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$HookDir = Join-Path $Root '.githooks'

Write-Host "==> 启用仓库钩子" -ForegroundColor Cyan

if (-not (Test-Path $HookDir)) {
    Write-Host "!! 未找到 .githooks/ 目录" -ForegroundColor Red
    exit 1
}

# 钩子必须是 LF 且可执行，否则 Git for Windows 会报 $'\r': command not found
$badEol = @()
foreach ($f in (Get-ChildItem $HookDir -File)) {
    $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
    for ($i = 0; $i -lt $bytes.Length - 1; $i++) {
        if ($bytes[$i] -eq 0x0D -and $bytes[$i + 1] -eq 0x0A) { $badEol += $f.Name; break }
    }
}
if ($badEol.Count -gt 0) {
    Write-Host "!! 以下钩子是 CRLF，Git for Windows 下会失效：$($badEol -join ', ')" -ForegroundColor Red
    Write-Host "   修复：确保 .gitattributes 里有 '.githooks/* text eol=lf'" -ForegroundColor Yellow
    exit 1
}

$prev = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
& git -C $Root config core.hooksPath .githooks 2>&1 | Out-Null
$code = $LASTEXITCODE
$ErrorActionPreference = $prev

if ($code -ne 0) {
    Write-Host "!! 设置 core.hooksPath 失败" -ForegroundColor Red
    exit 1
}

$now = (& git -C $Root config --get core.hooksPath) -join ''
Write-Host "    core.hooksPath = $now ✔" -ForegroundColor Green
Write-Host ""
Write-Host "已启用：" -ForegroundColor Cyan
Write-Host "    pre-commit  含中文却丢 BOM 的 .ps1 不允许提交" -ForegroundColor Gray
Write-Host "    pre-push    文档与最新 tag 不一致 → 自动修复；修不了则拒绝推送" -ForegroundColor Gray
Write-Host ""
Write-Host "临时绕过（不推荐）：git push --no-verify" -ForegroundColor DarkGray
Write-Host "注意：远端 CI（.github/workflows/docs-sync.yml）仍会检查，绕不过去。" -ForegroundColor DarkGray
Write-Host ""
exit 0
