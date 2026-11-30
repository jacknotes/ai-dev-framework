# Changelog

本项目的全部重要变更记录于此文件。
格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

> 未提交变更集：v1.6.1 容器与 CI 加固 + v2.6 流水线 token 优化。
> 本节按"先 tag 后同步"流程发版时并入正式版本条目。

### Added

- **容器降权加固**：5 套模板 `Dockerfile.gates` 新增 uid 10001 的 `gate` 用户并以 `USER gate`
  运行门禁，缓存卷同步改挂 `/home/gate/...`（compose `user: "10001:10001"`）；
  前端 nginx 改非 root 监听 8080（compose 映射 `127.0.0.1:13000:8080`），
  并补 `read_only` 根文件系统、tmpfs 最小可写、`no-new-privileges`；
  zap 容器统一 `user: "1000:1000"`。
- **GitHub Actions 供应链加固**：3 个 workflow 的第三方 action 全部由 `@v4` 改为
  40 位 commit SHA 钉版，配套新增 `.github/dependabot.yml`（weekly，github-actions 生态）。
- **自检新增「AGENTS.md 注入体积」门禁**（verify-framework.ps1 §6.5，上限 170 行），
  框架 AGENTS.md 由 285 行瘦身至 132 行，瘦出的维护知识落在 `docs/05-维护知识手册.md`。
- **自检吞码检测收紧**：`\|\|\s*true\s*(#.*)?$` 拦截行尾 `|| true`，
  5 套 `rollback.sh` 的 `docker rmi ... || true` 改为 if/else 显式记录失败。

### Fixed

- **e2e 门禁交叉校验与重跑路径**：`runE2EGate` 返回结构化对象并附带 `specCount` 探测，
  编排器用确定性规则覆盖执行器声明（0 用例强制 skipped、>0 不接受 skipped）；
  修复重跑路径误用旧数组 API（`retry[0]`）导致 TypeError 的问题——改回对象用法。
- **java-spring / dotnet 前端 compose healthcheck 端口未随 nginx 8080 迁移**：
  仍探测 80 端口会令 `up --wait` 挂死，已对齐为 `http://127.0.0.1:8080/`（java-spring）
  与 `http://127.0.0.1:8080/healthz`（dotnet，与镜像内置 HEALTHCHECK 一致）。

### Changed — 流水线 token 优化（v2.6）

- 预检 4 会话合并为 1（栈画像 + git 基线 + perf/rollback 探测），省约 36K 固定注入/run；
  架构摘要截断 1200 字符、评审员看 `git diff` 而非收全文、所有返回值带字数预算；
  修复预算 15 次工具调用 + 禁止环境自举（e2e 事故教训制度化）。

## [1.6.0] - 2026-11-30

> 自检 176 项一直全绿，但全绿只覆盖格式与契约（语法 / LF / BOM / 吞码 / 入口齐全），
> 不覆盖逻辑正确性。这一版系统性地清掉了"门禁显示通过、实际什么都没验证"的地方。
> 下面每条都是**先复现、再修、再验证**，不是照着清单猜的。

### Fixed — 门禁假通过（最严重的一类）

- **dotnet 的 e2e 是无条件 `exit 0`**：连"数一下有没有用例"都没有，即使放入用例也恒绿。
  改为按用例文件计数分支并透传真实退出码。实测三种情形：无用例 → 0（并打印"跳过≠通过"）、
  有用例无 `TEST_BASE_URL` → 1、用例跑不起来 → 1。
- **dotnet 与 jsp-servlet 的 `health.sh` 忽略 `HEALTH_HOST`**：CI 在 `gates` 容器内会去打
  `localhost`（无人监听），开箱必红，且报错伪装成"服务未启动"。jsp 内部端口是 8080
  而 workflow 硬编码 8000，一并按栈取值。
- **编排器的 e2e"跳过"判定靠中文关键词匹配自由文本**：执行器把摘要概括成"执行完成，退出码 0"
  时关键词全落空即判 `passed`，交付摘要照写"全部真实 exit 0"。改为要求执行器显式回报结构化
  `skipped` 字段——用自然语言当判据是这个位置反复出错的根源。
