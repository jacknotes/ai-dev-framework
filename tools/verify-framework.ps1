<#
.SYNOPSIS
    框架自检：验证所有模板与框架资产的完整性和正确性

.DESCRIPTION
    检查项（全部为"机器可判定"，不靠人眼看）：
      1. 每个模板必须齐全 5 个门禁脚本（lint/build/test/health/e2e）
      2. 所有 *.sh 必须能通过 bash -n 语法检查
      3. 所有 *.sh 必须是 LF 换行（CRLF 会让 bash 直接失效）
      4. 所有文本文件必须是合法 UTF-8
      5. 含非 ASCII 字符的 *.ps1 必须有 UTF-8 BOM
         （否则 PowerShell 5.1 按 ANSI/GBK 解码中文，报与编码无关的语法错误；
           注意：丢 BOM 的文件仍是合法 UTF-8，第 4 项检测不出来，故必须单列）
         → 加 -Fix 可自动补 BOM（写回后重新读盘验证，不假定成功）
      6. 门禁脚本禁止出现吞码写法（|| true / ; exit 0）
      7. 框架关键资产存在（docs / prompts / pipeline / deploy / .gitattributes / AGENTS.md）
      8. 每个门禁脚本首行必须是 shebang

    退出码：0 = 全部通过，非 0 = 有失败项。

.PARAMETER Stack
    只检查指定技术栈（默认检查全部）

.PARAMETER SkipSyntax
    跳过 bash -n 语法检查（无 Git Bash 时用）

.PARAMETER Fix
    自动修复可安全自动修复的问题（目前仅：给含中文的 .ps1 补 UTF-8 BOM）。
    修复后会在同一次运行中重新读盘验证，不会"假定成功"。
    只改编码头与换行符，不改文件内容语义；文件不是合法 UTF-8 时拒绝改写。

.EXAMPLE
    pwsh -File tools\verify-framework.ps1 -Fix

.EXAMPLE
    pwsh -File tools\verify-framework.ps1

.EXAMPLE
    pwsh -File tools\verify-framework.ps1 -Stack react-python
#>
[CmdletBinding()]
param(
    [string]$Stack,
    [switch]$SkipSyntax,
    [switch]$Json,
    [switch]$Fix
)

$ErrorActionPreference = 'Continue'

$FrameworkRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$GateNames = @('lint.sh', 'build.sh', 'test.sh', 'health.sh', 'e2e.sh')
# 可选入口白名单（docs/04 §2）：允许存在、但缺失不算缺陷。
# 严格只放行这两个——不要往里加东西，否则五入口契约会被悄悄扩大。
# perf.sh 之所以可选：没有压测工具链的栈（如 JSP 遗留系统）不该因此永远红，
#   那会逼人写假脚本，反而破坏门禁诚实性。
# rollback.sh 之所以可选：只有用 Docker 部署的项目才有"镜像回滚"语义；
#   不用 Docker 的栈无法提供它，但缺失时编排器必须明确记录"回滚不可用"。
$OptionalGateNames = @('perf.sh', 'rollback.sh')
$results = New-Object System.Collections.ArrayList

function Add-Result {
    param([string]$Category, [string]$Item, [bool]$Passed, [string]$Detail = '')
    [void]$results.Add([pscustomobject]@{
        Category = $Category
        Item     = $Item
        Passed   = $Passed
        Detail   = $Detail
    })
}

function Find-Bash {
    foreach ($c in @('C:\Program Files\Git\bin\bash.exe', 'C:\Program Files\Git\usr\bin\bash.exe')) {
        if (Test-Path $c) { return $c }
    }
    $cmd = Get-Command bash -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -notmatch 'WindowsApps') { return $cmd.Source }
    return $null
}

function ToPosix([string]$p) {
    if (-not $p) { return $p }
    return ('/' + $p.Substring(0, 1).ToLower() + ($p.Substring(2) -replace '\\', '/'))
}

Write-Host "==> 框架根: $FrameworkRoot" -ForegroundColor Cyan

