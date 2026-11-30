# AI 多智能体协同开发框架 — 使用说明

> **框架名称**：AI-Dev-Framework（AI 多智能体协同开发闭环框架）
<!-- AUTO-SYNC:BEGIN version -->
> **版本**：v1.7.0 ← 自动同步自最新 git tag（`tools/sync-docs.ps1` 生成，勿手改）
<!-- AUTO-SYNC:END version -->
> **目标**：让 AI 工具自动完成「编程 → 测试 → 部署 → 交付」，极少人工干预，并形成规范文档。
> **当模板用（一条命令）**：`powershell -ExecutionPolicy Bypass -File tools\new-project.ps1 -Name 项目名 -Stack react-python -Path D:\ai\项目名`
> **第一次用**：直接看 [`docs/00-快速开始.md`](docs/00-快速开始.md)（5 分钟上手）。

---

## 0. 这个框架是什么

> **一个「编排器」+ 多个「职责独立的智能体」+ 一个「Git 仓库单一事实源」+ 一系列「质量门禁」+ 一套「隔离测试环境」。**

写代码的 AI 和验收代码的 AI 必须是**不同的智能体**（四眼原则），否则会"自己证明自己写对了"。所有智能体无状态，靠 Git 仓库交接，用完即弃。

### 库 vs 实例

```
框架仓库（本仓库）  = 库       →  管"怎么协作"：规范/提示词/编排/门禁/隔离/模板
新项目仓库（生成的） = 实例     →  管"协作出什么"：业务代码 + 该项目的文档与运行环境
```

框架升级**不会自动影响旧项目**（各自独立），需要时手动同步——这是刻意选择：避免"改框架把老项目搞挂"。

---

## 1. 目录结构（完整地图）