- **QA / 安全 / DevOps 三个验收角色返回 `null` 时只记"（无输出）"就放行**：
  full 档的安全红队一次没跑，流水线仍返回 `ok:true`。且安全报告只被拼进字符串、从不判定——
  `docs/03` 把"0 Critical/High"列为门禁，代码里却从来没有这道判定。现均判失败并真正解析结论。

### Fixed — 设计被架空

- **栈画像解析不剥行尾注释**：模板每行都带注释，实测把
  `[frontend]   # 前端代码目录（没有前端就是 []）` 解析成 4 个垃圾目录，
  直接写进开发提示词的"只允许修改"范围；`default_scope` 也永远不等于 `both`。
  v2.4"绝不硬编码、按画像限定目录"的设计因此完全失效。现剥注释 + 白名单校验，脏值回退目录探测。
- **`MAX_RETRY` off-by-one**：`attempts = 1` 配 `while (attempts < 2)` 实际只修 1 轮，
  与"最多重试 2 次"的字面语义差一轮。改为显式 `MAX_GATE_ROUNDS = 3`。
- **交付物缺失不阻断**：注释单方面把它降级为"信息"，而 `docs/03` §6.2 明确把它列为门禁——
  文档承诺了、代码没做。现改为阻断。
- **提交校验的 `hasNewCommit` 是死字段**：声明了从未赋值，注释里写的
  "无新 commit 则不可评审"这条判定从来没生效过——开发什么都没改时，
  评审员会去看上一次无关提交并给出 `approve`。现编码前采集基线 commit 数，真正参与判定。
- **perf / rollback 探测二态**：探测会话失败被当成"项目没提供该脚本"，
  把"没探到"说成"没有"。改为三态，未知时保守处理。

### Fixed — 新项目开箱可用

- **`pre-push` 永远空转**：钩子找不到 `tools/sync-docs.ps1` 就 `exit 0`，
  而 `new-project.ps1` 只复制 `.githooks/` 不复制 `tools/`。现随项目复制。
  修完又暴露第二个问题：`sync-docs` 的 README 目录地图检查假设 README 是框架级资产清单，
  项目继承的是模板 README，导致项目一推送就被误拦（实测 `exit=1`）。
  现按是否存在 `templates/` 判定仓库类型，项目里跳过该项。
- **模板夹带构建产物**：`Copy-Item` 按文件系统复制，会把 `__pycache__/*.pyc`、`tsbuildinfo`
  一并带走（后者含大小写不符的旧路径），新项目 `tsc -b` 可能据此跳过类型检查造成 build 假绿。
  改为递归复制并排除产物目录与文件。
- **`react-python` compose 注释承诺的 `--profile publish` 并不存在**：改为真实可用的
  `docker-compose.publish.yml` 覆盖文件。注意不能用 `profiles`——那是服务级开关，
  会把 backend 从默认启动里排除，健康检查与门禁就找不到它了。

### Added

- **框架自检进 CI**（`.github/workflows/framework-selfcheck.yml`）：原有 `ai-dev-pipeline.yml`
  是注入给新项目的模板 CI，与框架自身资产无关，所以框架最核心的东西在 CI 上从未被检查过。
- **自检新增两项检查**：模板脚本可执行位（32 个脚本此前全是 `100644`，而 `docs/04` §7
  要求可执行）、`pipeline.workflow.js`（70KB、决定所有门禁判定的文件此前零检查）。
- `react-python` 新增 `deploy/docker-compose.publish.yml`（本机调试用端口发布，默认零暴露不变）。

### Changed

- **铁律编号统一**：`docs/01` 是四条且第 4 条是"门禁不可跳过"，而 `AGENTS.md` 是五条、
  `docs/04` 按五条引用铁律四/五，宪法里反而缺失全仓库公认的第一铁律
  "门禁必须由真实退出码判定"。现以 `docs/01` 为唯一编号源重排为五条。
- **会话数口径统一**：文档里出现过 7 / 8 / 12+n / 12+2N 四种写法。代码实算
  `quickfix = 8`、`feature = 12+2N`、`full = 13+2N`，全部对齐。
