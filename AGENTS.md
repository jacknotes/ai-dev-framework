# AGENTS.md — 框架仓库工作须知

> 本文件会被 DeepSeek Harness / Claude Code 等工具**自动注入**到每个智能体的上下文。
> 它只写"必须知道、容易踩错"的内容；完整规范见 `docs/`。

---

## 1. 你在什么仓库里

这是 **AI-Dev-Framework 框架仓库本身**，不是业务项目。它是一套"模板的生产工厂"：
产出物是 `templates/` 下的项目起点，以及 `docs/` `prompts/` `pipeline/` `deploy/` 这些**项目无关的复用资产**。

**框架是"库"，项目是"实例"。** 框架仓库管"怎么协作"，项目仓库管"协作出什么"。

| 目录 | 作用 | 改动影响 |
|---|---|---|
| `docs/01` | 宪法：角色/流水线/门禁/隔离 | 改它等于改所有项目的规则 |
| `docs/02` | 复用方式 + GitHub 推送 | — |
| `docs/03` | 落地方案、为什么这样设计 | — |
| `docs/04` | 五入口命令契约（最工程化） | — |
| `prompts/` | 11 个角色提示词（9 规范角色 + 2 隐形角色，对照表见 `docs/04` §4.1） | 所有项目共享 |
| `pipeline/` | DSH workflow 编排脚本 | 所有项目共享 |
| `deploy/` | 隔离环境（Docker + 本机两套） | 所有项目共享 |
| `templates/` | 5 套技术栈项目起点 | 只影响新建项目 |
| `tools/` | 建项目 / 自检脚本 | — |

---

## 2. 五条铁律（违反即返工）

> 编号与 [`docs/01`](docs/01-开发规范文档.md) §1.1 **完全一致**——那里是唯一编号源，改编号必须两处同步，
> 否则 `docs/04` 与 `pipeline/` 注释里的"铁律四""铁律五"会指向另一条规则。

1. **门禁必须由真实退出码判定。** 任何 `return true` / `|| true` / `; exit 0` 式的"假通过"都是严重缺陷。这是本框架存在的前提；门禁同时不可跳过（不通过即退回上一环节，人类审批点不可被自动化绕过）。
2. **职责分离：写代码的智能体不得验收自己的代码。** 单元测试归开发，集成/UI/性能/安全归独立智能体。
3. **单一事实源。** 状态、决策、产物只落在 Git 仓库 + 文档目录，不依赖智能体的"记忆"。
4. **最小权限 / 只改自己职责的目录。** 前端智能体不碰 `backend/`，测试智能体不碰业务代码，评审智能体只读；靠工具/沙箱隔离实现，不靠提示词口头约束。
5. **绝不碰生产。** 所有自动化只打在一次性 staging；测试凭证绝不包含生产密钥。

---

## 3. 改了东西必须跑的验证

```powershell
# 全量自检（语法 + 契约完整性 + 编码 + BOM + 换行符 + 吞码）
# 用启动器跑：它会先自动修所有 .ps1 的 BOM，再执行（见坑 4）
powershell -ExecutionPolicy Bypass -File tools\run.ps1 verify
```

**为什么用 `run.ps1` 而不是直接跑 `verify-framework.ps1`**：编辑工具会吃掉 `.ps1` 的 BOM，
直接跑可能因编码问题崩掉。启动器是纯 ASCII 的，永远不会因此失效，且会先把 BOM 修好。

最低要求：**25 个必需 `scripts/*.sh`（另有 `perf.sh` / `rollback.sh` 可选）必须全部通过 `bash -n` 语法检查**，且每个模板的 5 个入口齐全。

---

## 4. 四个最容易踩的坑（细节见 [docs/05-维护知识手册.md](docs/05-维护知识手册.md)）

> 本节只留结论；事故复盘、根因分析、三道防线表、手工兜底代码全部在手册里，按需读取。

1. **`.sh` 必须 LF**：`.gitattributes` 已锁定 `*.sh text eol=lf`，**不要删**；CRLF 会让全部 32 个门禁脚本在新克隆机器上失效，报错不指向换行符。
2. **覆盖率排除**：`vite.config.ts` 的 `coverage.exclude` 必须排除入口/声明/测试/构建产物，否则模板开箱即红。
3. **Python 依赖用兼容区间**（`>=x,<y`），钉死版本会在新 Python 上装不上；Maven 钉版是社区惯例，有意为之。
4. **含中文的 `.ps1` 必须有 UTF-8 BOM**（编辑工具会悄悄吃掉，报错不指向编码，且丢 BOM 后仍是合法 UTF-8）。改 `.ps1` 一律用启动器：`powershell -ExecutionPolicy Bypass -File tools\run.ps1 verify`——`run.ps1` 纯 ASCII 永远能启动，且会先自动修好所有 BOM。三道防线与手工兜底见手册；另注意 **pwsh 批量改写含中文文件会按 ANSI 误读致全文乱码**，改含中文的文件一律用编辑工具的 edit 接口。