```
ai-dev-framework/
├── README.md                          # 本文档：总览 + 导航（从这里开始）
├── AGENTS.md                          # ★ AI 进入本仓库时的自动注入须知
├── LICENSE                            # MIT
├── .gitignore
├── .gitattributes                     # ★ 锁定 .sh 为 LF（没有它门禁在新克隆机器上会全废）
├── docs/
│   ├── 00-快速开始.md                  # ★ 使用者入口：一条命令建项目 → 开始 AI 编程
│   ├── 01-开发规范文档.md              # 交付物1：框架"宪法"（角色/流水线/门禁/隔离）
│   ├── 02-复用与GitHub推送指南.md      # 交付物2：框架复用方式 + 推送 GitHub 步骤
│   ├── 03-AI全闭环落地方案.md          # 交付物3：角色分工决策 + 闭环 + 隔离环境落地方案
│   ├── 04-门禁与命令契约.md            # 交付物4：五入口契约 + 可选 perf 入口 + 角色对照表
│   └── 05-维护知识手册.md              # 维护者知识按需查阅（四个坑复盘/版本同步机制/发版顺序）
├── .github/
│   ├── dependabot.yml                  # Actions 依赖自动升级提醒（钉版 SHA 后由它提醒跟进）
│   └── workflows/                      # CI：框架自检 / 模板流水线 / 文档同步
├── prompts/                           # 交付物5：11个角色提示词（9规范角色+2隐形角色）
│   ├── 00-orchestrator.md             #   编排器
│   ├── 01-pm.md                       #   需求/PM
│   ├── 02-architect.md                #   架构师
│   ├── 03-frontend-backend.md         #   前端/后端（含后端语言变体）
│   ├── 04-reviewer.md                 #   代码评审
│   ├── 05-qa.md                       #   测试 QA
│   ├── 06-security.md                 #   安全（红队）
│   ├── 07-devops.md                   #   运维 DevOps
│   ├── 08-human-approver.md           #   人类审批话术模板
│   ├── 09-fixer.md                    #   修复智能体（隐形角色，docs/04 §4.1）
│   └── 10-gate-executor.md            #   门禁执行器（隐形角色，门禁不可伪造）
├── pipeline/
│   └── pipeline.workflow.js           # 交付物6：DSH workflow 编排脚本（门禁真实执行+失败重试）
├── scaffold/                          # 交付物7：复制进每个新项目的通用文件模板
│   ├── AGENTS.md.template             #   项目级 AI 须知
│   ├── gitattributes.template         #   项目级换行符锁定
│   ├── CHANGELOG.md.template          #   变更日志骨架
│   ├── stack-profile.md.template      #   技术栈画像（编排器据此定位代码目录，docs/04 §4.3）
│   └── docs-00-项目约定.md.template    #   给人看的项目协作约定
├── tools/                             # ★ 框架工具（一键建项目 / 自检 / 文档同步）
│   ├── new-project.ps1                #   从模板生成独立新项目
│   ├── verify-framework.ps1           #   框架自检（语法/契约/编码/换行符/吞码）
│   ├── sync-docs.ps1                  #   ★ 文档同步门禁（版本号对齐最新 tag，见 §6）
│   ├── usage-sampler.mjs              #   编排器 token 用量采样辅助
│   └── run.ps1                        #   BOM 自愈启动器（纯 ASCII，永不失效）
├── .githooks/                         # git 钩子（新项目自动启用；克隆仓库需 install-hooks.ps1）
│   └── pre-commit                     #   拦截含中文却丢 BOM 的 .ps1
├── deploy/                            # 交付物8：隔离环境
│   ├── install.ps1                    #   一键安装（探测工具链 → 选后端 → 装资源 → 五道门禁）
│   ├── docker/                        #   ★ Docker 方案（推荐，完整五重隔离）
│   │   ├── README.md                  #     前置条件、用法、隔离强度对比
│   │   ├── setup.ps1                  #     重启后一次性配置（镜像加速器+WSL2校验）
│   │   ├── up.ps1                     #     启动（复制模板到沙箱 → build → up → 等 healthy）
│   │   ├── verify.ps1                 #     容器内执行五道门禁
│   │   ├── down.ps1                   #     销毁（容器/网络/卷/镜像）
│   │   └── daemon.json                #     镜像加速器配置模板
│   ├── local/                         #   本机方案（无 Docker 时降级）
│   │   ├── README.md                  #     能力边界与安全设计
│   │   ├── setup.ps1                  #     一次性准备（venv+依赖）
│   │   ├── up.ps1                     #     启动（幂等，绑定 127.0.0.1）
│   │   ├── verify.ps1                 #     执行五道门禁并汇总
│   │   └── down.ps1                   #     销毁（进程树+数据）
│   ├── docker-compose.yml             #   框架级隔离环境（前端/后端/db/mock/test-runner/zap）
│   ├── Dockerfile.backend             #   后端镜像模板（最小镜像+非root）
│   └── mocks/
│       └── wiremock-mappings.json     #   外部依赖 Mock 示例
├── templates/                         # 交付物9：可直接复制的项目起点
│   ├── react-python/                  #   React 18 + TS + Vite ／ FastAPI
│   ├── vue-go/                        #   Vue 3 + TS + Vite ／ Go 1.22
│   ├── java-spring/                   #   React + Spring Boot 3.3 ／ Java 21
│   ├── dotnet/                        #   Vue 3 ／ ASP.NET Core 8
│   └── jsp-servlet/                   #   JSP 3.1 + Servlet 6 ／ Tomcat 10.1（按模块切分）
└── .github/
    ├── ISSUE_TEMPLATE/task.md         # Issue 模板（含可测验收标准）
    ├── pull_request_template.md       # PR 模板（含契约一致性自检）
    └── workflows/
        ├── ai-dev-pipeline.yml        # 交付物10：CI/CD 自动门禁（按技术栈分流）
        └── framework-selfcheck.yml    # 框架自身自检（跑 tools/verify-framework.ps1）
```