- **回滚承诺从无条件改为有条件**：回滚是可选入口、仅 Docker 部署可用、不回滚数据卷。
- `docs/00` 的"本机一定可访问"对默认推荐栈不成立（`react-python` 零端口发布），
  `docs/02` 的"两种建项目方式产物等价"实际差 7 类资产，均已改正。
- 32 个模板脚本补可执行位；5 套模板 `.gitignore` 补 `.rollback-stamp`。

### 验证

- 自检 **180 项全绿**（较上一版新增权限位与编排器检查）。
- 关键判定用 Node 做行为模拟：交付物必需缺失 / 校验未执行均失败、安全报告缺 `VERDICT` 判失败、
  基线 commit 数等于当前判为不可评审。
- 栈画像解析用真实模板内容验证，脏值正确回退到目录探测。
- `new-project.ps1` 端到端跑通：残留产物 0 项、`tools/` 已复制、项目内 `sync-docs` `exit=0`。
- 新增的权限位检查做了负向验证：临时把某个脚本改回 `100644`，自检确实报红。

> **诚实说明**：编排器的端到端行为尚未在真实项目里跑过完整流水线；
> `framework-selfcheck.yml` 的首次 CI 运行结果也待观察。这两项在下一版会补验证。
## [1.5.2] - 2026-11-29

> 本节由 `tools/sync-docs.ps1` 从 tag `v1.5.2` 的注释自动生成，**未经人工润色**。
> 有实质变更请润色文字，但不要改版本号与日期——门禁据此判定。

此前文档写'新克隆的仓库需执行一次 install-hooks.ps1'，
等于把防线建立在人的记忆上——正是本框架反复批判的模式。

查明两个真实缺口：
1. new-project.ps1 既不复制 .githooks/ 也不设 core.hooksPath
   → 新项目从一开始就没有防线，且用户毫不知情
2. 自检不检查钩子启用状态
   → '文件存在但没启用'最易被忽略：看着有保护，实际没有

修复：新项目自动装钩子；自检检查 core.hooksPath 未启用即报红；
pre-commit 提示按实际情况分支（不指向不存在的脚本）。

诚实说明：core.hooksPath 是本地配置不随仓库分发，
git 也不会自动执行仓库内钩子（否则克隆即执行陌生人代码），
所以只能做到新项目自动装 + 存量仓库自检报红。

实测：新项目开箱生效；注入坏文件被正确拦截；
负向取消配置后自检报红。176 项全绿。

## [1.5.1] - 2026-11-29

> 本节由 `tools/sync-docs.ps1` 从 tag `v1.5.1` 的注释自动生成，**未经人工润色**。
> 有实质变更请润色文字，但不要改版本号与日期——门禁据此判定。

此前 BOM 问题复发 4 次，每次靠人工恢复。-Fix 修不了自己：
若丢 BOM 的是 verify-framework.ps1，PowerShell 已无法解析，-Fix 跑不起来。

根治：tools/run.ps1 纯 ASCII 启动器
- 纯 ASCII 无论有无 BOM 解码结果一致 → 不可能被此问题破坏
- 因此永远能启动，永远能在运行前修好 BOM，死循环被打破
- 启动前自动修复，写回后重新读盘验证；非合法 UTF-8 拒绝改写

第二道防线：.githooks/pre-commit（只拦不修）
- 提交时立即拦下了一个遗留的坏文件 tools/sync-docs.ps1，证明有效

自检加固：新增'tools/run.ps1 必须纯 ASCII'检查，166 项全绿

决定性验证：同时破坏 2 个 .ps1 的 BOM，启动器 repaired=2，
自检全绿，全程零人工干预。

## [1.4.1] - 2026-11-29

### Added 新增

- **自检新增 `-Fix` 开关**：自动给含中文的 `.ps1` 补 UTF-8 BOM。
  写回后**重新读盘验证**，不"假定成功"；文件不是合法 UTF-8 时**拒绝改写**（避免把乱码固化）。
  顺带统一为 LF。已知边界：它修不了 `verify-framework.ps1` 自己丢 BOM 的情况
  （那时 PowerShell 已无法解析该脚本，`-Fix` 跑不起来）——已写入 AGENTS.md 坑 4。
