# Changelog

本项目的全部重要变更记录于此文件。
格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Added
- （待补写：把本次未发布的变更写在这里）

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
