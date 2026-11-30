# 框架复用与 GitHub 推送使用指南

> 本文回答两个问题：① 这套框架能否复用？② 如何推送到 GitHub，以后每个项目如何利用？

> **先分清两种"建项目"方式**（不要混用）：
> - **本地首选**：用框架自带的 `tools\new-project.ps1` 一键生成独立新仓库（见 [`docs/00-快速开始.md`](00-快速开始.md) §1）。适合框架还只在本地/内网时。
> - **GitHub 托管后**：本文 §3 的「模式 A：Template 仓库」「模式 B：Submodule」，适合框架已公开到 GitHub 后，让协作者从网页一键派生。
>
> 两者的产物都是**独立于框架的新仓库**，但**资产不等价**，别混用：
> - `tools\new-project.ps1` 生成的是**完整项目**：模板代码 + `AGENTS.md` + `.github/`（CI）+ `deploy/` + `pipeline/` + `prompts/` + `.githooks/` + `tools/` + `docs/stack-profile.md`。
> - 模式 A（Use this template）拿到的是**整个框架仓库的副本**，包含全部资产，但里面还带着 `templates/`（5 套模板）——需要你自己 `cp` 一份模板到根、再删掉 `templates/`。
> - 模式 B（submodule）只有框架资产，**没有项目代码**，还要自己拷模板。
>
> 三条路的"日常怎么写需求、怎么跑门禁"确实一致（都靠 `scripts/*.sh` 五入口 + `pipeline/`），
> 但**起点不同**：只有 `new-project.ps1` 是"开箱即用"，其余两条都要手工补齐。

---

## 1. 结论：完全可以复用，而且"复用"是这套框架的设计目标

这套框架的**核心资产全部是"项目无关"的**，天然可复用：

| 可复用资产 | 位置 | 复用时是否需改动 |
|---|---|---|
| 规范文档（宪法） | `docs/01-开发规范文档.md` | 不改，全局通用 |
| 11 个角色提示词（9 规范 + 2 隐形） | `prompts/` | 不改（或按团队微调）；对照表见 `docs/04` §4.1 |
| 编排脚本骨架 | `pipeline/pipeline.workflow.js` | **不用改**：`meta` 由 DSH 工具参数提供（脚本内禁止内联），需求在运行时用 `args.requirement` 传入 |
| 隔离环境模板 | `deploy/docker-compose.yml` | 按项目增删服务 |
| CI 门禁流水线 | `.github/workflows/ai-dev-pipeline.yml` | 按语言替换构建命令 |
| 项目目录模板 | `templates/vue-go/`、`templates/react-python/` | 作为新项目起点复制 |

**一句话：框架是"库"，项目是"实例"。框架仓库管"怎么协作"，每个项目仓库管"协作出什么"。**

---

## 2. 推送到 GitHub（一次性操作）

### 2.1 在本地初始化框架仓库

```bash
cd ai-dev-framework
git init
git add .
git commit -m "feat: 初始化 AI 多智能体协同开发框架（规范+提示词+编排+隔离环境+模板）"
```

### 2.2 在 GitHub 创建远程仓库

1. 打开 https://github.com/new
2. 仓库名：`ai-dev-framework`（或你喜欢的名字）
3. 设为 **Public**（方便复用/协作）或 Private
4. **不要**勾选 "Initialize with README"（因为本地已有内容）

### 2.3 关联并推送

```bash
git remote add origin https://github.com/<你的用户名>/ai-dev-framework.git
git branch -M main
git push -u origin main
```

> 用 SSH 方式则：`git@github.com:<用户名>/ai-dev-framework.git`

### 2.4 启用仓库钩子（推送前自动同步文档）

**必须做一次**，否则本地的两道防线不生效（远端 CI 仍会兜底）：

```powershell
powershell -ExecutionPolicy Bypass -File tools\install-hooks.ps1
```

启用后每次 `git push` 前会自动检查文档与最新 tag 是否一致：

| 情况 | 行为 |
|---|---|
| 文档一致 | 直接放行 |
| 版本号/CHANGELOG 可机械修复 | **自动修复 + 暂存**，提示你补一次提交，推送继续 |
| 需要人写语义（如新增工具没进 README 目录地图） | **拒绝推送**，列出确切待补项 |

> 为什么不在 `pre-commit` 做这件事：提交阶段 tag 可能还没打（正常发版顺序是先提交、再打 tag），
> 此时强制同步会逼人写假版本号。推送是"对外发布"的动作，才是正确的判定时机。
>
> 临时绕过用 `git push --no-verify`，但**绕不过远端** `.github/workflows/docs-sync.yml`。

---

## 3. 每个新项目如何使用（两种模式）

> 如果你只想快速在**本机**起一个项目，优先用 `tools\new-project.ps1`（一条命令，含 `AGENTS.md`/门禁/CI/隔离环境），不必走下面的 GitHub 流程。下面两种模式是框架**公开到 GitHub 后**的派生方式。

### 模式 A：作为模板仓库克隆（推荐）

GitHub 支持把仓库标记为 Template，之后一键"用此模板新建仓库"。

**第一步：把框架仓库设为模板**

GitHub 仓库页 → **Settings** → 勾选 **"Template repository"**。