# ---------- 1. 框架关键资产 ----------
Write-Host "`n==> [1/8] 框架关键资产" -ForegroundColor Cyan
$assets = @(
    'README.md',
    'AGENTS.md',
    '.gitattributes',
    'docs\01-开发规范文档.md',
    'docs\02-复用与GitHub推送指南.md',
    'docs\03-AI全闭环落地方案.md',
    'docs\04-门禁与命令契约.md',
    'docs\00-快速开始.md',
    'pipeline\pipeline.workflow.js',
    'deploy\install.ps1',
    'deploy\README.md',
    'deploy\docker-compose.yml',
    'deploy\local\setup.ps1',
    'deploy\local\up.ps1',
    'deploy\local\verify.ps1',
    'deploy\local\down.ps1',
    '.github\workflows\ai-dev-pipeline.yml',
    '.github\workflows\docs-sync.yml',
    '.githooks\pre-commit',
    '.githooks\pre-push',
    'tools\new-project.ps1',
    'tools\verify-framework.ps1',
    'tools\sync-docs.ps1',
    'tools\install-hooks.ps1',
    'tools\run.ps1',
    'CHANGELOG.md'
)
foreach ($a in $assets) {
    $full = Join-Path $FrameworkRoot $a
    $ok = Test-Path $full
    Add-Result -Category '资产' -Item $a -Passed $ok -Detail $(if ($ok) { '' } else { '缺失' })
}
$promptCount = @(Get-ChildItem (Join-Path $FrameworkRoot 'prompts') -Filter *.md -ErrorAction SilentlyContinue).Count
Add-Result -Category '资产' -Item 'prompts/' -Passed ($promptCount -ge 11) -Detail "$promptCount 个角色提示词（应 ≥ 11：9 规范角色 + fixer + gate-executor，见 docs/04 §4.1）"
$scaffoldCount = @(Get-ChildItem (Join-Path $FrameworkRoot 'scaffold') -File -ErrorAction SilentlyContinue).Count
Add-Result -Category '资产' -Item 'scaffold/' -Passed ($scaffoldCount -ge 5) -Detail "$scaffoldCount 个脚手架模板（应 ≥ 5）"

# 技术栈画像模板（v2.4）：新项目靠它告诉编排器"代码在哪几个目录"。
# 缺失会导致 new-project 生成的项目没有栈画像，编排器退化为目录探测——
# 虽不致命，但 jsp-servlet 这类无 frontend/ 的项目会被误导，故单列检查。
$profileTpl = Join-Path $FrameworkRoot 'scaffold\stack-profile.md.template'
$profileOk = Test-Path $profileTpl
Add-Result -Category '资产' -Item 'scaffold/stack-profile.md.template' -Passed $profileOk -Detail $(if ($profileOk) { '技术栈画像模板存在' } else { '缺失：新项目将无法生成 docs/stack-profile.md' })
if ($profileOk) {
    # 模板必须含全部占位符，否则 new-project 替换不完整，生成的文件会残留 {{...}}
    $ptext = [System.IO.File]::ReadAllText($profileTpl, [System.Text.Encoding]::UTF8)
    $needPh = @('{{STACK}}', '{{FRONTEND_DIRS}}', '{{BACKEND_DIRS}}', '{{DEFAULT_SCOPE}}')
    $missingPh = @($needPh | Where-Object { $ptext -notmatch [regex]::Escape($_) })
    Add-Result -Category '资产' -Item 'stack-profile 占位符' -Passed ($missingPh.Count -eq 0) -Detail $(if ($missingPh.Count -eq 0) { "4 个占位符齐全" } else { "缺少: " + ($missingPh -join ', ') })
}

# ---------- 2. 确定要检查的模板 ----------
$tplRoot = Join-Path $FrameworkRoot 'templates'
if (-not (Test-Path $tplRoot)) { throw "未找到 templates/ 目录" }

if ($Stack) {
    $stacks = @(Get-ChildItem $tplRoot -Directory | Where-Object { $_.Name -eq $Stack })
    if ($stacks.Count -eq 0) { throw "未找到技术栈模板: $Stack" }
} else {
    $stacks = @(Get-ChildItem $tplRoot -Directory)
}

# ---------- 3. 五入口完整性 ----------
Write-Host "`n==> [2/8] 五入口门禁完整性" -ForegroundColor Cyan
foreach ($s in $stacks) {
    $scriptsDir = Join-Path $s.FullName 'scripts'
    if (-not (Test-Path $scriptsDir)) {
        Add-Result '契约' "$($s.Name)/scripts" $false '缺少 scripts/ 目录'
        continue
    }
    foreach ($g in $GateNames) {
        $p = Join-Path $scriptsDir $g
        $ok = Test-Path $p
        Add-Result '契约' "$($s.Name)/scripts/$g" $ok $(if ($ok) { '' } else { '门禁脚本缺失' })
    }
    # 不应有约定外的 .sh（可选入口白名单除外）
    $extra = @(Get-ChildItem $scriptsDir -Filter *.sh | Where-Object { $GateNames -notcontains $_.Name -and $OptionalGateNames -notcontains $_.Name })
    if ($extra.Count -gt 0) {
        Add-Result '契约' "$($s.Name)/scripts 额外脚本" $false ("约定外: " + (($extra | ForEach-Object Name) -join ', '))
    }
    # 可选入口：存在就检查它是 LF + 有 shebang（由后续通用检查覆盖），这里只记录不判失败
    $opt = @(Get-ChildItem $scriptsDir -Filter *.sh | Where-Object { $OptionalGateNames -contains $_.Name })
    if ($opt.Count -gt 0) {
        Add-Result '契约' "$($s.Name)/scripts 可选入口" $true ("已提供: " + (($opt | ForEach-Object Name) -join ', '))
    }
}

