<#
.SYNOPSIS
    从模板新建一个独立项目仓库

.DESCRIPTION
    把 templates/<Stack> 复制到目标路径，并初始化成独立 git 仓库。
    生成的是"项目实例"，不是框架的一部分——改了不影响框架。

    会做的事：
      1. 校验模板存在、目标目录为空
      2. 复制模板内容（不含框架自身的 docs/03、docs/04 等）
      3. 生成项目级 AGENTS.md（指向框架规范）
      4. git init + 首次提交
      5. 提示下一步

.EXAMPLE
    pwsh -File tools/new-project.ps1 -Name 我的项目 -Stack react-python -Path D:\ai\我的项目
    pwsh -File tools/new-project.ps1 -Name demo -Stack vue-go -Path D:\ai\demo -NoGit
    # 生成时直接配置执行器类会话用的低档模型（写入 docs/stack-profile.md 的 light_model）
    pwsh -File tools/new-project.ps1 -Name demo -Stack react-python -Path D:\ai\demo -LightModel workbuddy/hy4flash
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Name,
    [Parameter(Mandatory=$true)][string]$Stack,
    [Parameter(Mandatory=$true)][string]$Path,
    [switch]$NoGit,
    [string]$FrameworkRoot,
    [string]$LightModel
)

$ErrorActionPreference = 'Stop'

if (-not $FrameworkRoot) {
    $FrameworkRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
}

function Say($msg, $color = 'Gray') { Write-Host $msg -ForegroundColor $color }

Say "===== 从模板新建项目 =====" White
Say "  项目名: $Name"
Say "  技术栈: $Stack"
Say "  目标路径: $Path"

# ---------- 1. 校验 ----------
Say "`n==> [1/4] 校验" Cyan

$tplDir = Join-Path $FrameworkRoot "templates\$Stack"
if (-not (Test-Path $tplDir)) {
    $available = (Get-ChildItem (Join-Path $FrameworkRoot 'templates') -Directory |
                  ForEach-Object { $_.Name }) -join ', '
    Say "!! 模板不存在: $Stack" Red
    Say "   可用模板: $available" Yellow
    exit 1
}
Say "    模板: $tplDir ✔" Green

if (Test-Path $Path) {
    $existing = Get-ChildItem $Path -Force -ErrorAction SilentlyContinue
    if ($existing) {
        Say "!! 目标目录非空: $Path" Red
        Say "   请换一个路径，或先手动清空。" Yellow
        exit 1
    }
}
Say "    目标目录可用 ✔" Green

if ($LightModel) {
    $lmNorm = $LightModel.Trim()
    if ($lmNorm -notmatch '^[A-Za-z0-9._\-]+[/=][A-Za-z0-9._\-]+$') {
        Say "!! -LightModel 格式无效: $LightModel" Red
        Say "   期望 provider/model（如 workbuddy/hy4flash）" Yellow
        exit 1
    }
    $LightModel = $lmNorm -replace '=', '/'
    Say "    低档模型: $LightModel ✔" Green
}

# ---------- 2. 复制 ----------
Say "`n==> [2/6] 复制模板" Cyan

# 复制模板时必须排除本地构建产物。
# 为什么：模板目录里会残留跑过门禁后的产物（__pycache__/*.pyc、*.tsbuildinfo 等），
# 它们被 .gitignore 忽略、不入库，但 Copy-Item 是按【文件系统】复制的，会一并带走。
# 后果很具体：新项目拿到别人的增量编译缓存 → `tsc -b` 判定"已是最新"而跳过类型检查
# → build 门禁假绿；Python 侧则是 3.12 镜像里混入 3.14 字节码。
$artifactDirs = @('__pycache__', 'node_modules', 'dist', 'coverage', '.pytest_cache',
                  '.ruff_cache', '.mypy_cache', 'bin', 'obj', 'target', '.gradle',
                  'test-results', 'playwright-report', '.venv', 'venv')
$artifactFiles = @('*.pyc', '*.pyo', '*.tsbuildinfo', '*.class', '*.jar', '*.war',
                   '*.dll', '*.pdb', '*.exe', '*.trx', '.coverage', '*.log')