> 每个模板都自带 `scripts/{lint,build,test,health,e2e}.sh` **五入口必需契约**，
> 新增技术栈只需实现这 5 个脚本，编排器与 CI 零改动（见 [`docs/04`](docs/04-门禁与命令契约.md)）。
> 另有**可选入口**：`scripts/perf.sh`（性能门禁，2/5 模板提供）与 `scripts/rollback.sh`（部署回滚，5/5 模板提供）。
> 提供则按真实退出码判定，不提供则诚实跳过、不计为通过。
> 所以 `templates/` 下实际共 **32 个 `.sh`** = 25 个必需 + 2 个 `perf.sh` + 5 个 `rollback.sh`。

---

## 2. 一条命令建项目

```powershell
powershell -ExecutionPolicy Bypass -File tools\new-project.ps1 -Name 我的项目 -Stack react-python -Path D:\ai\我的项目
```

可选技术栈：`react-python`（默认）、`vue-go`、`java-spring`、`dotnet`、`jsp-servlet`。
生成的是**完全独立的新仓库**（自带 `.git`、`AGENTS.md`、五入口 `scripts/`、CI、隔离环境）。

> 详细步骤、首次怎么开工、三种使用模式、FAQ 都在 [`docs/00-快速开始.md`](docs/00-快速开始.md)。

---

## 3. 阅读导航

| 你想做什么 | 看哪里 |
|---|---|
| 第一次用、5 分钟上手 | [`docs/00-快速开始.md`](docs/00-快速开始.md) |
| 理解"为什么这样设计"（宪法） | [`docs/01-开发规范文档.md`](docs/01-开发规范文档.md) |
| 复用 / 推 GitHub | [`docs/02-复用与GitHub推送指南.md`](docs/02-复用与GitHub推送指南.md) |
| 角色分工决策、闭环、隔离方案 | [`docs/03-AI全闭环落地方案.md`](docs/03-AI全闭环落地方案.md) |
| 改门禁 / 懂五入口契约 | [`docs/04-门禁与命令契约.md`](docs/04-门禁与命令契约.md) |
| 维护者知识（四个坑复盘、版本同步机制、发版顺序） | [`docs/05-维护知识手册.md`](docs/05-维护知识手册.md) |
| 隔离环境（Docker，推荐） | [`deploy/docker/README.md`](deploy/docker/README.md) |
| 隔离环境（无 Docker） | [`deploy/local/README.md`](deploy/local/README.md) |
| 角色提示词模板 | [`prompts/`](prompts/) |
| DSH 编排脚本 | [`pipeline/pipeline.workflow.js`](pipeline/pipeline.workflow.js) |

---

## 4. 框架自检

```powershell
# 全量自检（176 项：语法 + 契约完整性 + 编码 + BOM + 换行符 + 吞码）
# 用启动器跑：它会先自动修所有 .ps1 的 BOM，再执行自检
powershell -ExecutionPolicy Bypass -File tools\run.ps1 verify

# 只修 BOM，不跑任何检查
powershell -ExecutionPolicy Bypass -File tools\run.ps1 check
```

改完任何模板/脚本后**必须**跑一遍。这是框架仓库唯一的质量底线。

> **为什么用 `run.ps1` 而不是直接跑 `verify-framework.ps1`**：
> 编辑工具会悄悄吃掉 `.ps1` 的 UTF-8 BOM，导致 PowerShell 5.1 按 GBK 解码中文、
> 报出与编码无关的语法错误。如果被吃 BOM 的恰好是自检脚本本身，自检就跑不起来（死循环）。
> `run.ps1` 是**纯 ASCII** 的，不可能因丢 BOM 而失效，因此总能在运行前把 BOM 修好。
> 详见 [`AGENTS.md`](AGENTS.md) 坑 4。

**启用钩子**（两道本地防线：BOM 拦截 + 推送前文档同步）：