# ---------- 4. 换行符 ----------
Write-Host "`n==> [3/8] 换行符（.sh 必须 LF）" -ForegroundColor Cyan
$allSh = @()
foreach ($s in $stacks) {
    $allSh += @(Get-ChildItem (Join-Path $s.FullName 'scripts') -Filter *.sh -ErrorAction SilentlyContinue)
}
foreach ($f in $allSh) {
    $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
    $hasCR = $false
    for ($i = 0; $i -lt $bytes.Length - 1; $i++) {
        if ($bytes[$i] -eq 0x0D -and $bytes[$i + 1] -eq 0x0A) { $hasCR = $true; break }
    }
    $rel = $f.FullName.Substring($FrameworkRoot.Length + 1)
    Add-Result '换行符' $rel (-not $hasCR) $(if ($hasCR) { 'CRLF！bash 会报 $''\r'': command not found' } else { '' })
}

# 框架自带 .gitattributes 必须锁定 .sh
$gaPath = Join-Path $FrameworkRoot '.gitattributes'
if (Test-Path $gaPath) {
    $ga = Get-Content $gaPath -Raw
    $ok = ($ga -match '\*\.sh\s+text\s+eol=lf')
    Add-Result '换行符' '.gitattributes 锁定 *.sh eol=lf' $ok $(if ($ok) { '' } else { '缺少 *.sh 的 LF 锁定规则' })
}

# 可执行权限位：.sh 在 git 里必须是 100755。
# 为什么必须查：docs/04 §7 的验收清单要求"5 个必需入口齐全且可执行"，
#   但所有调用方（CI / 编排器 / verify.ps1）都用 `bash scripts/x.sh`，
#   权限位错了也照样能跑 —— 于是"不可执行"这个缺陷可以无声地活很久，
#   直到有人在 Linux/macOS 上直接 `./scripts/lint.sh` 才炸（Permission denied）。
#   自检不查它，就等于那条验收项是摆设。
# 判定方式：读 git index 里的 mode（唯一事实源），而不是文件系统权限
#   （Windows 上文件系统没有 POSIX 执行位，查文件属性永远是错的）。
if (Get-Command git -ErrorAction SilentlyContinue) {
    $lsOut = & git -C $FrameworkRoot ls-files -s -- 'templates/*/scripts/*.sh' 2>$null
    $nonExec = @()
    $modeChecked = 0
    foreach ($line in @($lsOut)) {
        if (-not $line) { continue }
        $parts = $line -split '\s+'
        if ($parts.Count -lt 4) { continue }
        $modeChecked++
        if ($parts[0] -ne '100755') { $nonExec += $parts[3] }
    }
    if ($modeChecked -eq 0) {
        Add-Result '权限位' '模板 scripts/*.sh 可执行位' $false 'git index 中未找到任何模板脚本（仓库未初始化或路径不对）'
    } elseif ($nonExec.Count -gt 0) {
        Add-Result '权限位' '模板 scripts/*.sh 可执行位' $false (
            "$($nonExec.Count)/$modeChecked 个脚本不是 100755：" + (($nonExec | Select-Object -First 5) -join ', ') +
            "$(if ($nonExec.Count -gt 5) { ' …' } else { '' })；修复：git update-index --chmod=+x <文件>"
        )
    } else {
        Add-Result '权限位' '模板 scripts/*.sh 可执行位' $true "$modeChecked 个脚本均为 100755"
    }
} else {
    Add-Result '权限位' '模板 scripts/*.sh 可执行位' $false '未找到 git，无法读取 index 中的权限位'
}