$skippedArtifacts = 0

function Copy-Tree {
    param([string]$Source, [string]$Dest)
    New-Item -ItemType Directory -Force -Path $Dest | Out-Null
    foreach ($item in Get-ChildItem $Source -Force) {
        if ($item.PSIsContainer) {
            if ($artifactDirs -contains $item.Name) { $script:skippedArtifacts++; continue }
            Copy-Tree -Source $item.FullName -Dest (Join-Path $Dest $item.Name)
        } else {
            $isArtifact = $false
            foreach ($pat in $artifactFiles) {
                if ($item.Name -like $pat) { $isArtifact = $true; break }
            }
            if ($isArtifact) { $script:skippedArtifacts++; continue }
            Copy-Item $item.FullName (Join-Path $Dest $item.Name) -Force
        }
    }
}

New-Item -ItemType Directory -Force -Path $Path | Out-Null
# 模板内容（含隐藏文件）：用递归复制以跳过构建产物
Copy-Tree -Source $tplDir -Dest $Path
Say "    已复制 ✔（跳过 $skippedArtifacts 项本地构建产物）" Green

# ---------- 2b. 注入框架通用资产（CI / 隔离环境 / 脚手架）----------
Say "`n==> [3/6] 注入框架资产（CI / 隔离环境 / 脚手架）" Cyan

# GitHub 工程化：CI 门禁 + Issue/PR 模板
$ghSrc = Join-Path $FrameworkRoot '.github'
if (Test-Path $ghSrc) {
    Copy-Item $ghSrc $Path -Recurse -Force
    Say "    .github/（CI + Issue/PR 模板）" Green
}

# 隔离环境：一键安装入口 + 部署方法手册 + docker（推荐）+ local（无 Docker 降级）
foreach ($f in @('install.ps1', 'README.md')) {
    $src = Join-Path $FrameworkRoot "deploy\$f"
    if (Test-Path $src) {
        Copy-Item $src (Join-Path $Path "deploy\$f") -Force
        Say "    deploy/$f" Green
    }
}
foreach ($sub in @('docker', 'local')) {
    $src = Join-Path $FrameworkRoot "deploy\$sub"
    if (Test-Path $src) {
        $dst = Join-Path $Path "deploy\$sub"
        New-Item -ItemType Directory -Force -Path $dst | Out-Null
        Copy-Item (Join-Path $src '*') $dst -Recurse -Force
        Say "    deploy/$sub/" Green
    }
}

# 编排器与角色提示词：项目自包含
# 为什么必须复制（此前缺失，导致 AGENTS.md 指引「在本项目目录运行流水线」却无脚本可跑）：
#   pipeline/pipeline.workflow.js 只调 scripts/*.sh，【不含任何栈专属命令】，
#   所以同一份编排逻辑适用于所有技术栈；栈差异全部由各项目的 scripts/ 与
#   docs/stack-profile.md 承担。复制是安全的，且能让项目锁定自己的流水线版本。
foreach ($sub in @('pipeline', 'prompts')) {
    $src = Join-Path $FrameworkRoot $sub
    if (Test-Path $src) {
        $dst = Join-Path $Path $sub
        New-Item -ItemType Directory -Force -Path $dst | Out-Null
        Copy-Item (Join-Path $src '*') $dst -Recurse -Force
        $n = (Get-ChildItem $dst -Recurse -File).Count
        Say "    $sub/（$n 个文件）" Green
    } else {
        Say "    !! $sub/ 缺失，流水线将无法在本项目内运行" Yellow
    }
}

# git 钩子：BOM 拦截 + 推送前文档同步
# 为什么复制：core.hooksPath 是本地配置不随仓库分发，钩子文件必须先在仓库里存在，
# 才能在 git init 后指向它。否则新项目从一开始就没有这两道防线。
$hooksSrc = Join-Path $FrameworkRoot '.githooks'
if (Test-Path $hooksSrc) {
    $hooksDst = Join-Path $Path '.githooks'
    New-Item -ItemType Directory -Force -Path $hooksDst | Out-Null
    Copy-Item (Join-Path $hooksSrc '*') $hooksDst -Recurse -Force
    $hn = (Get-ChildItem $hooksDst -File).Count
    Say "    .githooks/（$hn 个钩子）" Green
} else {
    Say "    !! .githooks/ 缺失，新项目将没有 BOM 与文档同步防线" Yellow
}

