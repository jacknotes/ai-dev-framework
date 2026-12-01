# AGENTS.md — 框架仓库工作须知

> 本文件会被 DeepSeek Harness / Claude Code 等工具**自动注入**到每个智能体的上下文。
> 只写"必须知道、容易踩错"的结论；完整规范见 `docs/`，按需读取，不要背进上下文。

## 1. 这是框架仓库，不是业务项目

"模板的生产工厂"：产出物是 `templates/`（5 套技术栈项目起点）与 `docs/` `prompts/` `pipeline/` `deploy/`（项目无关的复用资产）。框架管"怎么协作"，项目管"协作出什么"。

目录速查：`docs/01` 宪法（角色/门禁/隔离，改它=改所有项目规则）｜`docs/04` 五入口命令契约｜`docs/05` 维护知识手册（事故复盘）｜`prompts/` 11 个角色提示词（对照表见 docs/04 §4.1）｜`pipeline/` DSH workflow 编排脚本｜`tools/` 建项目/自检。

## 2. 五条铁律（违反即返工；编号与 [docs/01](docs/01-开发规范文档.md) §1.1 一致，那里是唯一编号源）

1. **门禁必须由真实退出码判定**——`|| true` / `; exit 0` 式假通过是严重缺陷；门禁不可跳过。
2. **写代码的智能体不得验收自己的代码**——集成/UI/性能/安全归独立智能体。
3. **单一事实源**——状态、决策、产物只落 Git 仓库 + 文档目录，不靠智能体记忆。
4. **最小权限**——只改自己职责的目录；靠工具/沙箱隔离，不靠提示词口头约束。
5. **绝不碰生产**——自动化只打一次性 staging；测试凭证不含生产密钥。

## 3. 改了东西必须跑的验证

```powershell
powershell -ExecutionPolicy Bypass -File tools\run.ps1 verify
```

必须用启动器 `run.ps1`（纯 ASCII，永远能启动）：它会先自动修所有 `.ps1` 的 BOM 再执行。最低要求：25 个必需 `scripts/*.sh`（`perf.sh`/`rollback.sh` 可选）全过 `bash -n`，每个模板 5 个入口齐全。

## 4. 四个最容易踩的坑（细节与复盘见 [docs/05-维护知识手册.md](docs/05-维护知识手册.md)）

1. **`.sh` 必须 LF**：`.gitattributes` 已锁定，不要删；CRLF 会让全部门禁脚本失效且报错不指向换行符。
2. **覆盖率排除**：`vite.config.ts` 的 `coverage.exclude` 必须排除入口/声明/测试/构建产物，否则模板开箱即红。
3. **Python 依赖用兼容区间**（`>=x,<y`）；Maven 钉版是社区惯例，有意为之。
4. **含中文的 `.ps1` 必须有 UTF-8 BOM**（编辑工具会悄悄吃掉，报错不指向编码）——改 `.ps1` 一律走启动器 `run.ps1 verify`；**改含中文的文件一律用编辑工具的 edit 接口**（pwsh 批量改写会按 ANSI 误读致全文乱码）。

## 5. 新增技术栈模板 / 新建项目

```powershell
# 新增模板：复制结构最接近的现有模板，只改实现+5 个 scripts+docs/api-spec.yaml；
#   绝不改 scripts 文件名、退出码语义、docs 章节结构；然后：
powershell -ExecutionPolicy Bypass -File tools\verify-framework.ps1 -Stack my-stack
# 新建项目：
powershell -ExecutionPolicy Bypass -File tools\new-project.ps1 -Name 我的项目 -Stack react-python -Path D:\ai\我的项目
```

判据：`bash -n` 全过 + 5 入口齐全；未安装工具必须明确失败，绝不静默返回 0。

## 6. 对话式引导与流水线运行位置

**用户在框架仓库会话表达开发意图时**：对照 5 套模板推荐并**经用户确认**后才执行 `new-project.ps1`；生成后引导"到新项目目录的 agent 会话中继续"（项目级 AGENTS.md 已内置开工引导协议）；框架会话**不代做**项目内决定（档位/git/环境安装都由新项目会话逐步确认）。测试环境一键安装：先确认，再执行 `deploy\install.ps1`。

**流水线运行位置（token 成本硬规则）**：`pipeline/pipeline.workflow.js` 必须在**新项目目录打开的会话**中运行（`projectRoot="."`）——DSH 给每个子智能体注入"会话所在目录"的 AGENTS.md 指令链，在框架仓库运行会让全部子智能体背框架级指令，既贵又无关。

**技术栈画像**：`docs/stack-profile.md` 顶部 YAML 块声明 `frontend_dirs`/`backend_dirs`/`default_scope`，编排器据此限定修改范围（不硬编码 `frontend/`，jsp-servlet 无前端）；**改目录结构必须同步该文件**。可在其中声明 `light_model: provider/model`——流水线执行器类会话（占一次 run 的 40-60%）用低档模型，是最大的单项 token 节省杠杆。详见 [docs/04](docs/04-门禁与命令契约.md) §4.3。

**可访问性**：服务端口全部发布在 127.0.0.1（实际以各模板 compose 为准）；隔离防"生产与局域网"，不是"本机用户"。

## 7. 提交规范

Conventional Commits：`<type>(<scope>): <subject>`，type ∈ `feat|fix|docs|test|refactor|chore|perf|security`。分支：`main`（受保护）← `develop` ← `feature/*`。

## 8. 文档同步：版本号唯一来源是 git tag（机制见 [docs/05](docs/05-维护知识手册.md)）

- README 版本行 / CHANGELOG 条目由 `tools/sync-docs.ps1` 推导，`AUTO-SYNC` 块内禁止手改；三道防线：pre-push 钩子 + docs-sync CI + `sync-docs.ps1 -Fix`。
- 发版顺序必须**先 tag 后同步**：`git tag -a vX.Y.Z` → `sync-docs.ps1 -Fix` → 润色 CHANGELOG（不改版本号与日期）→ 提交推送。