# ---------- 5. UTF-8 合法性 ----------
Write-Host "`n==> [4/8] UTF-8 编码合法性" -ForegroundColor Cyan
$textExts = @('.sh', '.md', '.ps1', '.js', '.yml', '.yaml', '.json', '.py', '.go', '.java', '.cs', '.ts', '.tsx', '.vue', '.xml', '.jsp')
$scanDirs = @('templates', 'docs', 'prompts', 'pipeline', 'deploy', 'scaffold', 'tools', '.github')
$checked = 0
foreach ($d in $scanDirs) {
    $dirFull = Join-Path $FrameworkRoot $d
    if (-not (Test-Path $dirFull)) { continue }
    Get-ChildItem $dirFull -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object { $textExts -contains $_.Extension -and $_.FullName -notmatch 'node_modules' } |
        ForEach-Object {
            $checked++
            $bytes = [System.IO.File]::ReadAllBytes($_.FullName)
            $enc = New-Object System.Text.UTF8Encoding($false, $true)
            $okText = $true
            try { $null = $enc.GetString($bytes) } catch { $okText = $false }
            if (-not $okText) {
                $rel = $_.FullName.Substring($FrameworkRoot.Length + 1)
                Add-Result '编码' $rel $false '非法 UTF-8 字节'
            }
        }
}
Add-Result '编码' "已扫描 $checked 个文本文件" $true

# ---------- 4.4 仓库钩子是否已启用 ----------
Write-Host "`n==> 仓库钩子启用状态" -ForegroundColor Cyan
# 为什么检查这一项：git 的 core.hooksPath 是【本地配置】，不随仓库分发。
# 新克隆的仓库必须显式启用一次，否则 .githooks/ 里的防线完全不生效——
# 而"文件存在但没启用"是最容易被忽略的状态：看着有保护，实际没有。
# 这类检查必须做，否则等于把安全网建立在人的记忆上。
$hookDir = Join-Path $FrameworkRoot '.githooks'
if (Test-Path $hookDir) {
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $hooksPath = (& git -C $FrameworkRoot config --get core.hooksPath 2>$null) -join ''
    $ErrorActionPreference = $prevEAP

    $hooksEnabled = ($hooksPath -eq '.githooks')
    Add-Result '资产' 'core.hooksPath 已指向 .githooks' $hooksEnabled $(if ($hooksEnabled) {
        '钩子已启用（pre-commit BOM 拦截 + pre-push 文档同步）'
    } elseif ([string]::IsNullOrWhiteSpace($hooksPath)) {
        '未启用：新克隆的仓库需执行一次 tools\install-hooks.ps1（否则 BOM 拦截与文档同步防线不生效）'
    } else {
        "指向了别处（$hooksPath），仓库自带钩子不生效；执行 tools\install-hooks.ps1 修正"
    })
}

# ---------- 4.5 PowerShell 脚本的 BOM 检查 ----------
Write-Host "`n==> [5/8] PowerShell 脚本 BOM（含中文必须有 BOM）" -ForegroundColor Cyan
# 为什么这条必须存在（真实事故）：
#   Windows PowerShell 5.1 读取 .ps1 时，若文件【无 BOM】，会按系统 ANSI 代码页（中文机器上是 GBK）解码。
#   于是文件里的 UTF-8 中文变成乱码，字符串终止符可能被"吃掉"，报出
#   "The string is missing the terminator" 之类与编码毫无关系的语法错误——排查成本极高。
#
# 更隐蔽的是：丢 BOM 的文件【仍然是合法 UTF-8】，所以上面的 UTF-8 合法性检查
# 完全检测不出来（它只会报"非法 UTF-8 字节"）。这就是本检查项存在的理由。
#
# 规则：只要求【含非 ASCII 字符】的 .ps1 必须有 BOM。
#   纯 ASCII 脚本在两种编码下解码结果一致，加 BOM 只是噪音，故不强制。
$ps1Files = @(Get-ChildItem $FrameworkRoot -Recurse -File -Filter *.ps1 -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notmatch 'node_modules|[\\/]\.git[\\/]' })
$bomChecked = 0
foreach ($f in $ps1Files) {
    $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
    $hasBom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
    $hasNonAscii = $false
    foreach ($b in $bytes) { if ($b -gt 0x7F) { $hasNonAscii = $true; break } }
    if (-not $hasNonAscii) { continue }   # 纯 ASCII：不强制 BOM
    $bomChecked++
    $rel = $f.FullName.Substring($FrameworkRoot.Length + 1)
    $bomOk = $hasBom
    $bomDetail = ''
    if (-not $hasBom -and $Fix) {
        # ---- -Fix：自动补 BOM ----
        # 修复方式：按 UTF-8 解码现有内容，再以 UTF-8 with BOM 写回。
        # 前提是该文件已经是合法 UTF-8（上面的编码检查已验证过）；
        # 若不是合法 UTF-8，强行"修复"会把乱码固化下来，所以这里再确认一次。
        $fixed = $false
        $fixErr = ''
        try {
            $strict = New-Object System.Text.UTF8Encoding($false, $true)
            $text = $strict.GetString($bytes)          # 非法 UTF-8 会抛异常 → 不修
            $text = $text -replace "`r`n", "`n"        # 统一 LF（.gitattributes 要求）
            [System.IO.File]::WriteAllText($f.FullName, $text, (New-Object System.Text.UTF8Encoding($true)))
            # 写回后【重新读盘验证】，而不是假定成功
            $vBytes = [System.IO.File]::ReadAllBytes($f.FullName)
            $fixed = ($vBytes.Length -ge 3 -and $vBytes[0] -eq 0xEF -and $vBytes[1] -eq 0xBB -and $vBytes[2] -eq 0xBF)
        } catch {
            $fixErr = $_.Exception.Message
        }
        if ($fixed) {
            $bomOk = $true
            $bomDetail = '已自动补 UTF-8 BOM（-Fix）'
            Write-Host "  [已修复] $rel 补上 UTF-8 BOM" -ForegroundColor Yellow
        } else {
            $bomDetail = '缺少 UTF-8 BOM，且自动修复失败' + $(if ($fixErr) { "（$fixErr）" } else { '（文件不是合法 UTF-8，拒绝改写）' })
        }
    } elseif (-not $hasBom) {
        $bomDetail = '缺少 UTF-8 BOM：PowerShell 5.1 会按 ANSI/GBK 解码中文，报出与编码无关的语法错误。用 "UTF-8 with BOM" 保存，或加 -Fix 自动补'
    }
    Add-Result 'BOM' $rel $bomOk $bomDetail
}
Add-Result 'BOM' "已检查 $bomChecked 个含中文的 .ps1" $true