# 工具脚本：pre-push 钩子依赖 tools/sync-docs.ps1
# 为什么必须复制（真实缺陷，此前漏了）：
#   .githooks/pre-push 在找不到 tools/sync-docs.ps1 时会 `echo 跳过` + exit 0，
#   而 new-project 只复制 .githooks/ 不复制 tools/，于是生成的项目里
#   "推送前文档同步"这道防线【永远空转】，却还在生成报告里打印"已启用"。
#   这与框架反复批判的"文件存在但没启用"是同一类问题，只是换成了"钩子存在但脚本缺失"。
# sync-docs.ps1 用 $PSScriptRoot/.. 定位仓库根，随 tools/ 落到项目里即可正确工作；
# 新项目还没有 tag 时它会输出"仓库还没有 v* 标签，跳过"，不会误拦首次推送。
$toolsSrc = Join-Path $FrameworkRoot 'tools'
if (Test-Path $toolsSrc) {
    $toolsDst = Join-Path $Path 'tools'
    New-Item -ItemType Directory -Force -Path $toolsDst | Out-Null
    # 只复制项目真正需要的工具，不搬框架专属脚本（new-project / verify-framework 属于框架自身）
    $toolFiles = @('sync-docs.ps1', 'run.ps1')
    $copied = @()
    foreach ($tf in $toolFiles) {
        $s = Join-Path $toolsSrc $tf
        if (Test-Path $s) { Copy-Item $s (Join-Path $toolsDst $tf) -Force; $copied += $tf }
    }
    if ($copied.Count -gt 0) {
        Say "    tools/（$($copied -join ', ')）" Green
    } else {
        Say "    !! tools/ 未复制任何脚本，pre-push 的文档同步将空转" Yellow
    }
} else {
    Say "    !! tools/ 缺失，pre-push 的文档同步将空转" Yellow
}

# 脚手架：AGENTS.md / .gitattributes / CHANGELOG / 项目约定
$today = (Get-Date).ToString('yyyy-MM-dd')
$scaffoldMap = @(
    @{ Src = 'AGENTS.md.template';            Dst = 'AGENTS.md' },
    @{ Src = 'gitattributes.template';        Dst = '.gitattributes' },
    @{ Src = 'CHANGELOG.md.template';         Dst = 'CHANGELOG.md' },
    @{ Src = 'docs-00-项目约定.md.template';   Dst = 'docs\00-项目约定.md' }
)
$hasScaffold = $false
foreach ($m in $scaffoldMap) {
    $src = Join-Path (Join-Path $FrameworkRoot 'scaffold') $m.Src
    if (-not (Test-Path $src)) { continue }
    $hasScaffold = $true
    $dst = Join-Path $Path $m.Dst
    $dstDir = Split-Path $dst -Parent
    if (-not (Test-Path $dstDir)) { New-Item -ItemType Directory -Force -Path $dstDir | Out-Null }

    $content = [System.IO.File]::ReadAllText($src, [System.Text.Encoding]::UTF8)
    $content = $content.Replace('{{PROJECT_NAME}}', $Name).
                        Replace('{{STACK}}', $Stack).
                        Replace('{{DATE}}', $today)
    [System.IO.File]::WriteAllText($dst, $content, (New-Object System.Text.UTF8Encoding($false)))
    Say "    $($m.Dst)" Green
}
if (-not $hasScaffold) {
    Say "    !! scaffold/ 缺失，跳过项目级模板" Yellow
}

# ---------- 2c. 补齐目录结构 ----------
foreach ($d in @('docs\test', 'docs\review', 'tests\e2e', 'tests\performance')) {
    $full = Join-Path $Path $d
    if (-not (Test-Path $full)) { New-Item -ItemType Directory -Force -Path $full | Out-Null }
    $keeper = Join-Path $full '.gitkeep'
    if (-not (Test-Path $keeper)) { Set-Content -Path $keeper -Value '' -Encoding ASCII }
}
Say "    docs/test, docs/review, tests/e2e, tests/performance" Green

