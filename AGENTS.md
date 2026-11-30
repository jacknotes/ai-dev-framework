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

## 4. 四个最容易踩的坑（血泪教训）

### 坑 1：换行符。`.sh` 必须是 LF

Windows 上 `core.autocrlf=true` 会把 `.sh` 检出成 CRLF，bash 报 `$'\r': command not found`，
**全部门禁脚本（5 模板 × 5 必需入口 = 25 个，另有 2 个可选 `perf.sh` + 5 个可选 `rollback.sh`，合计 32 个 `.sh`）在新克隆的机器上会全部失效**，而报错完全不指向换行符。
→ 仓库根必须有 `.gitattributes` 锁定 `*.sh text eol=lf`。**不要删它。**

### 坑 2：覆盖率门槛把无业务逻辑文件算进去了

`main.tsx`、`vite-env.d.ts`、`dist/` 被算进分母，导致模板开箱即红
（`coverage for functions (66.66%) does not meet 80%`）。
→ `vite.config.ts` 的 `coverage.exclude` 必须排除入口/声明/测试/构建产物。

### 坑 3：钉死依赖版本会在新版 Python 上装不上

`pydantic==2.9.2` 在 Python 3.14 无预编译 wheel，被迫源码编译 `pydantic-core` 而失败。
→ 用兼容区间 `>=x,<y`；需要可复现时另生成 `requirements.lock.txt`。

### 坑 4：`.ps1` 的 UTF-8 BOM 会被编辑工具悄悄吃掉

**真实事故（2026-11-29，共复发 4 次）**：用编辑工具改 `tools/verify-framework.ps1`，
工具把文件重写成 **UTF-8 无 BOM**。PowerShell 5.1 按系统 ANSI/GBK 解码中文，
报出 `The string is missing the terminator` —— **报错完全不指向编码**，
而且这个文件恰好是"跑自检的那个脚本"，自检本身直接崩了。

**最阴的地方**：丢 BOM 的文件**仍然是合法 UTF-8**，所以 UTF-8 合法性检查抓不到它。

#### 为什么会崩（实测结论，不是猜测）

含中文但无 BOM **不一定崩**，只输出乱码；**崩是有条件的**：
某些中文字符按 GBK 解码后会变成 ASCII 的引号/反引号，吃掉字符串终止符。
实测会崩的字符包括：`中 文 输 出 测 试 （ ） ： “ ” ’ ！ ？ 、 。 ； 【 】`。
所以"上次改了没崩"不代表这次安全——**这是概率问题，不是确定性问题**。

#### 根治方案：`tools/run.ps1`（纯 ASCII 启动器）

**不要再用"记得检查 BOM"这种靠自觉的办法。** 正确做法是用启动器：

```powershell
# 跑自检（会先自动修所有 .ps1 的 BOM，再执行）
powershell -ExecutionPolicy Bypass -File tools\run.ps1 verify

# 只修 BOM，不跑任何脚本
powershell -ExecutionPolicy Bypass -File tools\run.ps1 check

# 建项目（参数会转发）
powershell -ExecutionPolicy Bypass -File tools\run.ps1 new-project -Name demo -Stack react-python -Path D:\ai\demo
```

**为什么这样能根治**：`run.ps1` **本身是纯 ASCII**（自检会强制校验这一点）。
纯 ASCII 文件无论有无 BOM，PowerShell 解码结果完全一致——**它不可能被这个问题破坏**。
于是它永远能启动，永远能在运行其它脚本前把 BOM 修好。**鸡生蛋死循环被打破。**

三道防线：

| 防线 | 机制 | 拦住什么 |
|---|---|---|
| 1 | `tools/run.ps1` 纯 ASCII + 启动前自动修 BOM | 本地开发不再被卡住（自动修） |
| 2 | 自检第 5 项：含中文的 `.ps1` 必须有 BOM | 坏文件被检出并报错 |
| 3 | `.githooks/pre-commit` | 坏文件被提交进仓库（默认启用，见下） |

启用提交钩子（**新克隆的仓库需执行一次**；`new-project.ps1` 生成的项目已自动启用）：

```powershell
powershell -ExecutionPolicy Bypass -File tools\install-hooks.ps1
```

> **为什么 git 不能自动做这件事**：`core.hooksPath` 是 git 的**本地配置**（存在 `.git/config`），
> 不在版本控制里，因此克隆时不会被带过去。git 出于安全考虑也不会执行仓库内的钩子——
> 否则克隆一个仓库就等于运行陌生人的代码。所以这一步无法省略，只能靠：
> ① `new-project.ps1` 自动装（新项目）；② 自检中的「仓库钩子启用状态」一节检查 `core.hooksPath`，没装就报红（存量仓库）。
>
> 注意别把它和 `[1/8]` 混为一谈：`[1/8]` 查的是"框架关键资产"，钩子检查是**另一节**（标题 `==> 仓库钩子启用状态`），
> 不在 1–8 编号体系内。所以引用它时不要写"第几项"。