# 纯 ASCII 启动器 tools/run.ps1：必须保持纯 ASCII，否则它自己也会中 BOM 陷阱。
# 这是"根治"而非"打补丁"的关键——只要它是纯 ASCII，就永远不可能因丢 BOM 而无法解析，
# 于是它总能在运行其它脚本前先把 BOM 修好（打破鸡生蛋死循环）。
$runPs1 = Join-Path $FrameworkRoot 'tools\run.ps1'
if (Test-Path $runPs1) {
    $rb = [System.IO.File]::ReadAllBytes($runPs1)
    $runNonAscii = $false
    foreach ($x in $rb) { if ($x -gt 0x7F) { $runNonAscii = $true; break } }
    Add-Result 'BOM' 'tools/run.ps1 必须纯 ASCII' (-not $runNonAscii) $(if ($runNonAscii) {
        '启动器含非 ASCII 字符：它将不再免疫 BOM 丢失，必须改回纯 ASCII（中文放到外部数据文件或其它脚本）'
    } else { '纯 ASCII，免疫 BOM 丢失' })
} else {
    Add-Result 'BOM' 'tools/run.ps1 存在' $false '缺失：BOM 自愈启动器不存在，改 .ps1 后仍可能陷入自检无法运行的死循环'
}

# ---------- 6. 吞码写法检查 ----------
Write-Host "`n==> [6/8] 门禁脚本吞码写法" -ForegroundColor Cyan
# docs/04 §2 硬性约束 4：禁止 cmd || true、cmd; exit 0 这类写法。
#
# 两种合法用法必须放行，否则会把正确代码判成缺陷：
#   a) 命令替换 $(... || true) —— 只为在 set -e 下捕获输出，后续显式判断结果
#   b) if/循环分支里的 exit 0 —— 正常成功路径
# 只拦截"把整条命令的失败变成脚本成功"的写法。
# v1.6.1 修复盲区：行首/行尾/行中的 `|| true` 都要拦——此前只拦行首形式，
# `docker rmi x || true` 这种行尾写法会漏报（自检声称覆盖 `cmd || true` 但实际做不到）。
$swallowPatterns = @(
    ';\s*exit\s+0\s*$',     # cmd; exit 0
    '&&\s*exit\s+0\s*$',    # cmd && exit 0
    '\|\|\s*true\s*(#.*)?$' # 任意位置的 || true（行首裸写或 cmd || true 行尾）
)
$swallowFound = @()
foreach ($f in $allSh) {
    $rel = $f.FullName.Substring($FrameworkRoot.Length + 1)
    $lines = Get-Content $f.FullName
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $raw = $lines[$i]
        $stripped = ($raw -replace '#.*$', '').Trim()
        if (-not $stripped) { continue }

        # (a) 跳过命令替换内部：整行里 || true 出现在 $( ... ) 内
        $inSubst = $stripped -match '\$\([^)]*\|\|\s*true'

        foreach ($pat in $swallowPatterns) {
            if ($stripped -match $pat) {
                if ($inSubst) { continue }
                $swallowFound += "$rel L$($i+1): $($raw.Trim())"
                break
            }
        }
    }
}
if ($swallowFound.Count -gt 0) {
    Add-Result '吞码' '门禁脚本吞码' $false ($swallowFound -join ' | ')
} else {
    Add-Result '吞码' '无真吞码写法（命令替换内的 || true 已放行）' $true
}