**第二步：每个新项目一键生成**

1. 打开框架仓库页 → 点绿色 **"Use this template"** → **"Create a new repository"**。
2. 填入新项目名，创建。
3. 得到的新仓库自动包含全部框架资产，但**独立于框架仓库**（改了不影响框架）。

**第三步：初始化项目代码**

```bash
git clone https://github.com/<用户名>/<新项目>.git
cd <新项目>

# 复制一个你需要的模板作为起点（如 React+Python）
# 注意用 templates/react-python/. 而不是 templates/react-python/* ：
#   bash 的 * 不匹配隐藏文件，用 /* 会漏掉 .gitignore / .gitattributes / .dockerignore，
#   而 .gitattributes 正是锁定 *.sh 为 LF 的那个文件——漏了它，新克隆的机器上
#   全部门禁脚本都会因 CRLF 而报 $'\r': command not found（AGENTS.md 坑 1）。
cp -r templates/react-python/. .        # 或 vue-go；注意结尾是 /. 不是 /*
rm -rf templates/                        # 不需要其他模板就删掉

git add . && git commit -m "feat: 基于 React+Python 模板初始化"
git push
```

> **模式 A 拿不到的东西**：`docs/stack-profile.md`（技术栈画像）不会随模板复制，
> 因为它是 `new-project.ps1` 按实际探测生成的。手工建项目时请自己创建一份，
> 否则编排器只能退化到"目录探测"来猜代码在哪——详见 [`docs/04`](04-门禁与命令契约.md) §4.3。

### 模式 B：作为 Git Submodule 引用（适合想让所有项目始终同步框架更新）

如果希望多个项目**始终共享同一份框架、且框架更新时各项目能同步升级**，用 submodule：

```bash
# 在新项目里
git init
git submodule add https://github.com/<用户名>/ai-dev-framework.git framework

# 以后框架更新，各项目同步：
cd framework && git pull origin main
```

> 权衡：
> - **模式 A**：各项目独立拷贝，互不影响，简单，但框架更新不会自动同步到旧项目。
> - **模式 B**：框架统一管理、可升级，但项目与框架耦合，升级可能引入不兼容。
> - 建议：**框架资产（规范/提示词/编排）用 submodule 共享；项目代码用模板独立**。或初期用模式 A，框架稳定后再考虑 submodule。

---

## 4. 每个项目的标准工作流（复用后的日常）

建立项目后，按这个循环跑：

```
1. 定目标
   └─ 人类在 Issue/需求里写清目标与验收标准

2. 启动编排
   └─ 用 pipeline/pipeline.workflow.js（或你选择的编排框架）
   └─ 传入 args.requirement

3. 智能体接力（全自动）
   └─ PM→架构→前端+后端并行→评审→测试→安全→部署staging

4. 门禁自动校验（CI 自动跑）
   └─ lint / build / 单测 / 集成 / 安全 / 性能

5. 人工介入点（最少 3 处）
   └─ 定目标、关键门禁审批、最终验收

6. 交付
   └─ Release + 测试报告 + 安全报告 + runbook + CHANGELOG
```

---

## 5. 每个项目需要"项目化定制"的部分（清单）

复用框架时，**只有以下几处需要按项目改**，其余照搬：

| 定制项 | 文件 | 改什么 |
|---|---|---|
| 项目名 | 编排调用时的工具 `meta` 参数 | `meta.name`（**不要写进脚本**：DSH 要求 meta 由工具参数提供，内联会导致加载失败） |
| 需求 | 编排调用时 | `args.requirement`（运行时传入，无需改文件） |
| 技术栈目录范围 | `docs/stack-profile.md` | `frontend_dirs` / `backend_dirs` / `default_scope`（改了目录结构必须同步） |
| 技术栈模板 | 选 `vue-go` 或 `react-python`，或新建 | 复制对应模板 |
| CI 构建命令 | `.github/workflows/ai-dev-pipeline.yml` | 换成实际语言的 lint/test/build |
| 隔离服务 | `deploy/docker-compose.yml` | 按项目增删 db/mq/redis 等 |
| 外部依赖 Mock | `deploy/mocks/` | 按项目接口写 WireMock 映射 |
| 门禁阈值 | 规范文档 §4 | 覆盖率、性能指标等 |

---

## 6. 框架本身的持续演进（让复用越来越省力）

每完成一个真实项目，把好用的东西**回填**进框架仓库，形成正循环：

- 好的角色提示词 → 更新 `prompts/`
- 新的语言模板（Java/.NET 等）→ 新增 `templates/<stack>/`
- 更完善的门禁 → 更新 `.github/workflows/`
- 踩过的坑 → 更新 `docs/01-开发规范文档.md`

这样框架会随使用不断变强，真正做到"为以后使用 AI 带来复用便利性"。

---

## 7. 快速决策表

| 你的场景 | 推荐做法 |
|---|---|
| 刚起步，先验证 | 模式 A：Template + 复制模板，跑 POC |
| 多个项目想统一升级框架 | 模式 B：Submodule 共享框架资产 |
| 想保留一份权威框架副本 | GitHub Template + 定期手动同步 |
| 担心框架改动影响老项目 | 模式 A（独立拷贝），框架稳定前别用 submodule |