> **钩子只拦不修**：提交时自动改写文件会让"我提交的内容"和"实际入库的内容"不一致，
> 这在 git 里极难排查。拦住并让人自己修，更可预测。

#### 手工兜底（启动器也失效时）

极少数情况（例如把 `run.ps1` 自己改坏了）：

```powershell
$p = 'tools\verify-framework.ps1'
$text = [System.IO.File]::ReadAllText($p, [System.Text.UTF8Encoding]::new($false))
$text = $text -replace "`r`n", "`n"
[System.IO.File]::WriteAllText($p, $text, [System.Text.UTF8Encoding]::new($true))
```

> 注意 `git show HEAD:file > out` 在 PowerShell 5.1 里会写成 UTF-16，**不能用它来比对原始字节**；
> 要原始字节就用 `cmd /c "git show ... > out"`。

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

### 8.1 为什么需要它（真实事故）

README 头部长期写着「版本：v1.4.1」，而 `git tag` 最新已是 v1.4.2、v1.5.0、v1.5.1。
**没有任何检查会因此变红**，所以漂移能无声地活很多天。

根因不是"忘了改"，而是**版本号有两个事实源**：人手写一个、git 记一个。
只要靠人同步，就一定会再次漂移——所以解决办法不是"下次记得改"，而是**消灭第二个事实源**。

### 8.2 唯一事实源与同步机制

```
git tag（唯一事实源）
   ↓ tools/sync-docs.ps1 推导
README 版本行 / README §5 标题 / CHANGELOG 条目
```

README 里的版本号被 `AUTO-SYNC` 注释块包住，**这两处禁止手改**：

```markdown
<!-- AUTO-SYNC:BEGIN version -->
> **版本**：v1.5.1 ← 自动同步自最新 git tag（`tools/sync-docs.ps1` 生成，勿手改）
<!-- AUTO-SYNC:END version -->
```

手改了也没用：下一次同步会覆盖回去，且 pre-push 会拦。

### 8.3 三道防线（都不依赖"记得"）

| 防线 | 位置 | 行为 |
|---|---|---|
| 1 本地 | `.githooks/pre-push` | 推送前检查：可机械修复的自动修 + 暂存；需人写语义的则**拒绝推送** |
| 2 远端 | `.github/workflows/docs-sync.yml` | 钩子没启用 / 被 `--no-verify` 绕过时兜底 |
| 3 手动 | `tools/sync-docs.ps1` | 任何时候可跑，`-Fix` 自动修 |

启用本地钩子（**新克隆的仓库执行一次**；`new-project.ps1` 生成的项目已自动启用）：

```powershell
powershell -ExecutionPolicy Bypass -File tools\install-hooks.ps1
```

> `core.hooksPath` 是 git 本地配置，不随仓库分发，克隆时不会被带过去；
> 自检中的「仓库钩子启用状态」一节会检查它，没启用就报红（它不在 `[1/8]…[8/8]` 的编号里）。

### 8.4 脚本能自动修什么、不能修什么

| 检查项 | 自动修 | 说明 |
|---|---|---|
| README 版本行 | ✅ | 从最新可达 tag 推导 |
| README §5 状态标题 | ✅ | 同上 |
| CHANGELOG 有 `[Unreleased]` | ✅ | 自动补段落 |
| CHANGELOG 有最新 tag 条目 | ✅ | 从 **tag 注释**生成草稿（无注释则退化为提交列表），标注"未经人工润色" |
| README 提到所有实际存在的资产 | ❌ **只报告** | 见下 |

**为什么最后一项故意不自动修**：往目录地图里自动插行只会写出读不懂的文案，
而"看起来对但说不通"的文档**比缺失更糟**——它让人误以为已经写清楚了。
所以脚本负责**发现**（哪句话缺了），语义补充留给 agent：看到 `sync-docs.ps1` 报
"README 未提及 xxx"，就在 §1 目录地图里补一行，说明它是什么、什么时候用。

> 同理，CHANGELOG 草稿也标注"未经人工润色"：有实质变更时**润色文字，但不要改版本号与日期**——
> 门禁正是据此判定，改了会重新变红。

### 8.5 发版顺序（照做即可，不会红）

```powershell
# 1. 先提交、打 tag（tag 注释会成为 CHANGELOG 草稿的素材，值得认真写）
git tag -a v1.5.2 -m "v1.5.2 — 一句话说清这次改了什么"

# 2. 同步文档（自动补版本号与 CHANGELOG 草稿）
powershell -ExecutionPolicy Bypass -File tools\sync-docs.ps1 -Fix

# 3. 看一眼 CHANGELOG 草稿，润色文字
# 4. 提交文档，推送（pre-push 会再校验一次）
git commit -am "docs: 同步 v1.5.2"
git push
```

**顺序为什么是"先 tag 后同步"**：文档的事实源是 tag。先写文档再打 tag 等于又回到
"人猜版本号"，正是这次要消灭的问题。若确实需要预写，用 `-Version 1.5.2` 显式指定，
但正常的推送流程不需要它。