- **性能门禁（可选入口 `scripts/perf.sh`）**：此前"性能测试"只在 docs 状态机里，编排器无此阶段。
  现补为**可选入口**——存在则真实执行、`exitCode` 即判定；不存在则**诚实跳过**（标注"未配置"，绝不计为通过）。
  为什么不设成第 6 个必需入口：会破坏"新增技术栈只实现 5 个脚本"的可插拔性，
  且没有压测工具链的栈（JSP 遗留系统）会永远红，逼人写假脚本。已为 react-python / vue-go 提供实现。
  含「绝不压生产」硬闸门：非本地目标需显式 `PERF_ALLOW_REMOTE=1`。
- **提交状态校验阶段**（编码门禁之后、评审之前）：验证开发会话是否真的做了增量提交。
  工作区脏则自动补一次提交；补不上则标记 `reviewBasisReliable=false` 并在评审提示词里警告。
- **git 交付**（`args.gitDeliver`，**默认关闭**）：`add` + `commit` + **本地** `tag`。
  推送需二次显式开启 `args.gitPush`，**默认绝不推送**——推送是不可逆对外动作，属铁律五管辖。
- **docs/04 §4.2**：提交校验与 git 交付的契约说明；**§2** 新增三态判定表与可选入口定义。
- 自检新增「可选入口白名单」机制（严格只放行 `perf.sh`），并做负向测试确认约定外脚本仍被拒。

### Fixed 修复

- **产物校验此前只覆盖 feature/full，quickfix 档门禁是空的**（最常用档位！）。
  现按档位区分期望清单，所有档位都校验。
- **`CHANGELOG.md` 被列为必需产物但 5 套模板都没有** → 每次必然"缺失"，而**永远红的检查会被忽略**。
  现区分 `required` / `optional`：必需缺失才算问题，可选仅记录。
- **产物措辞**：quickfix 档曾显示"产物未验证"（听起来像失败），现区分"不适用"与"验证失败"。
- **e2e 三态契约未回写文档**（改了代码没改文档，违反铁律）：docs/04 §2 现已补三态表。

### Changed 变更

- `return.gates` 新增 `perf` / `perfState`；`return.artifacts` 改为 `{required, optional, verified, missingRequired, missingOptional, unverified}`；
  新增 `return.commitState` 与 `return.gitDeliver`。
- `cost.sessions` 口径修正，与实际 `agent()` 调用数**逐一核对一致**（quickfix 8=8、feature 16=16）。

## [1.4.0] - 2026-11-29

### Added 新增

- **自检新增 BOM 检查项（第 5/7 项，12 项检查）**：含非 ASCII 字符的 `.ps1` 必须有 UTF-8 BOM。
  起因是真实事故：编辑工具把 `tools/verify-framework.ps1` 重写成无 BOM，PowerShell 5.1 按 GBK 解码中文，
  报出 `The string is missing the terminator`（报错完全不指向编码），而该文件正是"跑自检的脚本"，自检直接崩。
  **最阴的地方**：丢 BOM 的文件仍是合法 UTF-8，原有编码检查抓不到。
  规则只要求含中文的 `.ps1` 加 BOM（纯 ASCII 不强制），已做负向测试证明它会红。
- **`docs/04` §4.1 角色对照表**：首次把「宪法 9 个规范角色 ↔ 运行时 12 个执行角色」的映射写成文档。
  此前 4 个隐形角色（`developer` / `reviewerLight` / `fixer` / `gate-executor`）**只存在于代码里**，
  导致"文档说 7 个智能体、实际跑出 13 个会话"这类误解。现含：真实会话数公式（`5+2N`）、各角色 token 预算表。
- **两个缺失的角色提示词**：`prompts/09-fixer.md`（修复智能体，含环境未就绪硬规则与修复预算）、
  `prompts/10-gate-executor.md`（门禁执行器，含"门禁不可伪造"的 4 类常见错误）。
  `prompts/` 由 9 个文件增至 11 个。
- **两个变体角色**：`prompts/03` 补 `developer` 变体与增量提交规则；`prompts/04` 补 `reviewerLight` 变体与评审方 token 自律。
- **`return.cost` 成本度量**：输出会话数、固定注入下限、任务数，让"更省了"可核对。

### Fixed 修复