```powershell
powershell -ExecutionPolicy Bypass -File tools\install-hooks.ps1
```

| 场景 | 是否需要手动执行 |
|---|---|
| `new-project.ps1` 生成的新项目 | ❌ **已自动启用** |
| 新克隆本框架仓库 | ✅ 需执行一次 |
| 已存在的旧项目 | ✅ 需执行一次（且需先补 `.githooks/`） |

> **为什么 git 不能自动完成**：`core.hooksPath` 存在 `.git/config`，是**本地配置**，
> 不在版本控制里，克隆时不会被带过去。git 出于安全考虑也不会自动执行仓库内的钩子——
> 否则克隆一个仓库就等于运行陌生人的代码。
>
> 所以不靠"记得"：新项目由 `new-project.ps1` 自动装；存量仓库由**自检中的「仓库钩子启用状态」一节**检查
> `core.hooksPath`，没启用就报红（红了你就会看到）。注意它不在 `[1/8]…[8/8]` 的编号体系内——
> `[1/8]` 查的是"框架关键资产"，钩子检查是单独的一节。

---

## 5. 文档同步（版本号只有一个来源）

**问题**：README 曾长期写着「v1.4.1」，而 `git tag` 最新已是 v1.4.2 / v1.5.0 / v1.5.1。
没有任何检查会因此变红，所以漂移能无声地活很久。

**根因**不是"忘了改"，而是**版本号有两个事实源**：人手写一个、git 记一个。
所以解法不是"下次记得改"，而是**消灭第二个事实源**——文档里的版本号一律从 tag 推导：

```
git tag（唯一事实源）
   ↓ tools/sync-docs.ps1
README 版本行 / README §5 标题 / CHANGELOG 条目
```

```powershell
# 只检查（有漂移 → exit 1，逐条列出）
powershell -ExecutionPolicy Bypass -File tools\sync-docs.ps1

# 自动修复可机械推导的部分（版本号 / §5 标题 / CHANGELOG 草稿）
powershell -ExecutionPolicy Bypass -File tools\sync-docs.ps1 -Fix
```

**三道防线，都不依赖"记得"**：

| 防线 | 位置 | 行为 |
|---|---|---|
| 本地 | `.githooks/pre-push` | 推送前自动修 + 暂存；需人写语义的则**拒绝推送** |
| 远端 | `.github/workflows/docs-sync.yml` | 钩子未启用 / 被 `--no-verify` 绕过时兜底 |
| 手动 | `tools/sync-docs.ps1` | 随时可跑 |

**脚本能修什么、故意不修什么**：版本号、§5 标题、CHANGELOG 段落可从 git 安全推导，自动修。
但「README 是否提到所有实际存在的资产」**只报告不代写**——自动往目录地图插行只会产生
读不懂的文案，而"看起来对但说不通"的文档比缺失更糟。语义补充由 agent 按清单完成。

> 详细机制（含发版顺序、`AUTO-SYNC` 区块约定）见 [`AGENTS.md`](AGENTS.md) §8。

---

<!-- AUTO-SYNC:BEGIN status -->
## 5. 当前状态（v1.7.0）
<!-- AUTO-SYNC:END status -->

核心能力均已落地：门禁真实退出码判定 + 失败退回重试、五入口必需契约 + 可选性能入口、CI 技术栈自动分流、
5 套技术栈模板、`tools/new-project.ps1` 一键建项目、`tools/verify-framework.ps1` 自检（176 项）+ `tools/run.ps1` BOM 自愈启动器、
`deploy/docker` + `deploy/local` 两套隔离环境、框架与模板双 `AGENTS.md`（含对话式开工引导协议）、
`tools/sync-docs.ps1` 文档同步门禁（版本号唯一事实源为 git tag，见 §5）。