# ---------- 2d. 生成技术栈画像 docs/stack-profile.md ----------
# 为什么需要它：编排器必须知道"这个项目的代码在哪几个目录"才能限定 AI 的修改范围
# （铁律四：只改自己职责的目录）。不同栈目录不同——jsp-servlet 就没有 frontend/，
# 若编排器硬编码 frontend/backend 就会指向不存在的目录。
# 做法：以【实际探测到的目录】为准，栈查表只作为补充说明，避免表与实际不符。
$stackMeta = @{
    'react-python' = @{ fe = 'React + TypeScript + Vite'; be = 'Python + FastAPI'; pm = 'npm / pip' }
    'vue-go'       = @{ fe = 'Vue 3 + TypeScript + Vite'; be = 'Go + Gin';        pm = 'npm / go mod' }
    'java-spring'  = @{ fe = 'React + TypeScript + Vite'; be = 'Java + Spring Boot'; pm = 'npm / Maven' }
    'dotnet'       = @{ fe = 'React + TypeScript + Vite'; be = 'C# + ASP.NET Core'; pm = 'npm / NuGet' }
    'jsp-servlet'  = @{ fe = '(无独立前端，JSP 页面在 backend/ 内)'; be = 'Java + Servlet/JSP'; pm = 'Maven' }
}
$meta = $stackMeta[$Stack]
if (-not $meta) { $meta = @{ fe = '（未登记）'; be = '（未登记）'; pm = '（未登记）' } }

# 实际探测目录（以文件系统为准，不信任查表）
$hasFe = Test-Path (Join-Path $Path 'frontend')
$hasBe = Test-Path (Join-Path $Path 'backend')
$feDirs = if ($hasFe) { '[frontend]' } else { '[]' }
$beDirs = if ($hasBe) { '[backend]' } else { '[]' }
# 默认 scope：两端都有=both；只有一端=该端；都没有=both（保守，交由人工判断）
$defaultScope = if ($hasFe -and $hasBe) { 'both' } elseif ($hasFe) { 'frontend' } elseif ($hasBe) { 'backend' } else { 'both' }

$profileSrc = Join-Path (Join-Path $FrameworkRoot 'scaffold') 'stack-profile.md.template'
$profileDst = Join-Path $Path 'docs\stack-profile.md'
if (Test-Path $profileSrc) {
    $pc = [System.IO.File]::ReadAllText($profileSrc, [System.Text.Encoding]::UTF8)
    $pc = $pc.Replace('{{PROJECT_NAME}}', $Name).
              Replace('{{STACK}}', $Stack).
              Replace('{{DATE}}', $today).
              Replace('{{FRONTEND_DIRS}}', $feDirs).
              Replace('{{BACKEND_DIRS}}', $beDirs).
              Replace('{{DEFAULT_SCOPE}}', $defaultScope).
              Replace('{{FRONTEND_STACK}}', $meta.fe).
              Replace('{{BACKEND_STACK}}', $meta.be).
              Replace('{{PACKAGE_MANAGER}}', $meta.pm)
    if ($LightModel) {
        $pc = [regex]::Replace($pc, '(?m)^#\s*light_model:.*$', "# 低档模型（执行器/验收类会话使用；注释下一行可切回父会话模型）`nlight_model: $LightModel")
    }
    [System.IO.File]::WriteAllText($profileDst, $pc, (New-Object System.Text.UTF8Encoding($false)))
    $lmNote = if ($LightModel) { " 低档模型=$LightModel" } else { "" }
    Say "    docs/stack-profile.md（前端=$feDirs 后端=$beDirs 默认范围=$defaultScope$lmNote）" Green
    if (-not $LightModel) {
        Say "    提示：在生成的 docs/stack-profile.md 中取消 light_model 注释并填入低档模型，或生成时传 -LightModel provider/model，可为流水线执行器类会话省约一半单价" Gray
    }
} else {
    Say "    !! scaffold/stack-profile.md.template 缺失，跳过栈画像" Yellow
}