- **e2e 门禁判定缺陷（P0）**：旧版 `const gE2EPassed = true` 无条件为真，
  使"脚本跳过 exit 0"与"用例真跑通 exit 0"无法区分，交付摘要还写"全部真实 exit 0"。
  改为三态 `passed / skipped / failed`，摘要如实标注 `skipped(无用例)`。
- **交付物"齐全"从未被校验（P0）**：旧版只返回文件名数组。改为用低档执行器真实 `test -e`，
  输出 `artifacts.{verified, missing, unverified}`，缺失项如实列出。
- **评审质量**：旧版只给评审员 150 字改动摘要（靠猜）。改为让评审员自行 `git diff HEAD~1` 取真实改动。
- **full 档评审摘要拼接出 `；；`** 的格式缺陷。
- **docs/03 §9 满足度自评虚高**：⑥自动闭环 85%→实际约 55%、⑧项目管理 80%→60%、
  ⑨可执行性改为"门禁架构已验证 85%"；并诚实列出仍未完成项（性能测试未进编排器、回滚未实现、交付无 git/PR/Release）。

### Changed 变更

- **token 节省（5 项）**：架构摘要截断 1200 字、角色输出预算写死、执行器只回报不分析、
  评审改看 diff、交付校验走低档模型。详见 `docs/03` §8「v2.2 的 token 节省措施」。
- 全文「9 个角色」口径统一为「11 个文件 = 9 规范角色 + 2 隐形角色」（README / AGENTS.md / docs/02 / docs/03 / verify 脚本）。

## [1.3.0] - 2026-11-27

### Added 新增

- **团队预设三档**（`pipeline.workflow.js` 的 `args.team`）：quickfix（2 智能体，小修复）/ feature（7 个，默认）/ full（9+安全红队）——按任务规模裁剪智能体，小修复节省约 70% token；三条铁律（真实门禁/独立验收/失败退回）任何档位不裁剪。
- **对话式开工引导协议**：框架级与项目级 `AGENTS.md` 双层引导——说需求 → 推荐模板 → 选档位 → 引导 git 初始化 → 环境就绪检查 → 说「开始」。用户不读文档即可完成开工全流程。
- **服务本机可访问**：全部模板与框架级 compose 的服务端口发布到 `127.0.0.1`（前端 13000 / 后端 18080 / DB 15432 / Mock 18081 / ZAP 18090）。
- **测试环境一键安装** `deploy/install.ps1`：探测工具链 → 自动选 Docker/本机后端 → 装资源 → 启动 → 五道门禁，退出码即结论。

### Changed 变更

- **移除 compose 的 `internal: true`**：实测它会让 `ports:` 端口发布被 Docker 忽略，本机用户反而无法访问。隔离语义修正为「防生产与局域网，不防本机用户」，由 127.0.0.1 回环绑定 + 独立网段 + 测试凭证保证。
- **docs/00-快速开始.md 重写**为「3 步启动」唯一用户入口（对话式主线 + 命令速查 + 按需导航），删除与其他文档重复的内容（-295 行）。
- 全部 15 处文档的陈旧 `internal` 机制描述同步更新；docs/03 行动清单标记全部完成（附实测证据指引）。
- README 版本口径 v1.2 → v1.3。

### Verified 验证

- `tools/verify-framework.ps1` 124 项检查全绿（语法 50 + 契约 25 + 换行符 + 编码 + 吞码）。
- 真实闭环验证：生成演示项目 → Docker 隔离环境 → 五道门禁全绿 → 40 后端测试 + 30 前端测试 + 35 e2e 用例通过 → 负向注入测试确认门禁非恒真。

## [1.2.0]

- 九角色提示词体系、10 阶段流水线、DSH workflow 编排（门禁真实退出码 + 失败退回重试）。
- 五入口命令契约（lint/build/test/health/e2e）× 5 技术栈模板 = 25 个门禁脚本。
- `tools/new-project.ps1` 一键生成独立新项目仓库；`tools/verify-framework.ps1` 框架自检。
- Docker + 本机双套隔离环境；框架/模板双 `AGENTS.md`；CI 技术栈自动分流。

## [1.0.0]

- 初始版本：规范文档（宪法/复用/落地方案/门禁契约）+ 角色提示词 + 隔离环境设计。