# ---------- 6.5 AGENTS.md 注入体积门禁（v1.6.1 新增）----------
# AGENTS.md 会被自动注入每个智能体的上下文，每次会话都计费。
# 历史教训：docs/03 §8 记录过"瘦身到 98 行"，随后内容只增不减回涨到 285 行——
# 没有门禁看住它，瘦身成果必然被下次增补吃掉。这里设硬上限：超限即失败。
# 维护者知识（事故复盘、机制细节）应移入 docs/05-维护知识手册.md 按需读取，
# AGENTS.md 只留指针。
Write-Host "`n==> [6.5] AGENTS.md 注入体积" -ForegroundColor Cyan
$agentsMd = Join-Path $FrameworkRoot 'AGENTS.md'
if (Test-Path $agentsMd) {
    $agentsLines = (Get-Content $agentsMd).Count
    $AGENTS_MAX_LINES = 170
    Add-Result '注入体积' "AGENTS.md 行数 <= $AGENTS_MAX_LINES（当前 $agentsLines）" ($agentsLines -le $AGENTS_MAX_LINES) $(if ($agentsLines -gt $AGENTS_MAX_LINES) {
        "AGENTS.md 已回涨到 $agentsLines 行（上限 $AGENTS_MAX_LINES）。每次会话都注入它，超限=全体智能体多付 token。维护知识请移入 docs/05-维护知识手册.md，此处只留指针"
    } else { '体积受控' })
} else {
    Add-Result '注入体积' 'AGENTS.md 存在' $false '缺失：框架仓库须知文件不存在'
}

# 项目级 AGENTS.md 模板会被注入派生项目的每个子智能体会话（一次 feature 流水线约 10+N 个），
# 是框架能控制的派生项目最大固定成本；同样设硬上限，防止内容回涨吃掉 token 优化成果。
$projAgentsTpl = Join-Path $FrameworkRoot 'scaffold\AGENTS.md.template'
if (Test-Path $projAgentsTpl) {
    $paText = [System.IO.File]::ReadAllText($projAgentsTpl, [System.Text.Encoding]::UTF8)
    $paLines = @(Get-Content $projAgentsTpl -Encoding UTF8).Count
    $PROJ_AGENTS_MAX_LINES = 100
    $PROJ_AGENTS_MAX_CHARS = 2800
    Add-Result '注入体积' "scaffold/AGENTS.md.template 行数 <= $PROJ_AGENTS_MAX_LINES（当前 $paLines）" ($paLines -le $PROJ_AGENTS_MAX_LINES) $(if ($paLines -gt $PROJ_AGENTS_MAX_LINES) {
        "已超过 $PROJ_AGENTS_MAX_LINES 行：派生项目每个会话都会注入它。细节请移入 docs/00-项目约定.md，此处只留指针"
    } else { '体积受控' })
    Add-Result '注入体积' "scaffold/AGENTS.md.template 字符数 <= $PROJ_AGENTS_MAX_CHARS（当前 $($paText.Length)）" ($paText.Length -le $PROJ_AGENTS_MAX_CHARS) $(if ($paText.Length -gt $PROJ_AGENTS_MAX_CHARS) {
        "已超过 $PROJ_AGENTS_MAX_CHARS 字符：超限 = 派生项目全体智能体多付 token。细节请移入 docs/00-项目约定.md"
    } else { '体积受控' })
    $paPhOk = ($paText -match '\{\{PROJECT_NAME\}\}') -and ($paText -match '\{\{STACK\}\}')
    Add-Result '注入体积' 'scaffold/AGENTS.md.template 占位符齐全' $paPhOk $(if ($paPhOk) { '{{PROJECT_NAME}} / {{STACK}} 齐全' } else { '缺少 {{PROJECT_NAME}} 或 {{STACK}}，new-project 替换会失效' })
} else {
    Add-Result '注入体积' 'scaffold/AGENTS.md.template 存在' $false '缺失：new-project 将退化为最小 AGENTS.md，无开工引导与门禁契约'
}