**v1.5.1 新增**：
- **文档同步门禁**（`tools/sync-docs.ps1`）——根治"README 写 v1.4.1、tag 已 v1.4.2"这类漂移：
  版本号改为从 git tag 推导，README 用 `AUTO-SYNC` 区块包住，禁止手改。
  三道防线：`pre-push` 钩子（可修则自动修，需人写则拒绝推送）+ CI 兜底 + 自检第 8 项。
  **故意不自动写的部分**：README 是否提到所有实际资产——只报告不代写，编造文档比缺失更糟。

**v1.5.0 新增**：
- **部署回滚**（可选入口 `scripts/rollback.sh`）——此前"自动回滚"只是 `nextAction` 文案，
  现在部署前打镜像快照、失败时真实恢复并 `--no-build` 重启。**真实 Docker 实测通过**
  （`GOOD-v1 → 部署 BROKEN-v2 → 回滚 → 容器内容恢复 GOOD-v1`）。
  已知限制：数据卷不回滚；仅 Docker 部署可用。
- **区分"部署失败"与"环境未就绪"**——后者不回滚（服务没起来，没有新版本可退），
  回滚只会掩盖"环境没装好"。
- **技术栈画像** `docs/stack-profile.md`——编排器读数据决定目录布局，不再硬编码 `frontend/`；
  修复 jsp-servlet（无前端目录）被指向不存在路径的问题。三级回退，永不硬编码。
- **项目自包含**——`new-project.ps1` 复制 `pipeline/` 与 `prompts/`，
  修复"AGENTS.md 说在本项目跑流水线，但项目里没有脚本"的文档与实现冲突。

**v1.4.1 新增**：
- **性能门禁**（可选入口 `scripts/perf.sh`）——提供则真实判定，不提供则诚实跳过；不破坏五入口可插拔性；
- **提交状态校验**——评审前验证开发会话是否真的做了增量提交，否则标记评审依据不可信（防静默评错对象）；
- **git 交付**（`args.gitDeliver`，默认关闭）——本地打 tag，推送需二次显式开启，默认绝不推送；
- **自检 `-Fix`**——自动补 `.ps1` 的 UTF-8 BOM，写回后重新读盘验证。

**v1.4.0 新增**：
- **角色对照表**（`docs/04` §4.1）——宪法 9 个规范角色 ↔ 运行时 12 个执行角色的映射，
  含此前只存在于代码里的 4 个隐形角色（`developer`/`reviewerLight`/`fixer`/`gate-executor`）；
- **5 项 token 节省**——架构摘要截断、角色输出预算、执行器只回报不分析、评审改看 `git diff`、校验走低档模型；
- **2 个 P0 门禁缺陷修复**——e2e 三态判定（原 `gE2EPassed` 恒真）、交付物存在性校验。

**v1.3 新增**：
- **团队预设三档**（quickfix/feature/full）——按任务规模裁剪智能体，小修复不必全员上阵；
- **对话式开工引导**——说需求 → 推荐模板 → 选档位 → 引导 git → 环境就绪 → 说"开始"，全流程对话完成；
- **服务本机可访问**——全部端口发布到 `127.0.0.1`（前端 13000 / 后端 18080 / DB 15432），
  移除 `internal: true`（实测它会让 ports 发布失效）；隔离防"生产与局域网"，不防"本机用户"。

**已知待办（诚实列出）**：
① 真实 e2e 用例——当前无 `tests/e2e/` 时明确跳过（非"通过"），仅 react-python 有 2 个真实用例；
② 首次验证 Java/.NET/JSP 模板的 `build/test`（本机无对应工具链）；
③ 项目首次 `npm install` 后提交 `package-lock.json`；
④ 每个项目跑完后回填复用资产；
⑤ 契约测试（Schemathesis/Pact）零实现；⑥ 部署回滚仅 Docker 可用且不回滚数据卷；
⑦ 性能门禁 3/5 模板未提供 `perf.sh`（诚实跳过）；⑧ PR/Release 自动化刻意不做（生产发布闸门须人类审批）。