# 沙箱忽略项
$gitignore = Join-Path $Path '.gitignore'
$needLines = @('', '# 本机/容器闭环沙箱（deploy/* 生成）', 'sandbox/', '.local-env/')
if (Test-Path $gitignore) {
    $gi = [System.IO.File]::ReadAllText($gitignore, [System.Text.Encoding]::UTF8)
    if ($gi -notmatch 'sandbox/') {
        Add-Content -Path $gitignore -Value ($needLines -join "`n") -Encoding UTF8
        Say "    .gitignore 已追加 sandbox/" Green
    }
} else {
    Set-Content -Path $gitignore -Value ($needLines -join "`n") -Encoding UTF8
}

# ---------- 3. 兜底：确保 AGENTS.md 存在 ----------
# 唯一事实源是 scaffold/AGENTS.md.template；上面 §2b 已优先用它生成。
# 这里只处理"模板缺失但仍需一个可用 AGENTS.md"的极端情况：写最小指针，不重复维护铁律文案。
if (-not (Test-Path (Join-Path $Path 'AGENTS.md'))) {
    Say "`n==> 生成最小 AGENTS.md（scaffold/AGENTS.md.template 不可用时的兜底）" Cyan

    $projectAgents = @"
# AGENTS.md — 项目工作须知

> 本项目由 **AI-Dev-Framework** 生成（模板：``$Stack``）。
> 完整协作约定见 ``docs/00-项目约定.md``；门禁红线见项目根 ``scripts/`` 的五个入口。

## 必须遵守

1. 门禁必须由 ``scripts/*.sh`` 的**真实退出码**判定，禁止 ``|| true`` / ``; exit 0`` 式假通过。
2. 五入口 ``lint / build / test / health / e2e`` 不可增删。
3. 写代码的智能体不得验收自己的代码。
4. 只改自己职责的目录，绝不碰生产环境。

## 日常命令

``````powershell
powershell -File deploy/docker/up.ps1
powershell -File deploy/docker/verify.ps1
powershell -File deploy/docker/down.ps1
``````

``````bash
bash scripts/lint.sh && bash scripts/build.sh && bash scripts/test.sh
``````
"@
    Set-Content -Path (Join-Path $Path 'AGENTS.md') -Value $projectAgents -Encoding UTF8
    Say "    已生成最小 AGENTS.md ✔" Green
}

# ---------- 4. git init ----------
if (-not $NoGit) {
    Say "`n==> [4/6] 初始化 git 仓库" Cyan
    $git = 'C:\Program Files\Git\cmd\git.exe'
    if (-not (Test-Path $git)) { $git = 'git' }

    # git 会把 LF/CRLF 警告写到 stderr，PowerShell 会当成 NativeCommandError。
    # 所以这里临时放宽错误处理，靠 $LASTEXITCODE 判定真实结果，而不是靠异常。
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'

    Push-Location $Path
    try {
        & $git init -q > $null 2>&1
        $initOk = ($LASTEXITCODE -eq 0)
        # 主分支统一 main（git 2.28+）
        & $git symbolic-ref HEAD refs/heads/main > $null 2>&1

        # 自动启用仓库钩子（BOM 拦截 + 推送前文档同步）。
        # 为什么必须在这里做：git 的 core.hooksPath 是【本地配置】，不随仓库分发，
        # 克隆或新建仓库都不会自动生效。若交给用户"记得执行一次"，
        # 就等于把防线建立在人的记忆上——而这类"靠自觉"的保护迟早会失效。
        & $git config core.hooksPath .githooks > $null 2>&1
        $hooksOk = ($LASTEXITCODE -eq 0) -and (Test-Path (Join-Path $Path '.githooks'))

        # 让 .gitattributes 的 eol=lf 立即对整个工作区生效
        & $git add --renormalize . > $null 2>&1

        & $git add -A > $null 2>&1
        $addOk = ($LASTEXITCODE -eq 0)

        & $git -c user.name='AI-Dev-Framework' -c user.email='noreply@local' `
            commit -q -m "feat: 基于 $Stack 模板初始化项目 $Name" > $null 2>&1
        $commitOk = ($LASTEXITCODE -eq 0)

        if ($initOk -and $addOk -and $commitOk) {
            Say "    main 分支 + 首次提交 ✔" Green
        } elseif ($initOk -and $addOk) {
            Say "    git init 与 add 成功，但 commit 失败" Yellow
            Say "    （通常是没有配置 user.name / user.email，可手动 git commit）" Yellow
        } else {
            Say "    !! git 初始化失败，请检查 git 是否可用" Yellow
        }
        if ($hooksOk) {
            Say "    仓库钩子已启用（BOM 拦截 + 推送前文档同步）✔" Green
        } else {
            Say "    !! 仓库钩子未启用：手动执行 tools\install-hooks.ps1" Yellow
        }
    } finally {
        Pop-Location
        $ErrorActionPreference = $prevEAP
    }
} else {
    Say "`n==> [4/6] 跳过 git 初始化（-NoGit）" DarkGray
    Say "    注意：-NoGit 时钩子也不会启用，需先 git init 再跑 tools\install-hooks.ps1" DarkGray
}

# ---------- 5. 自检 ----------
Say "`n==> [5/6] 结构自检" Cyan
$gateCount = @(Get-ChildItem (Join-Path $Path 'scripts') -Filter *.sh -ErrorAction SilentlyContinue).Count
$missing = @()
foreach ($g in @('lint.sh','build.sh','test.sh','health.sh','e2e.sh')) {
    if (-not (Test-Path (Join-Path $Path "scripts\$g"))) { $missing += $g }
}
if ($missing.Count -eq 0) {
    Say "    五入口门禁齐全（$gateCount 个脚本）✔" Green
} else {
    Say "    !! 缺少门禁脚本: $($missing -join ', ')" Yellow
}
foreach ($req in @('AGENTS.md','.gitattributes','docs\requirements.md','docs\pipeline-status.md')) {
    if (Test-Path (Join-Path $Path $req)) { Say "    $req ✔" Green }
    else { Say "    !! 缺少 $req" Yellow }
}

# ---------- 完成 ----------
Say "`n==> [6/6] 完成" Green
Say "`n===== 项目已创建 =====" Green
Say "  名称: $Name" Gray
Say "  位置: $Path" Gray
Say "  技术栈: $Stack（$gateCount 个门禁脚本）" Gray
Say ""
Say "下一步（按顺序）：" Cyan
Say "  1. 写需求：编辑 docs\requirements.md（验收标准必须可测）" Gray
Say "  2. 让 AI 开工：在项目目录里对它说" Gray
Say "     「按 AGENTS.md 和 docs\requirements.md 实现 FR-1」" White
Say "  3. 装依赖（按本项目实际栈，详见 docs\stack-profile.md）：" Gray
if ($hasFe) { Say "       前端：cd frontend; npm install" Gray }
if ($hasBe) {
    switch ($Stack) {
        'react-python' { Say "       后端：cd backend; pip install -r requirements.txt" Gray }
        'vue-go'       { Say "       后端：cd backend; go mod download" Gray }
        'java-spring'  { Say "       后端：cd backend; mvn -B dependency:go-offline" Gray }
        'dotnet'       { Say "       后端：cd backend; dotnet restore" Gray }
        'jsp-servlet'  { Say "       后端：cd backend; mvn -B dependency:go-offline" Gray }
        default        { Say "       后端：见 backend/ 内的依赖说明" Gray }
    }
}
Say "  4. 跑门禁：bash scripts/lint.sh && bash scripts/build.sh && bash scripts/test.sh" Gray
Say "     有 Docker：powershell -File deploy\docker\up.ps1; powershell -File deploy\docker\verify.ps1" Gray
Say "     无 Docker：powershell -File deploy\local\setup.ps1; powershell -File deploy\local\up.ps1; powershell -File deploy\local\verify.ps1" Gray
Say ""
Say "  详细说明见项目内 docs\00-项目约定.md" Gray