# ---------- 7. shebang + bash -n 语法 ----------
Write-Host "`n==> [7/8] shebang 与语法检查" -ForegroundColor Cyan
foreach ($f in $allSh) {
    $rel = $f.FullName.Substring($FrameworkRoot.Length + 1)
    $first = Get-Content $f.FullName -TotalCount 1
    $ok = ($first -match '^#!/usr/bin/env bash')
    Add-Result '语法' "$rel shebang" $ok $(if ($ok) { '' } else { "首行不是 #!/usr/bin/env bash：$first" })
}

if ($SkipSyntax) {
    Write-Host "    按 -SkipSyntax 跳过 bash -n" -ForegroundColor Yellow
} else {
    $bash = Find-Bash
    if (-not $bash) {
        Write-Host "    !! 未找到 bash，跳过语法检查（用 -SkipSyntax 可显式跳过）" -ForegroundColor Yellow
        Add-Result '语法' 'bash -n' $false '未找到 Git Bash'
    } else {
        foreach ($f in $allSh) {
            $rel = $f.FullName.Substring($FrameworkRoot.Length + 1)
            $posix = ToPosix $f.FullName
            $out = & $bash -n $posix 2>&1
            $code = $LASTEXITCODE
            Add-Result '语法' $rel ($code -eq 0) $(if ($code -ne 0) { ($out | Out-String).Trim() } else { '' })
        }
    }
}