---

## 5. 新增一套技术栈模板的正确做法

```powershell
# 1. 复制一个结构最接近的现有模板
Copy-Item templates\react-python templates\my-stack -Recurse

# 2. 只改这些：backend/ 或 frontend/ 的实现、5 个 scripts、docs/api-spec.yaml
#    绝对不要改：scripts 的文件名、退出码语义、docs/ 的章节结构

# 3. 验证（会做语法检查 + 契约完整性检查）
powershell -ExecutionPolicy Bypass -File tools\verify-framework.ps1 -Stack my-stack
```

**判据**：新模板必须让 `bash -n` 全过，且 5 个入口都存在。能否真实跑通取决于本机工具链，
但**必须诚实标注**"未安装工具 → 明确失败"，绝不能静默返回 0。

---

## 6. 新项目怎么开始（给用户的一句话答案）

```powershell
powershell -ExecutionPolicy Bypass -File tools\new-project.ps1 -Name 我的项目 -Stack react-python -Path D:\ai\我的项目
```

生成的是**独立的新仓库**，自带 `AGENTS.md`、`docs/`、五入口 `scripts/`、CI、隔离环境，
以及 `pipeline/` + `prompts/`（**项目自包含，可在项目内直接跑流水线**）和 `docs/stack-profile.md`（技术栈画像）。

**技术栈画像（v2.4）**：`docs/stack-profile.md` 顶部的 YAML 块告诉编排器"代码在哪几个目录"
（`frontend_dirs` / `backend_dirs` / `default_scope`）。编排器据此限定 AI 的修改范围，
**不再硬编码 `frontend/`**——`jsp-servlet` 没有前端目录，硬编码会指向不存在的路径。
→ **改了目录结构必须同步改这个文件**，否则 AI 会改错地方。
详见 [`docs/04`](docs/04-门禁与命令契约.md) §4.3。

**对话式引导协议（用户在框架仓库会话中表达开发意图时，按此引导）：**

1. **听需求 → 推荐模板**：用户描述想做什么，对照 `templates/` 下 5 套技术栈（react-python/vue-go/java-spring/dotnet/jsp-servlet）推荐最合适的一套并说明理由，**用户确认后**才执行 `new-project.ps1` 生成；
2. **引导到新项目**：生成后告诉用户"到新项目目录的 agent 会话中继续"，项目级 `AGENTS.md` 已内置开工引导协议（介绍项目 → 选团队档位 → 初始化 git → 环境就绪检查）；
3. **不代做**：框架会话不代替用户在新项目里做决定——档位选择、git 初始化、环境安装都由新项目会话引导用户逐步确认。

**测试环境一键安装**：读到 `deploy/README.md` 后先向用户确认，同意后再执行
`powershell -NoProfile -ExecutionPolicy Bypass -File deploy\install.ps1`（探测工具链 → 选后端 → 装资源 → 五道门禁）。

**流水线运行位置（token 成本硬规则）**：AI 多智能体流水线（`pipeline/pipeline.workflow.js`）必须在**新项目目录打开的会话**中运行（`projectRoot` 用 `"."`）。
DSH 会给每个子智能体注入"会话所在目录"的 AGENTS.md 指令链——在框架仓库里运行，全部子智能体都会背框架级指令，既贵又与项目无关。

**可访问性约定**：所有服务端口发布在 **127.0.0.1**（前端 13000 / 后端 18080 / DB 15432 / Mock 18081 / ZAP 18090，实际以各模板 compose 为准）。隔离防的是"生产与局域网"，不是"本机用户"——`internal: true` 已移除（实测它会让 ports 发布失效，本机用户反而无法访问）。

---

## 7. 提交规范

Conventional Commits：`<type>(<scope>): <subject>`，type ∈ `feat|fix|docs|test|refactor|chore|perf|security`。

分支：`main`（受保护）← `develop` ← `feature/*`。

---

## 8. 文档同步：版本号只有一个来源（git tag）

> 机制细节、三道防线表、自动修范围、发版顺序见 [docs/05-维护知识手册.md](docs/05-维护知识手册.md)，按需读取。

- **唯一事实源是最新 git tag**；README 版本行 / README §5 标题 / CHANGELOG 条目由 `tools/sync-docs.ps1` 推导，`AUTO-SYNC` 注释块内**禁止手改**。
- 三道防线：`.githooks/pre-push`（本地）、`.github/workflows/docs-sync.yml`（远端兜底）、`sync-docs.ps1 -Fix`（手动）。钩子没启用会在自检的「仓库钩子启用状态」一节报红（不在 `[1/8]…[8/8]` 编号内）。
- **发版顺序必须"先 tag 后同步"**：`git tag -a vX.Y.Z -m "…"` → `tools\sync-docs.ps1 -Fix` → 润色 CHANGELOG 文字（不改版本号与日期）→ 提交推送。反过来的顺序会退回"人猜版本号"。
- CHANGELOG 草稿标注"未经人工润色"：润色文字可以，改版本号与日期会重新变红。