# 编排器脚本（pipeline/pipeline.workflow.js）的静态检查。
# 为什么必须查：它是 70KB、决定所有门禁判定的核心资产，但它是 .js 不是 .sh，
#   上面所有检查（LF/BOM/吞码/bash -n）都覆盖不到它。在补上这项之前，
#   这个仓库最重要的文件是零自动化检查的。
$pipeJs = Join-Path $FrameworkRoot 'pipeline\pipeline.workflow.js'
if (-not (Test-Path $pipeJs)) {
    Add-Result '语法' 'pipeline/pipeline.workflow.js 存在' $false '缺失：编排器脚本不存在'
} else {
    $jsText = [System.IO.File]::ReadAllText($pipeJs, [System.Text.Encoding]::UTF8)
    # (a) meta 不能写在脚本里：DSH 要求 meta 由工具参数提供，写进脚本会加载失败
    $hasMetaExport = ($jsText -match '(?m)^\s*(export\s+const\s+meta|const\s+meta\s*=)')
    Add-Result '语法' 'pipeline.workflow.js 未内联 meta' (-not $hasMetaExport) $(if ($hasMetaExport) {
        '脚本内出现 meta 定义：DSH 要求 meta 由工具参数提供，内联会导致加载失败'
    } else { '' })

    # (b) 禁止裸 || true 吞码（与 .sh 同一铁律）。
    # 检测难点：这个模式既可能出现在【会被执行的 shell 片段】里（真缺陷），
    #   也可能出现在【解释该缺陷的注释/文档文字】里（不是缺陷）。
    # 旧版正则会把后者也抓出来——本仓库注释里恰好有一句
    #   "绝不用 <双竖线> true 吞掉 commit 失败"，于是自检误报了自己。
    # 判据改为：只看【反引号包起来的模板字符串内部】，且该行不是注释。
    # 注意：本段注释里不能出现反引号，否则会干扰本文件自身的字符串解析。
    $jsSwallow = @()
    $jsLines = $jsText -split "`n"
    for ($i = 0; $i -lt $jsLines.Count; $i++) {
        $l = $jsLines[$i]
        # 跳过纯注释行
        if ($l -match '^\s*//') { continue }
        # 去掉行尾 // 注释后再判断（避免代码后跟注释被一起算进来）
        $code = ($l -replace '\s//.*$', '')
        # 找出所有反引号字符串片段，只在其中匹配
        foreach ($m in [regex]::Matches($code, '`([^`]*)`')) {
            if ($m.Groups[1].Value -match '\|\|\s*true') {
                $jsSwallow += "L$($i+1): $($l.Trim())"
                break
            }
        }
    }
    Add-Result '语法' 'pipeline.workflow.js 无裸 || true' ($jsSwallow.Count -eq 0) $(if ($jsSwallow.Count -gt 0) { $jsSwallow -join ' | ' } else { '' })

    # (c) 用 node 做真实语法检查。
    # 注意：不能用 `node --check` 直接查原文件——DSH workflow 脚本的正文是
    #   【函数体】，允许顶层 `return { ... }`，而模块顶层 return 是非法语法。
    #   直接查会把一个正确的脚本判成语法错误（实测）。所以包一层 async 函数
    #   再查，既保留真实语法校验，又不误报顶层 return。
    $node = Get-Command node -ErrorAction SilentlyContinue
    if ($node) {
        $tmp = [System.IO.Path]::GetTempFileName() + '.mjs'
        try {
            $wrapped = "async function __dshCheck__() {`n" + $jsText + "`n}`n"
            [System.IO.File]::WriteAllText($tmp, $wrapped, (New-Object System.Text.UTF8Encoding($false)))
            $nodeOut = & node --check $tmp 2>&1
            $nodeCode = $LASTEXITCODE
            Add-Result '语法' 'pipeline.workflow.js node --check' ($nodeCode -eq 0) $(if ($nodeCode -ne 0) { ($nodeOut | Out-String).Trim() } else { '' })
        } finally {
            if (Test-Path $tmp) { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
        }
    } else {
        Write-Host "    !! 未找到 node，跳过 pipeline.workflow.js 语法检查" -ForegroundColor Yellow
        Add-Result '语法' 'pipeline.workflow.js node --check' $false '未找到 node，无法做语法检查'
    }
}

# ---------- 8. 文档同步（README / CHANGELOG ↔ 最新 tag）----------
# 为什么自检要包含它：pre-push 钩子可能没启用（新克隆要手动 install-hooks），
# 也可能被 --no-verify 绕过。自检是"改完东西必跑"的动作，把文档同步挂在这里，
# 才能保证漂移在提交前就被发现，而不是等推送时才炸。
#
# 只做只读检查（不传 -Fix）：自检不该悄悄改写文件。
# 有漂移时给出确切的修复命令。
Write-Host "`n==> [8/8] 文档同步（README / CHANGELOG ↔ 最新 tag）" -ForegroundColor Cyan
$syncScript = Join-Path $FrameworkRoot 'tools\sync-docs.ps1'
if (-not (Test-Path $syncScript)) {
    Add-Result '文档同步' 'tools/sync-docs.ps1' $false '缺失：无法校验文档与 tag 是否一致'
} else {
    # 用子进程跑，隔离它的输出与退出码（它自己会打印清单）
    $syncOut = & powershell -NoProfile -ExecutionPolicy Bypass -File $syncScript 2>&1
    $syncCode = $LASTEXITCODE
    $syncLines = @($syncOut | ForEach-Object { [string]$_ } | Where-Object { $_ -match '^\s+x ' })
    $detail = ''
    if ($syncCode -ne 0) {
        $detail = ($syncLines | ForEach-Object { $_.Trim() }) -join ' | '
        if (-not $detail) { $detail = ($syncOut | Out-String).Trim() }
    }
    Add-Result '文档同步' 'README / CHANGELOG 与最新 tag 一致' ($syncCode -eq 0) $detail
}

# ---------- 汇总 ----------
Write-Host "`n===== 自检汇总 =====" -ForegroundColor White
$failed = @($results | Where-Object { -not $_.Passed })

$byCat = $results | Group-Object Category
foreach ($g in $byCat) {
    $bad = @($g.Group | Where-Object { -not $_.Passed }).Count
    $color = if ($bad -eq 0) { 'Green' } else { 'Red' }
    Write-Host ("  {0,-8} {1,3} 项，失败 {2}" -f $g.Name, $g.Count, $bad) -ForegroundColor $color
}

if ($failed.Count -gt 0) {
    Write-Host "`n失败明细：" -ForegroundColor Red
    $failed | ForEach-Object {
        Write-Host ("  ✗ [{0}] {1}" -f $_.Category, $_.Item) -ForegroundColor Red
        if ($_.Detail) { Write-Host ("      {0}" -f $_.Detail) -ForegroundColor DarkYellow }
    }
}

if ($Json) {
    $jsonPath = Join-Path $FrameworkRoot 'sandbox\framework-verify.json'
    $jsonDir = Split-Path $jsonPath -Parent
    if (-not (Test-Path $jsonDir)) { New-Item -ItemType Directory -Force -Path $jsonDir | Out-Null }
    $results | ConvertTo-Json -Depth 5 | Set-Content -Path $jsonPath -Encoding UTF8
    Write-Host "详细结果: $jsonPath" -ForegroundColor Gray
}

Write-Host ""
if ($failed.Count -eq 0) {
    Write-Host "[verify-framework] 全部通过 ✔  （$($results.Count) 项检查）" -ForegroundColor Green
    exit 0
} else {
    Write-Host "[verify-framework] 有 $($failed.Count) 项失败 ✗" -ForegroundColor Red
    exit 1
}
