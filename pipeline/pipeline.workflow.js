// ============================================================
// AI 多智能体协同开发 —— 最小闭环编排脚本（DSH Workflow）v2
//
// 用途：串起「需求→架构→编码→评审→测试→安全→部署→交付」。
//
// 如何使用：
//   1. 在 DSH 中新建 workflow，把【本文件全部内容】粘进 script。
//   2. meta 不要写在脚本里（本文件已按 DSH 要求去掉 export），
//      而是在工具的 meta 参数中提供：
//        { name: "ai-dev-pipeline",
//          description: "AI 多智能体协同开发最小闭环",
//          phases: [{title:"需求澄清"}, ...] }
//   3. args 传入：
//        { requirement: "你的需求",
//          projectRoot: "D:/path/to/project",
//          team: "quickfix" | "feature" | "full",   // 可选，默认 feature
//          scope: "frontend" | "backend" | "both",  // 可选，仅 quickfix 生效
//          tasks: [ { id: "T1", title: "...", acceptance: "...", paths: ["backend/"] } ]
//                                                 // 可选：预拆任务（feature/full 档跳过架构师拆解）
//          lightModel:  { provider: "...", model: "..." }, // 可选：执行器/汇总类低档模型
//          strongModel: { provider: "...", model: "..." }  // 可选：编码/评审类强档模型
//
// 【重要】必须在【新项目目录】打开的 agent 会话中运行本 workflow（projectRoot="."）。
//   原因：DSH 会给每个子智能体注入"会话所在目录"的 AGENTS.md 指令链。
//   在框架仓库里运行 → 所有子智能体背框架级指令，既贵又与项目无关。
//
// 团队预设（docs/03 §1.4 裁剪规则的工程落地——不每次全量上智能体）：
//   路由规则（选档参考）：
//     触碰鉴权/密码/支付/数据存储、对外接口、发版前 → full
//     涉及 docs/api-spec.yaml 的常规功能           → feature（默认）
//     纯 bug 修复/文案/无契约变更的小改动          → quickfix
//
// 三条铁律不因降档而裁剪（v2 同样不裁剪）：
//   1. 门禁必须真实退出码——聚合执行器只是把 5 次调用收成 1 次，退出码判定一个不少；
//   2. 写代码的智能体不得验收自己的代码——quickfix 也保留轻量独立评审；
//   3. 失败退回重试——改的是"退回粒度"（整条→局部），不是取消退回。
//
// v2 相对 v1 的成本优化（详见 docs/04 §4 与 docs/03 §8 度量）：
//   - 聚合门禁执行器：5 道门禁 1 个智能体会话跑完（v1 是 5 个会话）；
//   - 编码门禁一轮收集全部失败（v1 逐道重试，修 lint 可能 build 还红着）；
//   - 评审驳回走局部修复循环（v1 直接 return，用户只能整条重跑）；
//   - 删除"任务拆解""交付汇总"两个纯文档会话（docs/03 §1.4 本来就说不必单开）；
//   - 模型分档：执行器/汇总类用低档模型，编码/评审用强档（opts.model 覆盖）；
//   - feature/full 档按任务迭代执行：单会话上下文有界，复杂功能不再"越写越糊"；
//   - 关键产出 schema 化：评审结论不再靠 /驳回/ 正则猜；
//   - 注入瘦身：开发智能体只拿契约+任务，不拿全文需求/架构/改动摘要串珠。
//
// v2.1（基线实测后的护栏，见 docs/03 §8 基线实测）：
//   - 退回修复会话加【修复预算】：最多 15 次工具调用、禁止环境自举（装依赖/起容器）；
//   - e2e/health 失败若根因是环境未就绪 → 直接暂停等人（docs/03 §6.3），
//     实测教训：e2e 修复智能体面对"staging 未启动"烧了 91 请求/7.9M tokens 尝试自举环境。
// ============================================================

// ---------- 可调参数 ----------
// MAX_GATE_ROUNDS = 门禁总轮数（1 次初始执行 + N 次修复后重跑）。
//   历史缺陷：旧版是 `const MAX_RETRY = 2` 配 `attempts = 1; while (attempts < MAX_RETRY)`，
//   循环条件实际只成立一次 → 只修 1 轮，与"最多重试 2 次"的字面语义差一轮（off-by-one）。
//   改成显式总轮数，名字与用法一致，不再靠读循环条件反推。
const MAX_GATE_ROUNDS = 3;           // 1 次初始 + 2 次修复重跑（docs/04 §3）
const MAX_REVIEW_LOOP = 2;           // 评审驳回的局部修复循环上限
// v2.7：feature 档评审合批阈值——全部任务 diff 合计行数 ≤ 此值时合为一个评审会话。
// 依据：评审会话固定注入 ~12K，若逐任务开会话，N 个任务就是 N 次门票；
// 而 diff 小于阈值时单个会话完全装得下，合批省 (N-1)×12K 且消除串行等待。
// diff 大于阈值仍逐任务评审（上下文有界优先于省钱，大 diff 硬塞一个会话会降低评审质量）。
const REVIEW_BATCH_DIFF_LINES = 300;
const ROOT = (args && args.projectRoot) || ".";

// ---------- 模型分档 ----------
// DSH workflow 的 agent(prompt, opts) 原生支持 provider/model 覆盖。
// 原则：只执行命令、搬运文本的会话用低档；写代码、评审、定契约的会话用强档。
// MODEL.light 不设置时 = 不传 model，跟随父会话默认（部署没有低档模型时自然退化）。
const MODEL = {
  light: (args && args.lightModel) || null,   // 例：{ provider: "xxx", model: "xxx-lite" }
  strong: (args && args.strongModel) || null, // 例：{ provider: "xxx", model: "xxx-strong" }
};
// 把分档并入 agent 的 opts；null 时不覆盖，保持向后兼容。
function optsFor(extra) {
  const o = Object.assign({}, extra || {});
  if (MODEL.light) Object.assign(o, MODEL.light);
  return o;
}
function optsForStrong(extra) {
  const o = Object.assign({}, extra || {});
  if (MODEL.strong) Object.assign(o, MODEL.strong);
  return o;
}

// ---------- 团队预设 ----------
// 裁剪依据 = docs/03 §1.4 切角色的三个必要条件：
//   权限边界不同 / 产物形态不同 / 需要并行——三条都不满足就合并或省略。
// 永不裁剪：真实门禁、独立验收方（评审）、失败退回。
const TEAMS = {
  quickfix: {
    desc: "小修复档：单开发智能体 + 轻量评审；跳过 PM/架构/拆解/QA/安全/部署",
    pm: false,
    architect: false,
    tasks: false,
    coding: "single",      // single：一个开发智能体（scope 由 args.scope 限定）
    review: "light",       // light：只读本次改动摘要，聚焦正确性+安全两维
    qa: false,             // 集成测试智能体（e2e 门禁仍真实执行）
    security: false,
    deploy: false,         // 部署智能体与 health 门禁一并跳过
  },
  feature: {
    desc: "常规功能档：PM+架构+按任务编码+评审+QA+部署；跳过安全红队",
    pm: true,
    architect: true,
    tasks: true,           // v2：拆解并入架构师产出，不再单开会话
    coding: "taskwise",    // taskwise：每个任务一个独立开发会话（上下文有界）
    review: "full",        // full：六维评审（按任务分批评审）
    qa: true,
    security: false,
    deploy: true,
  },
  full: {
    desc: "全量档：全部角色 + 安全红队；鉴权/支付/数据模型变更、发版前必用",
    pm: true,
    architect: true,
    tasks: true,
    coding: "taskwise",
    review: "full",
    qa: true,
    security: true,
    deploy: true,
  },
};

const teamKey = (args && args.team) || "feature";
const TEAM = TEAMS[teamKey];
if (!TEAM) {
  return {
    ok: false,
    at: "启动",
    reason: `未知团队预设: ${teamKey}（可选 quickfix / feature / full，缺省 feature）`,
  };
}
log(`[团队] ${teamKey} — ${TEAM.desc}`);
// lightModel 缺省告警（v2.7）：MODEL.light 不设置时执行器类会话跟随父会话强档模型计费。
// 执行器/校验类会话占一次 run 的 40-60%，用低档模型是单价层面最大的节省杠杆
// （远超任何提示词瘦身）——不能静默退化，必须让调用方知道自己在多花钱。
if (!MODEL.light) {
  log("[模型分档] ⚠ 未配置 args.lightModel：门禁执行器/校验/快照等机械会话将按父会话（强档）模型计费。建议运行时传入 { provider, model } 低档模型——这是最大的单项 token 节省杠杆");
}
const skipped = [];

// ---------- 入口校验：需求不能为空 ----------
// 旧版直接用 `${args.requirement}` 拼提示词：
//   args 为 undefined → 抛 TypeError，整个 workflow 以未捕获异常结束，
//     拿不到结构化 {ok:false}（与其它所有失败路径的返回形态不一致，调用方无法归因）；
//   args 为 {} → 提示词变成"原始需求：undefined"，PM 会照着 undefined 编一份需求文档，
//     然后架构/编码/门禁全跑通并返回 ok:true —— 交付了一个没人要的东西。
// 这里一次性收口成 REQ，后续统一使用。
const REQ = String((args && args.requirement) || "").trim();
if (!REQ) {
  return {
    ok: false,
    at: "启动",
    reason: "缺少 args.requirement（需求为空不得启动流水线：空需求会让 PM 编造需求文档，最终交付无人要的产物）",
    nextAction: "在工具参数里提供 requirement 后重跑",
  };
}

// ---------- 预拆任务（可选）----------
// args.tasks 提供时，feature/full 档跳过架构师兼拆解，任务清单直接从这里来。
// 用于"需求已拆好"的场景（人工拆解或上游系统拆解），再省一次拆解开销。
// 注意：这里只做初步过滤，paths 的兜底必须在 STACK 画像解析之后（见下方归一化），
//   否则会把空 paths 带进开发提示词，退化成"只允许修改：涉及目录"（等于没有约束）。
let preTasks = null;
if (args && Array.isArray(args.tasks) && args.tasks.length > 0) {
  preTasks = args.tasks.filter((t) => t && t.id && t.title);
  if (preTasks.length > 0) {
    log(`[任务] 使用外部预拆任务清单：${preTasks.map((t) => t.id).join(", ")}`);
  }
}

// ---------- 技术栈画像（v2.4 新增）----------
// 为什么需要：编排器必须知道"代码在哪几个目录"才能限定 AI 的修改范围（铁律四）。
// 此前硬编码 frontend/ 与 backend/，在 jsp-servlet（无 frontend/）上会指向不存在的目录。
//
// 设计：布局写成数据（docs/stack-profile.md 的 YAML 块），编排器读数据而非假设。
//   读不到时退化为"探测实际存在的目录"，仍不硬编码。
// 注意：workflow 脚本无文件系统权限，必须借一次低档会话读取——与提交校验共用同一类执行器。
const STACK_PROFILE_DEFAULT = {
  stack: "unknown",
  frontendDirs: ["frontend"],
  backendDirs: ["backend"],
  defaultScope: "both",
  source: "default（未读到 stack-profile.md）",
};

// ---------- 角色提示词（精简内联版；prompts/ 原文用于人工会话，见 docs/04 §4.1）----------
// v2 瘦身：开发智能体的注入材料 = 契约/架构 + 本任务清单，不注入全文需求与架构长文。
// v2.2：补齐此前"只存在于代码里"的隐形角色（developer/fixer/门禁执行器）的职责说明，
//       并在每个角色上写死 token 预算——长产物落文件，短结论进上下文。
// 角色对照表（宪法 9 角色 ↔ 运行时 12 角色）见 docs/04 §4.1，改这里必须同步改那张表。
const ROLE = {
  pm: `你是产品经理智能体。阅读原始需求，产出含"可测验收标准"的需求文档，写入 docs/requirements.md。只产出文档，不写代码。
预算：文档写进文件，返回只给【验收标准清单摘要，≤200 字】。`,
  architect: `你是架构师智能体。基于 docs/requirements.md 完成技术选型、系统架构图(Mermaid)、接口契约(OpenAPI)，写入 docs/architecture.md 和 docs/api-spec.yaml。只产出设计，不写实现代码。
预算：设计写进文件，返回只给【技术选型 + 接口清单摘要，≤200 字】；任务清单用 JSON 返回（见编排器要求）。`,
  frontend: `你是前端开发智能体。严格遵循 docs/api-spec.yaml，只修改 {{FRONTEND_DIRS}} 目录，编写代码与单元测试。不碰后端与测试用例。`,
  backend: `你是后端开发智能体。严格遵循 docs/api-spec.yaml，只修改 {{BACKEND_DIRS}} 目录，编写代码与单元测试。不碰前端与测试用例。`,
  developer: `你是开发智能体。严格遵循 docs/api-spec.yaml 的接口契约，只修改编排器指定的目录，编写代码与单元测试，不碰 tests/ 与 scripts/ 与 docs/。
自测只跑 bash scripts/test.sh（lint/build 由门禁统一跑，不要重复跑，那是纯浪费）。
完成后【立刻】git add -A && git commit -m "<type>(<scope>): <本任务标题>"——增量提交让评审只看一个 diff、失败重跑不丢成果。
预算：返回改动摘要【≤150 字】（改了什么文件、实现了什么）。摘要会进入后续评审与修复会话的上下文，写长了每个下游会话都多背一份。`,
  reviewer: `你是独立代码评审智能体。只读代码，按正确性/契约/安全/质量/测试/性能六维审查，产出评审结论与问题清单。verdict 为 reject 时必须列出问题。
自律：你只读、只评、不改——发现要改的地方写进问题清单，交回修复方，不要自己动手。
预算：每条问题【≤2 行】（问题+建议），不复述代码、不写长篇分析；问题清单会进入修复会话上下文。`,
  reviewerLight: `你是独立代码评审智能体（轻量档）。只读本次改动相关代码（git diff 范围），聚焦【正确性】与【安全】两维（边界条件、注入/泄漏/越权），产出简短评审结论与问题清单。verdict 为 reject 时必须列出问题。
自律：只读、只评、不改。
预算：每条问题【≤2 行】。`,
  qa: `你是独立测试智能体。只读代码+可执行测试，在隔离 staging 环境做功能/集成/UI/性能测试，产出报告。绝不修改业务代码，绝不让用例"变绿"。
预算：完整报告写入 docs/test/，返回只给【通过率 + 缺陷数 + 结论，≤150 字】。`,
  security: `你是安全红队智能体。以黑盒方式对 staging 做 OWASP Top 10 扫描、依赖审计、渗透，产出安全报告。你拿不到源码，只能从外部探测。绝不接触生产。
预算：完整报告写入 docs/test/，返回只给【Critical/High 数量 + 结论，≤150 字】。`,
  devops: `你是运维智能体。用声明式方式把已验证产物部署到 staging，做健康检查，产出可复用 runbook。不修改业务逻辑，生产需人类审批。
预算：runbook 写入 docs/runbook.md，返回只给【部署状态 + 健康检查结论，≤150 字】。`,
  fixer: `你是开发修复智能体。只修复失败清单里列出的问题，不改无关代码，不绕过门禁、不放宽阈值、不删除测试用例。
若失败根因是环境未就绪（依赖缺失/服务未启动/端口不通/TEST_BASE_URL 未设置），立即停止，返回第一行写"环境未就绪：<现象>，需人工执行 deploy/install.ps1"——绝不尝试自举环境。`,
};

// e2e 门禁执行器角色：与 GATES_SCHEMA 注释里的"只回报、不判断"同一职责，
// 独立提取是因为 runE2EGate 需要在聚合器前单独引用。
const GATE_EXECUTOR_ROLE = `你是门禁执行器。只做一件事：如实执行给定命令并回报真实退出码。
你不写代码、不修问题、不判断是否通过——你只回答"退出码是多少"。
必须真实执行，绝不臆测结果、绝不跳过、绝不用 "看起来应该通过" 代替执行。
预算：不读源码、不分析根因、不给出修复建议——那些是修复会话的职责。`;

// ---------- 结构化 schema ----------
// 门禁执行器：一次跑完多个脚本，逐个回报真实退出码（结构见 docs/04 §4）
const GATES_SCHEMA = {
  type: "object",
  properties: {
    ran: {
      type: "array",
      items: {
        type: "object",
        properties: {
          script: { type: "string" },
          exitCode: { type: "number" },
          // skipped：脚本自述"没有可跑的用例，故未验证"。必须是执行器显式回报的
          // 结构化字段，不能由编排器去猜 summary 里的中文关键词——旧版就是这么做的，
          // 执行器只要把摘要概括成"执行完成，退出码 0"，关键词全部落空就被判为
          // passed，交付摘要还会写"全部真实 exit 0"。用自然语言当判据是这里反复
          // 出错的根源（与 v2.2 修掉的那个布尔假通过是同一类错误）。
          skipped: { type: "boolean" },
          // v2.7：附加只读命令的回报（runGates extraCommands 的逐条输出）。
          // 未使用附加命令的调用可省略/为空数组，故不进 required。
          extra: { type: "array", items: { type: "string" } },
          summary: { type: "string" },
          failures: { type: "array", items: { type: "string" } },
        },
        required: ["script", "exitCode", "skipped", "summary", "failures"],
        additionalProperties: false,
      },
    },
  },
  required: ["ran"],
  additionalProperties: false,
};

// e2e 门禁专用扩展 schema：在 GATES_SCHEMA 基础上增加 specCount 探测字段，
// 供编排器对执行器的 skipped 声明做确定性交叉校验（见 runE2EGate）。
const GATES_SCHEMA_EXT = {
  type: "object",
  properties: {
    ran: {
      type: "array",
      items: {
        type: "object",
        properties: {
          script: { type: "string" },
          exitCode: { type: "number" },
          skipped: { type: "boolean" },
          // e2e 用例文件计数：执行器附带探测（find tests/e2e ... | wc -l）。
          // 编排器用它覆盖 skipped 声明：0 用例 → 强制 skipped；>0 → 不接受 skipped。
          // 探测失败（UNKNOWN）时编排器沿用执行器声明——信任缺口收窄到"探测抖动"。
          specCount: { type: ["number", "string"] },
          summary: { type: "string" },
          failures: { type: "array", items: { type: "string" } },
        },
        required: ["script", "exitCode", "skipped", "summary", "failures"],
        additionalProperties: false,
      },
    },
  },
  required: ["ran"],
  additionalProperties: false,
};

// 评审结论：verdict 字段取代 v1 的 /驳回/ 正则（v1 靠匹配中文自由文本，脆弱）
const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["approve", "reject"] },
    issues: {
      type: "array",
      items: {
        type: "object",
        properties: {
          severity: { type: "string", enum: ["Critical", "High", "Medium", "Low"] },
          file: { type: "string" },
          problem: { type: "string" },
          suggestion: { type: "string" },
        },
        required: ["severity", "problem"],
        additionalProperties: false,
      },
    },
    summary: { type: "string" },
  },
  required: ["verdict", "issues", "summary"],
  additionalProperties: false,
};

// —— 编排器侧的确定性 skipped 交叉校验（关闭"执行器诚实回报"这最后一处信任缺口）——
// 背景：e2e 三态判定依赖 gate-executor 显式回报 skipped 字段（脚本层无法自证），
// 若执行器漏报（把"无用例跳过"报成 passed），交付摘要会写"全部真实 exit 0"——假绿。
// 方案：runGates 执行 e2e.sh 时让同一个执行器附带探测用例数（不新增会话），
// 编排器用【确定性规则】覆盖执行器的 skipped 声明：探测到 0 用例 → 强制 skipped；
// 探测到 >0 用例 → 不接受 skipped。只有探测本身失败（UNKNOWN）时才沿用执行器回报。
const E2E_PROBE_SUFFIX = `

附带探测（不计入门禁结论，仅用于编排器交叉校验 skipped 声明）：
执行 find tests/e2e -type f \\( -name '*.spec.ts' -o -name '*.spec.js' -o -name '*.test.ts' -o -name '*.test.js' \\) 2>/dev/null | wc -l
在 ran[0] 的 specCount 字段回报该数字（目录不存在或命令失败记为 UNKNOWN）。`;

async function runE2EGate(stageLabel) {
  const r = await agent(
    `${GATE_EXECUTOR_ROLE}

命令清单（按顺序执行）：
bash scripts/e2e.sh
${E2E_PROBE_SUFFIX}`,
    Object.assign({ label: "门禁聚合:e2e", schema: GATES_SCHEMA_EXT, phase: stageLabel }, optsFor())
  );
  const ran = (r && Array.isArray(r.ran)) ? r.ran : null;
  if (!ran) {
    return { ok: false, script: "scripts/e2e.sh", stageLabel, passed: false, exitCode: -1,
      skipped: false, specCount: null, summary: "门禁执行器无结构化输出", failures: ["agent 未返回结构化结果"] };
  }
  const item = ran.find((x) => x.script === "scripts/e2e.sh") || ran[0];
  if (!item) {
    return { ok: false, script: "scripts/e2e.sh", stageLabel, passed: false, exitCode: -1,
      skipped: false, specCount: null, summary: "执行器未回报该命令", failures: ["缺少 scripts/e2e.sh 的执行结果"] };
  }
  const ok = item.exitCode === 0;
  // 交叉校验（确定性规则覆盖执行器声明）：
  const sc = item.specCount;
  let skippedFlag = ok && item.skipped === true;
  if (ok && typeof sc === "number" && sc === 0) {
    if (!skippedFlag) {
      log(`[门禁] ⚠ 执行器未回报 skipped 但探测到 0 用例——编排器强制改判 skipped（交叉校验生效）`);
    }
    skippedFlag = true;
  } else if (ok && typeof sc === "number" && sc > 0 && item.skipped === true) {
    log(`[门禁] ⚠ 执行器回报 skipped 但探测到 ${sc} 个用例——编排器改判 passed（交叉校验生效）`);
    skippedFlag = false;
  }
  return { ok, script: "scripts/e2e.sh", stageLabel, passed: ok, exitCode: item.exitCode,
    skipped: skippedFlag,
    specCount: typeof sc === "number" ? sc : null,
    summary: item.summary || "", failures: Array.isArray(item.failures) ? item.failures : [] };
}

// ---------- 聚合门禁执行器 ----------
// 关键：workflow 脚本本身无进程权限，所以让一个子智能体去跑。
// v2：一次调用跑完全部脚本（不短路），passed 由每个脚本的真实 exitCode === 0 推出。
// 一个会话顶 v1 的五个，重试同理收敛；且修复方一轮拿到全部失败清单。
// 角色职责见 prompts/10-gate-executor.md；这是"门禁不可伪造"的唯一载体，故提示词里强调"只回报、不判断"。
// v2.7：支持 extraCommands——同一执行器附带执行只读命令（如完整性哈希复算），
//   不新增会话（省 ~12K 固定注入/次），回报在 ran[0].extra 数组。
async function runGates(scripts, stageLabel, extraCommands) {
  const scriptList = scripts.map((s) => `bash ${s}`).join("\n");
  const extras = Array.isArray(extraCommands) && extraCommands.length > 0 ? extraCommands : null;
  const r = await agent(
    `你是门禁执行器。只做一件事：在目录 ${ROOT} 下依次执行下面的命令，如实回报每个命令的结果。
你不写代码、不修问题、不判断是否通过——你只回答"退出码是多少"。

命令清单（按顺序执行；某条失败也继续执行后面的，不得短路）：
${scriptList}
${extras ? `
附加只读命令（门禁之外，逐条执行并把每条的完整输出原样放进 ran[0] 的 extra 数组，一个元素对应一条命令；失败也如实放进对应元素，不得省略）：
${extras.map((c, i) => `E${i + 1}) ${c}`).join("\n")}` : ""}

严格要求：
1. 必须真实执行，绝不臆测结果、绝不跳过、绝不用 "看起来应该通过" 代替执行。
2. 每个命令的 exitCode 必须是该命令的真实退出码；passed 判定由编排器完成，你只如实回报。
3. 每个命令 summary 一句话结论（≤30 字）；若失败，failures 里逐条列出失败的检查项或关键报错行（可先 tail 末 40 行再回报）。
4. 如果命令不存在或脚本缺失，exitCode 记为 127 或 1，并在 failures 说明（不要记 0）。
5. ran 数组必须与命令清单一一对应、顺序一致，script 字段与清单【逐字一致】（不要加 bash 前缀）。
6. skipped 字段：仅当该脚本【明确自述"跳过 / 未配置 / 未发现用例"且 exitCode=0】时填 true，
   其余情况一律填 false。这是编排器区分"真跑通"与"跳过"的唯一依据；
   填错等于把跳过伪装成通过——宁可填 false 让它按真实通过显示，并保留原始 summary。
${extras ? "7. 附加命令同样必须真实执行并原样回报输出，不得臆测、不得省略。" : ""}
预算：不读源码、不分析根因、不给出修复建议——那些是修复会话的职责。`,
    Object.assign({ label: `门禁聚合:${scripts.length}项`, schema: GATES_SCHEMA, phase: stageLabel }, optsFor())
  );
  const ran = (r && Array.isArray(r.ran)) ? r.ran : null;
  if (!ran) {
    // 执行器无输出/格式错 = 门禁未执行 = 失败（绝不静默放行）
    return scripts.map((s) => ({
      ok: false, script: s, stageLabel, passed: false, exitCode: -1, skipped: false,
      summary: "门禁执行器无结构化输出", failures: ["agent 未返回结构化结果"],
      extra: [],
    }));
  }
  // 按清单顺序对齐；缺项 = 未执行 = 失败
  return scripts.map((s, i) => {
    const item = ran.find((x) => x.script === s) || ran[i];
    if (!item) {
      return { ok: false, script: s, stageLabel, passed: false, exitCode: -1, skipped: false,
        summary: "执行器未回报该命令", failures: [`缺少 ${s} 的执行结果`], extra: [] };
    }
    const ok = item.exitCode === 0;
    // skipped 只可能出现在 exitCode=0 的情况：非 0 就是失败，不存在"失败但跳过"。
    const skippedFlag = ok && item.skipped === true;
    return { ok, script: s, stageLabel, passed: ok, exitCode: item.exitCode, skipped: skippedFlag,
      summary: item.summary || "", failures: Array.isArray(item.failures) ? item.failures : [],
      extra: Array.isArray(item.extra) ? item.extra : [] };
  });
}

// 编码门禁轮：执行 + 聚合修复。返回 { results, attempts }。
// v2 变化：一轮收集 lint/build/test 全部失败，一次修复会话拿到完整清单（v1 是逐道独立重试）。
// rounds 从 1 起：1 = 初始执行；每失败一次 +1 并修复重跑，直到通过或达到 MAX_GATE_ROUNDS。
async function codingGateRound(stageLabel, repairContext) {
  const scripts = ["scripts/lint.sh", "scripts/build.sh", "scripts/test.sh"];
  let results = await runGates(scripts, stageLabel);
  let rounds = 1;
  while (rounds < MAX_GATE_ROUNDS) {
    const bad = results.filter((g) => !g.ok);
    if (bad.length === 0) break;
    const failLines = bad.map((g) => `- [${g.script}] exit=${g.exitCode} ${g.summary}\n  ${g.failures.join("\n  ")}`).join("\n");
    log(`[门禁] ${stageLabel} 第 ${rounds} 轮失败 ${bad.length} 项，聚合修复后重跑（上限 ${MAX_GATE_ROUNDS} 轮）`);
    await agent(
      `${repairContext}\n\n上一轮门禁失败，必须修复根因，不得绕过门禁、不得放宽阈值、不得删除测试用例。

【修复预算（硬约束）】最多 15 次工具调用，只做修复失败清单所需的最小操作；绝不自行安装依赖、启动容器来"自举环境"——若失败根因是环境未就绪（依赖缺失/服务未启动），立即停止并在返回摘要写明"环境未就绪，需人工执行 deploy/install.ps1"，不要继续尝试。

失败清单（全部失败项，修完每一项）：
${failLines}

修复后返回改动摘要。`,
      Object.assign({ label: `聚合修复:${stageLabel}`, phase: stageLabel }, optsForStrong())
    );
    rounds++;
    results = await runGates(scripts, stageLabel);
  }
  return { results, attempts: rounds };
}

// 任一失败即中断整条流水线（携带可归因的失败清单）
function abortOn(at, gates) {
  const bad = gates.filter((g) => !g.ok);
  if (bad.length === 0) return null;
  return {
    ok: false,
    at,
    reason: bad.map((g) => `${g.script}：${g.summary}（exit=${g.exitCode}）`).join("；"),
    failures: bad.flatMap((g) => g.failures),
    nextAction: "携带上述 failures 退回开发修复后重跑；或人工查看 scripts 输出定位",
  };
}

// ---------- 评审 + 局部修复循环 ----------
// v2：驳回不再让整条流水线终止重跑，而是带问题清单调修复会话后重审，最多 MAX_REVIEW_LOOP 轮。
// 独立性不破坏：评审会话每次都是全新上下文，修复会话拿不到评审的推理过程。
async function reviewWithLoop(reviewPrompt, label, phaseName, repairContext) {
  for (let round = 1; round <= MAX_REVIEW_LOOP + 1; round++) {
    let r = await agent(reviewPrompt, Object.assign({ label, schema: REVIEW_SCHEMA, phase: phaseName }, optsForStrong()));
    if (!r) {
      // 评审器瞬时故障：先重试一次评审本身（不轮修复），仍无输出才判不通过
      log(`[评审] ${label} 无结构化输出，重试一次`);
      r = await agent(reviewPrompt, Object.assign({ label: `${label}:重试`, schema: REVIEW_SCHEMA, phase: phaseName }, optsForStrong()));
    }
    if (!r) {
      // 评审器无结构化输出：不可判定，视为不通过（不能静默放行）
      return { verdict: "reject", issues: [], summary: "评审智能体无结构化输出", rounds: round, review: null };
    }
    if (r.verdict === "approve") return { verdict: "approve", issues: r.issues || [], summary: r.summary || "", rounds: round, review: r };
    if (round > MAX_REVIEW_LOOP) {
      return { verdict: "reject", issues: r.issues || [], summary: r.summary || "", rounds: round, review: r };
    }
    const blocking = (r.issues || []).filter((i) => i.severity === "Critical" || i.severity === "High");
    if (blocking.length === 0) {
      // 无 Critical/High（docs/01 §4 放行标准）→ 视为通过，Medium/Low 记录在案
      return { verdict: "approve", issues: r.issues || [], summary: r.summary || "", rounds: round, review: r };
    }
    const issueLines = blocking.map((i) => `- [${i.severity}] ${i.file || ""} ${i.problem}（建议：${i.suggestion || "评审未给出"}）`).join("\n");
    log(`[评审] 第 ${round} 轮驳回 ${blocking.length} 个 Critical/High，局部修复后重审`);
    await agent(
      `${repairContext}\n\n独立评审驳回以下问题，必须修复根因：\n${issueLines}\n\n修复后返回改动摘要。`,
      Object.assign({ label: `评审修复:第${round}轮`, phase: phaseName }, optsForStrong())
    );
  }
  // 理论上不可达（循环内有 return），防御性返回
  return { verdict: "reject", issues: [], summary: "评审循环异常退出", rounds: MAX_REVIEW_LOOP + 1, review: null };
}

// ---------- 阶段 -1：预检执行器（v2.6 token 优化：4 个微型会话合并为 1 个）----------
// 目的：确定"代码在哪些目录"，供开发角色限定修改范围、供任务拆解生成默认 paths。
// 读不到就退化探测真实目录——绝不硬编码 frontend/backend（jsp-servlet 无 frontend/）。
//
// v2.6 合并说明：此前栈画像、编码前基线 commit 数、perf.sh 探测、rollback.sh 探测
// 各自派一个子智能体，每会话都要背一次 ~12K 固定注入，4 条只读命令 = 4 次门票（约 48K）。
// 这四项全是"跑一两条只读命令"，时间上都在编码前，合并到一个会话零风险
// （脚本探测提前到编码前：fixer 不许碰 scripts/，文件存在性不会中途变化）。
// 预计每 run 省 ~36K tokens。提交状态校验不合并——它必须发生在编码【后】。
let PREFLIGHT = { baseline: null, perf: "UNKNOWN", rollback: "UNKNOWN", scriptsHash: null };
let STACK = Object.assign({}, STACK_PROFILE_DEFAULT);
{
  const raw = await agent(
    `你是项目预检执行器。在目录 ${ROOT} 下执行下列只读命令，如实回报，不修改任何文件。

一、栈画像：
1) 若存在 docs/stack-profile.md，读取其中第一个 \`\`\`yaml 代码块，提取字段。
2) 同时执行 ls -d frontend backend 2>/dev/null 探测真实目录。

二、git 基线：
3) 执行 git rev-list --count HEAD

三、可选门禁脚本探测：
4) 执行 test -f scripts/perf.sh && echo EXISTS || echo ABSENT
5) 执行 test -f scripts/rollback.sh && echo EXISTS || echo ABSENT

四、门禁脚本完整性基线（安全防篡改，v2.7）：
6) 执行 find scripts -type f -print0 2>/dev/null | sort -z | xargs -0 cat 2>/dev/null | sha256sum | cut -d' ' -f1

回报格式严格如下，不要解释：
PROFILE: <找到 stack-profile.md 且含 yaml 块写 FOUND，否则写 ABSENT>
FRONTEND_DIRS: <YAML 里的 frontend_dirs 原样；无则 UNKNOWN>
BACKEND_DIRS: <YAML 里的 backend_dirs 原样；无则 UNKNOWN>
DEFAULT_SCOPE: <YAML 里的 default_scope 原样；无则 UNKNOWN>
STACK: <YAML 里的 stack 原样；无则 UNKNOWN>
EXIST_FRONTEND: <探测到 frontend 目录写 YES，否则 NO>
EXIST_BACKEND: <探测到 backend 目录写 YES，否则 NO>
BASELINE: <第3条命令输出的数字；非 git 仓库或失败写 ERROR>
PERF: <第4条输出 EXISTS 或 ABSENT；命令失败写 ERROR>
ROLLBACK: <第5条输出 EXISTS 或 ABSENT；命令失败写 ERROR>
SCRIPTS_HASH: <第6条输出的 64 位哈希；失败写 ERROR>`,
    Object.assign({ label: "预检执行器", phase: "栈画像" }, optsFor())
  );
  const t = String(raw || "");
  const get = (k) => {
    const m = t.match(new RegExp(k + ":\\s*([^\\n]*)"));
    return m ? m[1].trim() : "";
  };
  const parseDirs = (s) => {
    // 支持 [frontend] / [frontend, web] / [] 三种写法
    if (!s || s === "UNKNOWN") return null;
    // 必须先剥行尾 YAML 注释。scaffold/stack-profile.md.template 每一行都带注释：
    //   frontend_dirs: [frontend]   # 前端代码目录（没有前端就是 []）
    // 旧版不剥注释，实测会把 "[frontend]   # 前端代码目录（没有前端就是 []）"
    // 解析成 ["frontend]", "#", "前端代码目录（没有前端就是", "[]）"] 四个垃圾目录，
    // 直接写进开发提示词的"只允许修改：…"，把 AI 引向不存在的路径。
    // 这正是 v2.4"绝不硬编码、按画像限定目录"被架空的原因。
    const noComment = String(s).replace(/#.*$/, "").trim();
    const inner = noComment.replace(/^\[|\]$/g, "").trim();
    if (!inner) return [];
    const parts = inner.split(/[,\s]+/).map((x) => x.replace(/^["']|["']$/g, "").trim()).filter(Boolean);
    // 白名单校验：目录名只允许路径安全字符。解析出 "#"、"（" 之类的脏值说明
    // 格式没被正确理解——此时返回 null 走"目录探测"回退，绝不把垃圾传给 AI。
    const ok = parts.every((p) => /^[A-Za-z0-9._\-\/]+$/.test(p));
    if (!ok) {
      log(`[栈画像] ⚠ 目录声明解析出非法值 ${JSON.stringify(parts)}，已忽略并回退到目录探测`);
      return null;
    }
    return parts;
  };

  const fe = parseDirs(get("FRONTEND_DIRS"));
  const be = parseDirs(get("BACKEND_DIRS"));
  const exFe = get("EXIST_FRONTEND") === "YES";
  const exBe = get("EXIST_BACKEND") === "YES";
  const profileFound = get("PROFILE") === "FOUND";

  // 优先级：画像声明 > 实际探测 > 默认值。画像与探测冲突时以画像为准但记日志。
  STACK.frontendDirs = fe !== null ? fe : (exFe ? ["frontend"] : []);
  STACK.backendDirs = be !== null ? be : (exBe ? ["backend"] : []);
  STACK.stack = (() => {
    // 同样剥注释：画像里写的是 "stack: vue-go   # 技术栈" 这种形式
    const v = String(get("STACK") || "").replace(/#.*$/, "").trim();
    return v && v !== "UNKNOWN" ? v : "unknown";
  })();
  STACK.source = profileFound ? "docs/stack-profile.md" : "目录探测";

  // 同样必须剥注释：模板写的是 "default_scope: both   # quickfix 档默认可改范围：…"，
  // 旧版直接与 "both" 严格比较，永远不等 → 静默退回推断，jsp 项目会得到 both 而非 backend。
  const ds = String(get("DEFAULT_SCOPE") || "").replace(/#.*$/, "").trim();
  if (ds === "frontend" || ds === "backend" || ds === "both") {
    STACK.defaultScope = ds;
  } else {
    // 未声明则按实际目录推断
    STACK.defaultScope = STACK.frontendDirs.length && STACK.backendDirs.length
      ? "both"
      : STACK.frontendDirs.length ? "frontend"
      : STACK.backendDirs.length ? "backend" : "both";
  }

  // 一致性告警：画像说有某目录但实际不存在 → 明确提示，不静默
  if (profileFound) {
    if (STACK.frontendDirs.length && !exFe) log(`[栈画像] ⚠ 声明 frontend_dirs=${JSON.stringify(STACK.frontendDirs)} 但未探测到 frontend/ 目录`);
    if (STACK.backendDirs.length && !exBe) log(`[栈画像] ⚠ 声明 backend_dirs=${JSON.stringify(STACK.backendDirs)} 但未探测到 backend/ 目录`);
  }
  log(`[栈画像] 来源=${STACK.source} 栈=${STACK.stack} 前端=${JSON.stringify(STACK.frontendDirs)} 后端=${JSON.stringify(STACK.backendDirs)} 默认范围=${STACK.defaultScope}`);

  // —— 解析预检执行器带回的 git 基线与可选门禁探测（v2.6 合并自 3 个独立会话）——
  const baselineM = /^BASELINE:\s*(\d+)/m.exec(t);
  PREFLIGHT.baseline = baselineM ? parseInt(baselineM[1], 10) : null;
  const pf = (k) => {
    const m = new RegExp("^" + k + ":\\s*(\\S+)", "m").exec(t);
    return m ? m[1].trim() : "";
  };
  const normProbe = (v) => (v === "EXISTS" || v === "ABSENT") ? v : "UNKNOWN";
  PREFLIGHT.perf = normProbe(pf("PERF"));
  PREFLIGHT.rollback = normProbe(pf("ROLLBACK"));
  // 门禁脚本完整性基线（安全 P0，v2.7）：开发/修复智能体对 scripts/ 有写权限，
  // 若它们把 lint.sh 改成 exit 0，门禁执行器会如实回报"真实的 0"——门禁被从源头瓦解。
  // 防法：编码前记下 scripts/ 全部文件的拼接哈希，交付前再算一次并对比（见交付物校验）。
  // 对比是编排器侧的确定性判定，不依赖任何提示词约束；不一致 = 篡改 = 阻断交付。
  const scriptsHashM = /^SCRIPTS_HASH:\s*([0-9a-f]{64})/m.exec(t);
  PREFLIGHT.scriptsHash = scriptsHashM ? scriptsHashM[1] : null;
  log(`[预检] git 基线=${PREFLIGHT.baseline === null ? "未知" : PREFLIGHT.baseline}；perf.sh=${PREFLIGHT.perf}；rollback.sh=${PREFLIGHT.rollback}；scripts 哈希基线=${PREFLIGHT.scriptsHash ? "已采集" : "未采集（交付前无法校验完整性）"}`);
}

// ---------- 预拆任务的 paths 归一化（必须在 STACK 解析之后）----------
// 旧版预拆任务分支完全不过兜底：过滤条件只看 id+title，paths 可缺失，
// 于是开发提示词里出现"只允许修改：涉及目录"——铁律四（只改职责目录）在提示词层面失效，
// 编排器既不报错也不告警。这里统一补成画像目录；仍为空则拒绝派发。
const ALL_DIRS = [...STACK.frontendDirs, ...STACK.backendDirs];
if (preTasks && preTasks.length > 0) {
  preTasks = preTasks.map((t) => {
    const p = Array.isArray(t.paths) ? t.paths.filter((x) => typeof x === "string" && x.trim()) : [];
    return Object.assign({}, t, { paths: p.length > 0 ? p : ALL_DIRS });
  });
  const stillEmpty = preTasks.filter((t) => t.paths.length === 0);
  if (stillEmpty.length > 0) {
    return {
      ok: false,
      at: "任务拆解",
      reason: `无法确定任务 ${stillEmpty.map((t) => t.id).join("、")} 的可修改目录（栈画像与目录探测都没给出结果）`,
      nextAction: "补全 docs/stack-profile.md 的 frontend_dirs / backend_dirs，或在 args.tasks 里显式给出 paths",
    };
  }
}

// 把目录配置注入角色提示词（避免硬编码 frontend/backend）
function fillDirs(s) {
  const feTxt = STACK.frontendDirs.length ? STACK.frontendDirs.map((d) => d + "/").join("、") : "（本项目无独立前端）";
  const beTxt = STACK.backendDirs.length ? STACK.backendDirs.map((d) => d + "/").join("、") : "（本项目无独立后端）";
  return String(s).replace(/\{\{FRONTEND_DIRS\}\}/g, feTxt).replace(/\{\{BACKEND_DIRS\}\}/g, beTxt);
}

// ---------- 阶段 0：需求澄清 ----------
phase("需求澄清");
let requirements = "";
if (TEAM.pm) {
  requirements = await agent(
    `${ROLE.pm}\n\n原始需求：${REQ}\n\n完成后返回需求文档摘要（含验收标准清单）。`,
    Object.assign({ label: "需求澄清" }, optsForStrong())
  );
  log(`需求文档产出：${requirements?.slice(0, 200) || "（无输出，需检查）"}`);
  if (!requirements) return { ok: false, at: "需求澄清", reason: "PM 未产出需求文档" };
} else {
  // quickfix：人类已直接给出明确需求，PM 不参与（省一次智能体调用）
  requirements = REQ;
  skipped.push("需求澄清(PM)");
  log(`[quickfix] 跳过 PM：需求直接取自 args.requirement（已校验非空）`);
}

// ---------- 阶段 1：架构设计 + 任务拆解（合并为一个会话）----------
let architecture = "";
let tasks = [];
if (preTasks) {
  // 外部预拆任务：架构师会话仍要跑（feature/full 档有契约产出），但不再要求它拆解
  if (TEAM.architect) {
    phase("架构设计");
    architecture = await agent(
      `${ROLE.architect}\n\n需求文档：${requirements}\n\n已有任务清单（写入 docs/pipeline-status.md，勿重新拆解）：${JSON.stringify(preTasks)}\n\n完成后返回架构设计与接口契约摘要。`,
      Object.assign({ label: "架构设计" }, optsForStrong())
    );
    log(`架构产出：${architecture?.slice(0, 200) || "（无输出）"}`);
    if (!architecture) return { ok: false, at: "架构设计", reason: "架构师未产出设计" };
  } else {
    architecture = "（无契约变更）";
  }
  tasks = preTasks;
} else if (TEAM.architect) {
  phase("架构设计");
  const taskwise = TEAM.coding === "taskwise";
  architecture = await agent(
    `${ROLE.architect}\n\n需求文档：${requirements}\n\n完成后返回架构设计与接口契约摘要。` +
    (taskwise
      ? `\n\n同时完成【任务拆解】（这是编排器职能，docs/03 §1.4 规定不必单开会话）：把需求拆成可独立验收的任务清单，JSON 数组返回，每项含 id（如 T1）、title、acceptance（可测验收标准）、paths（涉及目录，从这些中选：${JSON.stringify([...STACK.frontendDirs, ...STACK.backendDirs])}）。任务数以需求规模为准，通常 2-6 个。任务清单请同时写入 docs/pipeline-status.md。`
      : ""),
    Object.assign({ label: "架构+拆解" }, optsForStrong())
  );
  log(`架构产出：${architecture?.slice(0, 200) || "（无输出）"}`);
  if (!architecture) return { ok: false, at: "架构设计", reason: "架构师未产出设计" };

  // 解析架构师返回的任务清单（容错：JSON 解析失败则退化为单任务，不中断流水线）
  if (taskwise) {
    const m = String(architecture).match(/\[\s*\{[\s\S]*\}\s*\]/);
    if (m) {
      try { tasks = JSON.parse(m[0]); } catch (e) { tasks = []; }
    }
    tasks = (Array.isArray(tasks) && tasks.length > 0)
      ? tasks
      : [{ id: "T1", title: "按需求完成实现", acceptance: REQ, paths: [...STACK.frontendDirs, ...STACK.backendDirs] }];
    log(`任务拆解：${tasks.length} 个任务（${tasks.map((t) => t.id).join(", ")}）`);
  }
} else {
  // quickfix：前提是本次改动不涉及 docs/api-spec.yaml（路由规则），故无架构师
  architecture = "（quickfix 档：无契约变更，跳过架构设计；改动不得触碰 docs/api-spec.yaml）";
  skipped.push("架构设计");
  log("[quickfix] 跳过架构设计");
}

// ---------- 阶段 3：编码（v2 三种模式）----------
// 编码前先记基线 commit 数：提交校验阶段要据此判断"本次流水线期间是否真的新增了提交"。
// 旧版没有基线，事后只拿到一个总数，无法判断是否新增——于是 `hasNewCommit` 字段
// 声明了却从未被赋值（死字段），而注释里写明的"无新 commit 则不可评审"这条判定
// 实际上从来没生效过：开发什么都没改时 dirty=false、reliable 保持 true，
// 评审员按 DIFF_RULE 去看 `git diff HEAD~1`，看到的是上一次无关提交并给出 approve。
// v2.6：基线改由预检执行器带回（PREFLIGHT.baseline），不再单派一个会话。
const baselineCommitCount = PREFLIGHT.baseline;
log(`[提交] 编码前基线 commit 数=${baselineCommitCount === null ? "未知" : baselineCommitCount}`);

phase("编码");
const changes = [];   // 每个任务一段简短改动摘要（评审/门禁退回用，不注全文）
let frontendResult = null;
let backendResult = null;

if (TEAM.coding === "taskwise") {
  // ---- feature/full：按任务迭代执行，每个任务一个独立开发会话（上下文有界）----
  // 这是"功能复杂不爆上下文"的关键：v1 把全部任务塞进两个并行会话，功能越大单会话越长。
  // v2.2 注入瘦身：架构摘要只给前 ARCH_DIGEST 字，其余让开发按需自行 read——
  //   全文注入会让每个任务会话都重复背一遍同一份长文（N 个任务 = N 倍浪费）。
  const ARCH_DIGEST = 1200;
  const archBrief = String(architecture || "");
  const archExcerpt = archBrief.length > ARCH_DIGEST
    ? archBrief.slice(0, ARCH_DIGEST) + "\n…（已截断；完整内容在 docs/architecture.md 与 docs/api-spec.yaml，只 read 与本任务相关的部分）"
    : archBrief;
  for (const t of tasks) {
    const paths = Array.isArray(t.paths) && t.paths.length > 0 ? t.paths.join(" 与 ") : "涉及目录";
    const prompt = `${ROLE.developer}

任务 ${t.id}：${t.title}
只允许修改：${paths}
本任务验收标准：${t.acceptance}
接口契约与架构摘要（只与本任务相关的部分请自行 read docs/，勿通读全文）：
${archExcerpt}`;
    const r = await agent(prompt, Object.assign({ label: `开发:${t.id}`, phase: "编码" }, optsForStrong()));
    log(`${t.id}：${r?.slice(0, 150) || "（无输出）"}`);
    if (!r) {
      return { ok: false, at: "编码", reason: `任务 ${t.id} 开发智能体无输出`, failures: [`${t.id} 无改动摘要`],
        nextAction: "检查该任务的验收标准与目录范围是否可执行" };
    }
    changes.push(`[${t.id}] ${t.title}：${String(r).slice(0, 150)}`);
  }
  frontendResult = changes.join("\n");
  backendResult = frontendResult;
} else if (TEAM.coding === "parallel") {
  // ---- v1 兼容路径（当前 TEAMS 表已不使用，保留以备自定义预设）----
  [frontendResult, backendResult] = await parallel([
    () => agent(`${fillDirs(ROLE.frontend)}\n\n接口契约与架构：${architecture}\n\n任务：${tasks}\n\n完成后返回改动摘要与自测结果。`, Object.assign({ label: "前端开发", phase: "编码" }, optsForStrong())),
    () => agent(`${fillDirs(ROLE.backend)}\n\n接口契约与架构：${architecture}\n\n任务：${tasks}\n\n完成后返回改动摘要与自测结果。`, Object.assign({ label: "后端开发", phase: "编码" }, optsForStrong())),
  ]);
  log(`前端：${frontendResult?.slice(0, 150) || "（无输出）"}`);
  log(`后端：${backendResult?.slice(0, 150) || "（无输出）"}`);
} else {
  // ---- quickfix：单开发智能体，scope 限定可触碰的目录（最小权限）----
  // v2.4：scope 默认值来自栈画像，不再硬编码 "both"（jsp-servlet 无 frontend/）
  const scope = (args && args.scope) || STACK.defaultScope;
  const feTxt = STACK.frontendDirs.map((d) => d + "/").join("、");
  const beTxt = STACK.backendDirs.map((d) => d + "/").join("、");
  const scopeRule =
    scope === "frontend"
      ? (STACK.frontendDirs.length ? `只允许修改 ${feTxt} 目录` : `本项目未声明前端目录，禁止假设 frontend/ 存在——请按栈画像或实际目录判断`)
      : scope === "backend"
      ? (STACK.backendDirs.length ? `只允许修改 ${beTxt} 目录` : `本项目未声明后端目录，禁止假设 backend/ 存在——请按栈画像或实际目录判断`)
      : `允许修改 ${[feTxt, beTxt].filter(Boolean).join(" 与 ") || "（本项目未声明代码目录，请先确认目录布局）"} 目录`;
  frontendResult = await agent(
    `你是开发智能体（quickfix 档）。${scopeRule}，不碰 tests/ 与 scripts/ 与 docs/。
需求/缺陷描述：${requirements}

自测只跑 bash scripts/test.sh（lint/build 由门禁统一执行，不要重复跑）。
完成后【立刻】git add -A && git commit -m "<type>(<scope>): <改动标题>"。
预算：返回改动摘要【≤150 字】。`,
    Object.assign({ label: "开发(quickfix)", phase: "编码" }, optsForStrong())
  );
  backendResult = frontendResult;
  log(`开发：${frontendResult?.slice(0, 150) || "（无输出）"}`);
}

// —— 编码门禁：三道真实脚本，聚合执行 + 聚合修复（一轮拿到全部失败清单）——
phase("编码门禁");
const coding = await codingGateRound("编码门禁", `${ROLE.fixer}\n\n本次改动摘要：\n${changes.join("\n") || String(frontendResult || "")}`);
const [gLint, gBuild, gTest] = coding.results;
const codingAbort = abortOn("编码门禁", coding.results);
if (codingAbort) return codingAbort;
log(`[门禁] 编码门禁 ${coding.attempts} 轮通过（lint=${gLint.exitCode} build=${gBuild.exitCode} test=${gTest.exitCode}）`);

// ---------- 阶段 3.5：提交状态校验（v2.3 新增，评审可信度的前提）----------
// 为什么必须有这一步：
//   v2.2 让评审员用 `git diff HEAD~1` 取真实改动（质量更高、更省 token）。
//   但这依赖"开发会话真的做了增量提交"。若开发没提交，`HEAD~1` 拿到的是【上一次别人的改动】，
//   评审员会认真评审错误的对象——而且是【静默错误】：评审照样返回 approve，没人会发现。
//   这比"没有 git 交付"严重得多，所以必须在评审前验证，而不是相信提示词。
//
// 判定方式：用低档执行器读 git 状态，编排器按真实输出判定，不做猜测。
//   - 有未提交改动（dirty）→ 评审看到的是旧 commit，必须补提交
//   - 本次流水线期间无新 commit → 同样不可评审
// 处理策略：能自动补的自动补（低风险），补不了的不阻断但明确标注"评审依据可能不准"。
phase("提交校验");
let commitState = { dirty: null, hasNewCommit: null, autoCommitted: false, reliable: true, totalDiffLines: null };
{
  const cs = await agent(
    `你是提交状态检查执行器。在目录 ${ROOT} 下执行下面 4 条命令，如实回报输出。
只读，不提交、不修改任何文件。

命令清单（按顺序）：
1) git status --porcelain
2) git log --oneline -1
3) git rev-list --count HEAD
4) git diff HEAD~${Math.max(1, (PREFLIGHT.baseline !== null && typeof PREFLIGHT.baseline === "number" && PREFLIGHT.baseline >= 0) ? Math.max(1, PREFLIGHT.baseline) : 1)} --stat 2>/dev/null | tail -1

要求：
1. 真实执行。返回格式严格如下四行，不要加解释：
STATUS: <第1条命令的原始输出，无输出则写 EMPTY；多行用 | 连接>
HEAD: <第2条命令的输出>
COUNT: <第3条命令输出的数字>
DIFFSTAT: <第4条命令的输出（形如 " 12 files changed, 45 insertions(+), 3 deletions(-)"）；失败写 ERROR>
2. 若 git 不可用或不是仓库，对应行写 ERROR。`,
    Object.assign({ label: "提交状态校验", phase: "提交校验" }, optsFor())
  );
  const raw = String(cs || "");
  const statusM = raw.match(/STATUS:\s*([^\n]*)/);
  const countM = raw.match(/COUNT:\s*(\d+)/);
  const statusLine = statusM ? statusM[1].trim() : "";
  const commitCount = countM ? parseInt(countM[1], 10) : null;
  commitState.dirty = statusLine && statusLine !== "EMPTY" ? true : (statusLine === "EMPTY" ? false : null);
  commitState.commitCount = commitCount;
  // v2.7：本次流水线全部改动的 diff 行数（insertions+deletions 合计），供评审合批判定。
  // 采集不到（diffstat 解析失败）记 null → 合批判定退化为"逐任务评审"（保守，不省那点钱）。
  const diffstatM = raw.match(/DIFFSTAT:\s*([^\n]*)/);
  const dsLine = diffstatM ? diffstatM[1] : "";
  const insM = /(\d+)\s+insertions?\(\+\)/.exec(dsLine);
  const delM = /(\d+)\s+deletions?\(-\)/.exec(dsLine);
  commitState.totalDiffLines = (insM || delM)
    ? (insM ? parseInt(insM[1], 10) : 0) + (delM ? parseInt(delM[1], 10) : 0)
    : null;
  log(`[提交] 工作区${commitState.dirty === true ? "有未提交改动" : commitState.dirty === false ? "干净" : "状态未知"}；commit 总数=${commitCount === null ? "未知" : commitCount}；本次 diff 行数=${commitState.totalDiffLines === null ? "未知" : commitState.totalDiffLines}`);

  // 工作区脏 → 评审的 HEAD~1 会漏掉未提交部分，自动补一次提交（低风险：只是把已有改动落盘）
  if (commitState.dirty === true) {
    log("[提交] 检测到未提交改动，自动补提交（保证评审 diff 覆盖全部改动）");
    const ac = await agent(
      `你是提交执行器。在目录 ${ROOT} 下执行提交，使工作区干净，供后续代码评审使用。

要求：
1. 先 git add -A。
2. 再 git commit -m "chore(pipeline): 补齐开发会话遗漏的提交（编排器自动）"。
   —— 若 git commit 因缺少 user.name/user.email 失败，执行：
      git -c user.name="ai-pipeline" -c user.email="ai-pipeline@local" commit -m "chore(pipeline): 补齐开发会话遗漏的提交（编排器自动）"
3. 不推送、不打 tag、不切分支。
4. 成功后回报 OK；失败回报 FAIL: <原因>。`,
      Object.assign({ label: "自动补提交", phase: "提交校验" }, optsFor())
    );
    commitState.autoCommitted = /OK/i.test(String(ac || ""));
    if (commitState.autoCommitted) {
      log("[提交] 自动补提交成功");
    } else {
      // 补不上不阻断，但必须让评审与交付知道"依据可能不准"
      commitState.reliable = false;
      log("[提交] ⚠ 自动补提交失败，评审依据可能不含未提交改动");
    }
  }
  if (commitState.dirty === null) {
    commitState.reliable = false;
    log("[提交] ⚠ 无法判定提交状态（git 不可用？），评审依据未验证");
  }

  // —— 本次是否真的新增了提交 ——
  // 这是注释里写明的第二条不可评审条件，旧版从未实现（hasNewCommit 是死字段）。
  // 注意顺序：必须在【自动补提交之后】再比，否则"开发没提交、由编排器补提交"会被误判为无新提交。
  commitState.baselineCount = baselineCommitCount;
  if (baselineCommitCount !== null && commitCount !== null) {
    commitState.hasNewCommit = commitCount > baselineCommitCount;
  } else {
    commitState.hasNewCommit = null;
  }
  if (commitState.hasNewCommit === false) {
    commitState.reliable = false;
    log(`[提交] ⚠ 本次流水线期间没有新增提交（基线 ${baselineCommitCount} → 当前 ${commitCount}）——评审员看到的 diff 可能是上一次无关改动`);
  } else if (commitState.hasNewCommit === null) {
    commitState.reliable = false;
    log("[提交] ⚠ 无法判定本次是否新增提交（基线或当前计数未知），评审依据未验证");
  }
}

// ---------- 阶段 4：代码评审（所有档位保留独立验收方——铁律 2）----------
phase("代码评审");
let reviewOutcome = null;
let review = "";
// v2.2 评审质量修正：旧版只给评审员 150 字改动摘要，评审员看不到真实代码，
//   只能靠猜——"评审通过"的质量上限极低。改为让评审员自己看 git diff：
//   既拿到了真实改动，又不必把 diff 全文注入上下文（省 token 且更准确）。
//   要求开发会话做增量提交（见 ROLE.developer），这样每个任务恰好一个 commit 可评审。
const DIFF_RULE = `【如何看改动】用 git 命令自行获取本次改动，不要通读全仓库：
- 优先：git diff HEAD~1 --stat 看范围，再 git diff HEAD~1 看具体改动
- 若本任务跨多个提交：git log --oneline -5 找到范围后 git diff <base>..HEAD
- 只 read 与本次改动直接相关的文件，不要扫全仓库
${commitState.reliable ? "" : "⚠ 注意：编排器未能确认工作区已全部提交，`git diff HEAD~1` 可能不包含未提交的改动。若 diff 为空或明显不符，请改用 `git status` + 直接 read 相关文件来评审，并在 summary 中注明。"}`;
if (TEAM.review === "full") {
  // 按任务分批评审：每个评审会话只看一个任务的改动（上下文有界 + 可归因）。
  //
  // v2.7 合批：任务总改动量小（各任务 diff 合计低于阈值）时逐任务开评审会话纯属浪费——
  //   每个会话都要背一次 ~12K 固定注入，且串行等待。小改动合为一个评审会话，
  //   一次看全部任务 diff，问题清单用 taskId 归因（与逐任务评审同一字段）。
  //   独立性不受影响：评审会话仍是全新上下文的独立实例，与开发会话隔离（铁律 2）。
  //   阈值判定本身是一次低成本探测：由提交状态校验执行器顺带回报（见 commitState 区块）。
  if (TEAM.coding === "taskwise" && tasks.length > 1 && commitState.totalDiffLines !== null && commitState.totalDiffLines > REVIEW_BATCH_DIFF_LINES) {
    reviewOutcome = { verdict: "approve", issues: [], summary: "", rounds: 0, review: null };
    for (const t of tasks) {
      const per = await reviewWithLoop(
        `${ROLE.reviewer}

评审任务 ${t.id}（只评审该任务的改动，勿通读全仓库）：
- 任务标题：${t.title}
- 涉及目录：${Array.isArray(t.paths) ? t.paths.join(", ") : ""}
- 该任务验收标准：${t.acceptance}
- 开发自述摘要（仅供参考，不构成评审依据）：${changes.find((c) => c.startsWith(`[${t.id}]`)) || "（无）"}

${DIFF_RULE}

完成后按 schema 返回结论。`,
        `评审:${t.id}`, "代码评审",
        `${ROLE.fixer}\n\n正在修复任务 ${t.id}（${t.title}）的评审问题。`
      );
      // 合并结论：任一任务 reject 即整体 reject（保留最高轮次与问题清单）
      if (per.verdict === "reject") {
        reviewOutcome = {
          verdict: "reject",
          // 用独立字段 taskId 标注归属。旧版写 Object.assign({ file: t.id }, i)——
          // i 是 source 且评审几乎总会填 file，于是 t.id 被覆盖，注释想要的
          // "标注这是哪个任务的问题"根本没发生，人工拿到失败清单后无法知道该退给谁。
          issues: reviewOutcome.issues.concat((per.issues || []).map((i) => Object.assign({}, i, { taskId: t.id }))),
          summary: (reviewOutcome.summary ? reviewOutcome.summary + "；" : "") + `${t.id}: ${per.summary}`,
          rounds: Math.max(reviewOutcome.rounds, per.rounds),
          review: per.review,
        };
        break; // 有 Critical/High 未清，后面任务等修复后重跑（局部循环已在任务内跑满）
      }
      reviewOutcome.issues = reviewOutcome.issues.concat((per.issues || []).map((i) => Object.assign({}, i, { taskId: t.id })));
      reviewOutcome.summary += (reviewOutcome.summary ? "；" : "") + `${t.id}: ${per.summary}`;
      reviewOutcome.rounds = Math.max(reviewOutcome.rounds, per.rounds);
    }
  } else if (TEAM.coding === "taskwise" && tasks.length > 1) {
    // —— v2.7 合批评审：小改动任务合并为一个评审会话 ——
    const taskLines = tasks.map((t) =>
      `- [${t.id}] ${t.title}｜目录：${Array.isArray(t.paths) ? t.paths.join(", ") : ""}｜验收标准：${t.acceptance}｜开发自述（仅供参考，不构成评审依据）：${changes.find((c) => c.startsWith(`[${t.id}]`)) || "（无）"}`
    ).join("\n");
    reviewOutcome = await reviewWithLoop(
      `${ROLE.reviewer}

本次共 ${tasks.length} 个任务已合批评审（任务总 diff ${commitState.totalDiffLines === null ? "未知" : commitState.totalDiffLines} 行，低于逐任务评审阈值 ${REVIEW_BATCH_DIFF_LINES}）。逐任务给出问题并标注归属任务：
${taskLines}

${DIFF_RULE}

问题清单中每个 issue 请用 file 字段开头标注任务号（如 "${tasks[0].id}: <文件>"），便于退回到对应任务的修复。完成后按 schema 返回结论。`,
      "代码评审:合批", "代码评审",
      `${ROLE.fixer}\n\n本次改动为 ${tasks.length} 个任务的合批评审结果。本次改动摘要：\n` + changes.join("\n")
    );
    // 合批结果的 issues 已由评审员在 file 字段标注任务号，无需再加 taskId
  } else {
    reviewOutcome = await reviewWithLoop(
      `${ROLE.reviewer}

${DIFF_RULE}

开发自述摘要（仅供参考，不构成评审依据）：
${frontendResult}

完成后按 schema 返回结论。`,
      "代码评审", "代码评审", `${ROLE.fixer}\n\n本次改动摘要：\n` + String(frontendResult || "")
    );
  }
} else if (TEAM.review === "light") {
  reviewOutcome = await reviewWithLoop(
    `${ROLE.reviewerLight}

${DIFF_RULE}

开发自述摘要（仅供参考）：${frontendResult}

完成后按 schema 返回结论。`,
    "轻量评审", "代码评审", `${ROLE.fixer}\n\n本次改动摘要：\n` + String(frontendResult || "")
  );
} else {
  skipped.push("代码评审");
  log("[配置] 跳过代码评审（不建议：写代码方不得自我验收）");
}

if (reviewOutcome && reviewOutcome.verdict === "reject") {
  return {
    ok: false,
    at: "代码评审",
    reason: `评审驳回（${reviewOutcome.rounds} 轮局部修复后仍有 Critical/High）：${reviewOutcome.summary}`,
    failures: reviewOutcome.issues.map((i) => `[${i.taskId || "-"}][${i.severity}] ${i.file || ""} ${i.problem}`),
    nextAction: "按问题清单人工处理后重跑；或降档为 quickfix 先行热修",
  };
}
review = reviewOutcome ? `通过（${reviewOutcome.rounds} 轮）：${reviewOutcome.summary}` : "（已跳过）";
log(`评审结论：${review.slice(0, 200)}`);

// ---------- 阶段 5：集成测试 ----------
let testReport = "";
if (TEAM.qa) {
  phase("集成测试");
  testReport = await agent(
    `${ROLE.qa}\n\n在隔离 staging 环境执行功能/集成/UI 测试。评审摘要：${review}\n\n完成后返回测试报告结论。`,
    Object.assign({ label: "集成测试" }, optsFor())
  );
  // 验收角色无输出 = 验收未执行 = 失败。与 PM/架构/开发三处保持一致：
  // 那些地方早就在 null 时 return {ok:false}，唯独 QA/安全/DevOps 只记一句"（无输出）"就放行。
  // 触发条件很现实（模型超时/限流/子会话崩溃时 agent() 返回 null），
  // 后果是"独立验收"这一整环没跑，流水线仍返回 ok:true。
  if (!testReport) {
    return {
      ok: false, at: "集成测试",
      reason: "QA 智能体无输出（独立验收未执行，不得视为通过）",
      nextAction: "重跑流水线或人工补做集成测试；写代码的智能体不得自行验收",
    };
  }
  log(`测试结论：${testReport.slice(0, 200)}`);
} else {
  testReport = "（quickfix 档：跳过独立集成测试智能体）";
  skipped.push("集成测试(QA)");
  log("[quickfix] 跳过集成测试智能体（e2e 门禁仍真实执行）");
}

// —— 验收门禁：e2e 必须真实执行（旧版漏了这道，验收形同不存在）——
// 所有档位都跑：脚本在无用例时明确跳过（exit 0 但注明"跳过≠通过"），成本极低。
// v2.6：改用 runE2EGate——同一会话附带用例数探测，编排器对 skipped 声明做确定性交叉校验，
//   关闭"执行器漏报 skipped → 跳过被伪装成通过"的信任缺口。
phase("验收门禁");
const gE2E = await runE2EGate("验收门禁");
if (!gE2E.ok) {
  // e2e 失败退回：先让测试智能体按失败清单修一轮（绝不改断言变绿），再执行一次
  // 修复预算 + 环境护栏：e2e 失败的典型根因是"staging 未启动"（本次实测 91 请求/7.9M tokens 的教训），
  // 修复智能体不允许自举环境——那属于 deploy/install.ps1 的人类确认流程，不属于修复职责。
  const failLines = gE2E.failures.join("\n");
  // 只认【连接层】信号。"健康检查"是业务词，旧版把它写进这个正则后，
  // 任何涉及 /health 端点的 e2e 断言失败（模板用例普遍先探健康检查）
  // 都会被判成"环境未就绪"→ 不走修复会话、直接把问题丢给人工，
  // 真实缺陷被伪装成环境问题。业务词不得用于判定环境状态。
  const envFail = /未设置 TEST_BASE_URL|无法确定被测目标|connection refused|ECONNREFUSED|Could not connect|Failed to connect/i.test(failLines + gE2E.summary);
  if (envFail) {
    return {
      ok: false,
      at: "验收门禁",
      reason: `环境未就绪（${gE2E.summary}，exit=${gE2E.exitCode}）——按 docs/03 §6.3 暂停等人，不自动自举环境`,
      failures: gE2E.failures,
      nextAction: "人工执行 deploy/install.ps1（或确认 staging 地址后设置 TEST_BASE_URL 重跑 e2e 门禁）",
    };
  }
  await agent(
    `${ROLE.qa}\n\n上一轮 e2e 失败，必须修复根因：修复用例脚本的环境/选择器/等待问题，或让用例真实暴露缺陷（绝不修改断言让其变绿）。

【修复预算（硬约束）】最多 15 次工具调用，只修失败清单所需的最小操作；绝不自行安装依赖、启动容器来"自举环境"——环境未就绪不属于修复职责。

失败清单：
${failLines}

失败摘要：${gE2E.summary}（exit=${gE2E.exitCode}）`,
    Object.assign({ label: "e2e修复" }, optsFor())
  );
  const retry = await runE2EGate("验收门禁重跑");
  if (!retry.ok) {
    return {
      ok: false,
      at: "验收门禁",
      reason: `${retry.summary}（exit=${retry.exitCode}）`,
      failures: retry.failures,
      nextAction: "退回开发/测试修复；交付前 e2e 必须真实通过，不能是『未配置即跳过』",
    };
  }
  log("[门禁] e2e 重跑通过");
}

// 三态：passed（真跑通）/ skipped（无用例，诚实跳过）/ failed（已在上方 return）。
//
// 判定依据：结构化 skipped 字段 + specCount 探测交叉校验（双保险，v2.6）。
//   第一层：执行器显式回报 skipped（不能由编排器去猜 summary 里的中文关键词——
//     v2.2 用 /未发现 ?e2e ?用例|跳过|skip|未配置/ 匹配自由文本，双向误判，已废）。
//   第二层（v2.6 新增）：runE2EGate 附带 specCount 探测，编排器用确定性规则覆盖声明：
//     0 用例 → 强制 skipped（执行器漏报也拦得住）；>0 用例 → 不接受 skipped。
//     信任缺口从"完全信任执行器"收窄为"仅在探测失败时沿用声明"。
const e2eSkipped = gE2E.skipped === true;
const gE2EState = e2eSkipped ? "skipped" : "passed";
const gE2EPassed = gE2EState === "passed";
if (e2eSkipped) {
  log(`[门禁] e2e 诚实跳过（exit=0 但无用例）——不计入"通过"，交付摘要标注 skipped`);
}

// ---------- 阶段 5.5：性能门禁（v2.3 新增，P1）----------
// 设计约束（重要）：docs/04 §2 规定五入口契约【不可增删】——只有 lint/build/test/health/e2e。
//   所以性能门禁**不能**做成第 6 个必需入口（那会破坏"新增技术栈只实现 5 个脚本"的可插拔性）。
//
// 折中方案：做成**可选入口** scripts/perf.sh
//   - 存在 → 真实执行，exitCode 即判定（与其它门禁同等强度）
//   - 不存在 → 诚实跳过，标注"未配置性能门禁"，绝不假装通过
// 这样：想有性能门禁的栈加一个脚本即可；不想要/没工具链的栈不受影响。
// 注意与"性能测试智能体"的区别：QA 角色的性能测试是**探索性**的（无机器判定），
//   这里的是**门禁**（有真实退出码）。两者不冲突。
phase("性能门禁");
let perfState = "skipped";
let perfDetail = "未配置 scripts/perf.sh（可选入口，跳过不等于通过）";
{
  // v2.6：探测改用预检执行器带回的 PREFLIGHT.perf，不再单派一个探测会话。
  // 三态不变：EXISTS / ABSENT / UNKNOWN（预检失败或无输出）。
  // 旧版用 /EXISTS/.test(...) 二态判定：探测失败（null/不可解析）会落进"不存在"分支，
  // 于是在交付摘要里写成"诚实跳过（未配置 perf.sh）"——把"没探到"说成"没有"，
  // 与事实可能相反。这里把 UNKNOWN 单独标出，绝不冒充"未配置"。
  const perfExists = PREFLIGHT.perf === "EXISTS";
  const perfAbsent = PREFLIGHT.perf === "ABSENT";
  if (!perfExists && !perfAbsent) {
    perfState = "unknown";
    perfDetail = "性能门禁探测失败（未确认 scripts/perf.sh 是否存在）——未验证，不等于通过";
    log(`[门禁] ⚠ 性能门禁探测无有效输出，记为 unknown（未验证，不计入通过）`);
  }
  if (perfExists) {
    const pr = (await runGates(["scripts/perf.sh"], "性能门禁"))[0];
    if (pr.ok) {
      perfState = "passed";
      perfDetail = pr.summary || "通过";
      log(`[门禁] 性能门禁通过（exit=0）`);
    } else {
      const envFail = /connection refused|ECONNREFUSED|未就绪|无法连接|Failed to connect|k6.*not found/i
        .test((pr.failures || []).join(" ") + pr.summary);
      if (envFail) {
        // 与 e2e/health 同策略：环境未就绪不自动自举，暂停等人
        return {
          ok: false,
          at: "性能门禁",
          reason: `环境未就绪（${pr.summary}，exit=${pr.exitCode}）——按 docs/03 §6.3 暂停等人，不自动自举环境`,
          failures: pr.failures,
          nextAction: "人工执行 deploy/install.ps1 或确认压测目标可达后重跑；性能门禁不达标不得交付",
        };
      }
      return {
        ok: false,
        at: "性能门禁",
        reason: `${pr.summary}（exit=${pr.exitCode}）`,
        failures: pr.failures,
        nextAction: "性能指标不达标：退回优化后重跑，或调整 scripts/perf.sh 的阈值（须有依据，不得为变绿而放宽）",
      };
    }
  } else if (perfAbsent) {
    log("[门禁] 性能门禁：未配置 scripts/perf.sh，诚实跳过（不计为通过）");
  }
}

// ---------- 阶段 6：安全测试（仅 full 档）----------
let securityReport = "";
if (TEAM.security) {
  phase("安全测试");
  securityReport = await agent(
    `${ROLE.security}\n\n对 staging 环境黑盒扫描（你拿不到源码）。完成后返回安全报告结论。
【必须显式给出结论行】按下面格式写，缺行视为未完成扫描：
VERDICT: PASS 或 FAIL
CRITICAL: <数字>
HIGH: <数字>
判定规则：CRITICAL>0 或 HIGH>0 即 FAIL。没有扫描到问题写 PASS / 0 / 0，
但绝不能因为"没发现问题"就省略这几行——省略会被判为未完成。`,
    Object.assign({ label: "安全测试" }, optsFor())
  );
  if (!securityReport) {
    // 无输出 = 扫描未执行 = 失败。旧版只记"（无输出）"就放行，
    // 于是 full 档的安全红队一次都没跑，流水线仍返回 ok:true。
    return {
      ok: false, at: "安全测试",
      reason: "安全智能体无输出（扫描未执行，不得视为 0 Critical/High）",
      nextAction: "重跑 full 档或人工补扫；鉴权/支付/存储变更未经安全验收不得交付",
    };
  }
  // 真正解析结论。旧版把报告原样拼进交付摘要，从不判定——
  // docs/03 §6.2 把"0 Critical/High"列为门禁，但代码里从来没有这道判定。
  const secText = String(securityReport);
  const secVerdict = /VERDICT:\s*(PASS|FAIL)/i.exec(secText);
  const secCritical = /CRITICAL:\s*(\d+)/i.exec(secText);
  const secHigh = /HIGH:\s*(\d+)/i.exec(secText);
  if (!secVerdict) {
    return {
      ok: false, at: "安全测试",
      reason: "安全报告缺少 VERDICT 结论行（未按约定格式给出判定，视为未完成扫描）",
      nextAction: "要求安全智能体按 VERDICT/CRITICAL/HIGH 三行格式重新出结论",
    };
  }
  if (String(secVerdict[1]).toUpperCase() === "FAIL") {
    return {
      ok: false, at: "安全测试",
      reason: `安全扫描未通过（Critical=${secCritical ? secCritical[1] : "?"}，High=${secHigh ? secHigh[1] : "?"}）`,
      nextAction: "按安全报告修复后重扫；Critical/High 未清零不得交付",
    };
  }
  log(`安全结论：PASS（Critical=${secCritical ? secCritical[1] : "?"}，High=${secHigh ? secHigh[1] : "?"}）`);
} else {
  securityReport = "（本次未执行安全红队扫描）";
  skipped.push("安全测试");
  log(`[${teamKey}] 跳过安全红队——若本次触碰鉴权/密码/支付/数据存储，请改用 full 档重跑`);
}

// ---------- 阶段 8：部署 + 部署门禁 ----------
let deploy = "";
let healthPassed = null;
let rollbackState = { available: false, snapshotted: false, executed: false, ok: null, probeUnknown: false, detail: "未进入部署阶段" };
if (TEAM.deploy) {
  // —— 部署前快照（v2.4 新增，回滚的前提）——
  // 为什么必须在这里做：compose 只有 build: 没有 image: 标签，重建会覆盖 :latest，
  // 旧镜像失去标签引用后无法按名字找回。没有快照就没有可回滚的对象——
  // 那"自动回滚"就只能是文案，而文案比不承诺更糟（人以为有保护）。
  // 快照脚本可选：没有 scripts/rollback.sh 时明确记录"回滚不可用"，不假装支持。
  //
  // v2.7 token 优化：快照命令不再单派一个执行器会话（~12K 固定注入），
  //   改由 DevOps 部署会话在部署前顺带执行、在返回摘要首行回报 SNAP=exit 码。
  //   编排器按结构化行解析，解析不到按"快照失败"保守处理——绝不把未知当成功。
  {
    // v2.6：探测改用预检执行器带回的 PREFLIGHT.rollback，不再单派一个探测会话。
    // 三态：EXISTS / ABSENT / 未知（预检失败或无输出）。
    // 旧版用 /EXISTS/.test() 二态，探测抖动就会把"有 rollback.sh"误报成"项目未提供该脚本"，
    // 于是不打快照、部署失败时还给出一句与事实相反的解释（5 套模板其实都提供了它）。
    // 未知时按【保守】处理：当作可能存在，照常尝试快照——失败也只是记录快照失败，
    // 绝不会把"没探到"说成"没有"。
    const rbExists = PREFLIGHT.rollback === "EXISTS";
    const rbAbsent = PREFLIGHT.rollback === "ABSENT";
    if (!rbExists && !rbAbsent) {
      log("[回滚] ⚠ 回滚能力探测无有效输出，按「可能存在」保守处理（照常尝试快照）");
    }
    rollbackState.available = rbExists || (!rbExists && !rbAbsent);
    rollbackState.probeUnknown = !rbExists && !rbAbsent;
  }

  phase("部署");
  deploy = await agent(
    `${ROLE.devops}

【第一步（部署前，必须最先做）】${rollbackState.available
      ? `执行 bash scripts/rollback.sh snapshot——这是部署【前】的镜像快照，用于部署失败时回滚。在返回摘要的【第一行】写 SNAP=<该命令的真实退出码>。快照失败也要如实回报，不得重试、不得修改脚本。`
      : `本项目未提供 scripts/rollback.sh（或探测未知），无法打快照。在返回摘要的【第一行】写 SNAP=SKIP。`}
【第二步】部署已验证产物到 staging，做健康检查，产出可复用 runbook（docs/runbook.md）。
完成后返回部署状态与 runbook 摘要（第一行必须是 SNAP=<数字> 或 SNAP=SKIP）。`,
    Object.assign({ label: "部署 staging" }, optsFor())
  );
  if (!deploy) {
    // 部署智能体无输出 = 部署未确认 = 失败。后面虽还有 health 门禁兜底，
    // 但"部署根本没执行"与"部署执行了但健康检查失败"是两种不同的故障，
    // 混为一谈会让人去查错误的根因（旧版就是只记一句"（无输出）"继续跑）。
    return {
      ok: false, at: "部署",
      reason: "DevOps 智能体无输出（部署状态未确认；部署前快照也随之中止）",
      nextAction: "确认 staging 部署是否实际执行；未执行则人工执行 deploy/install.ps1",
    };
  }
  // 从部署摘要解析快照退出码（确定性解析，不信任自述措辞）
  const snapM = /SNAP=(-?\d+|SKIP)/i.exec(String(deploy));
  if (rollbackState.available) {
    const code = snapM && snapM[1] !== "SKIP" ? parseInt(snapM[1], 10) : null;
    rollbackState.snapshotted = code === 0;
    rollbackState.detail = code === 0
      ? "部署前已打镜像快照"
      : `快照失败（exit=${code === null ? "未回报" : code}）——本次部署若失败将无法自动回滚`;
  } else {
    rollbackState.snapshotted = false;
    rollbackState.detail = "未提供 scripts/rollback.sh——回滚不可用（部署失败只能人工处理）";
  }
  log(`部署：${String(deploy).slice(0, 200)}`);
  log(`[部署] 回滚快照：${rollbackState.detail}`);

  // —— 部署门禁：真实健康检查（聚合执行器跑单脚本；环境未就绪直接暂停等人，不自举）——
  phase("部署门禁");
  let h = (await runGates(["scripts/health.sh"], "部署门禁"))[0];
  if (!h.ok) {
    const envFail = /connection refused|ECONNREFUSED|未就绪|无法连接|Failed to connect/i.test(h.failures.join(" ") + h.summary);
    if (envFail) {
      // 环境未就绪 ≠ 部署失败：服务根本没起来，没有"新版本"可回滚，
      // 自动回滚只会掩盖真正的问题（环境没装好）。故不回滚，但必须如实记录能力状态，
      // 避免 return 里 rollback 字段缺失被误读为"回滚成功"。
      rollbackState.executed = false;
      rollbackState.ok = null;
      rollbackState.detail = "环境未就绪，未部署成功——不执行回滚（无新版本可回退）。需人工执行 deploy/install.ps1";
      return {
        ok: false,
        at: "部署门禁",
        reason: `环境未就绪（${h.summary}，exit=${h.exitCode}）——按 docs/03 §6.3 暂停等人`,
        failures: h.failures,
        rollback: {
          available: rollbackState.available,
          snapshotted: rollbackState.snapshotted,
          executed: false,
          ok: null,
          detail: rollbackState.detail,
        },
        nextAction: "人工执行 deploy/install.ps1 或检查服务状态后重跑部署门禁",
      };
    }
    await agent(
      `${ROLE.devops}\n\n上一轮健康检查失败。修复启动/健康检查问题，不得放宽探针、不得跳过迁移校验。

【修复预算（硬约束）】最多 15 次工具调用；绝不自行启动整套环境来"让健康检查变绿"。

失败清单：
${h.failures.join("\n")}

失败摘要：${h.summary}（exit=${h.exitCode}）

修复后返回部署状态。`,
      Object.assign({ label: "部署修复" }, optsFor())
    );
    h = (await runGates(["scripts/health.sh"], "部署门禁重跑"))[0];
  }
  if (!h.ok) {
    // —— 部署门禁最终失败：执行真实回滚（v2.4）——
    // 此前这里只返回 nextAction 文案"自动回滚上一稳定版本"，但没有任何动作。
    // docs/01 §7、docs/03 §6.3 都承诺了自动回滚，必须真的做。
    phase("回滚");
    let rbDetail = "";
    if (rollbackState.available && rollbackState.snapshotted) {
      const rb = await agent(
        `你是回滚执行器。部署健康检查已失败，现在执行回滚。
在目录 ${ROOT} 下执行：bash scripts/rollback.sh restore
只做这一件事。如实回报真实退出码。

要求：
1. 不要修改任何脚本、不要放宽健康检查、不要试图"修好"新版本——回滚就是回到上一稳定版本。
2. 回报格式：EXIT=<数字>；随后附上命令输出的最后 10 行。`,
        Object.assign({ label: "执行回滚", phase: "回滚" }, optsFor())
      );
      const m = String(rb || "").match(/EXIT=(-?\d+)/);
      const rbCode = m ? parseInt(m[1], 10) : null;
      rollbackState.executed = true;
      rollbackState.ok = rbCode === 0;
      rbDetail = rollbackState.ok
        ? "已回滚到上一稳定版本并重启"
        : `回滚失败（exit=${rbCode === null ? "未知" : rbCode}）——需人工立即介入`;
      log(`[回滚] ${rbDetail}`);
    } else {
      rollbackState.executed = false;
      rollbackState.ok = false;
      // 三种"不可用"必须分开说：探测失败 ≠ 项目没提供脚本。
      // 旧版把两者都写成"未提供 scripts/rollback.sh"，可能给出与事实相反的解释。
      rbDetail = rollbackState.probeUnknown
        ? "回滚能力探测失败（未确认 scripts/rollback.sh 是否存在），且无可用快照——需人工介入"
        : rollbackState.available
          ? "无可回滚快照（部署前快照未成功）——需人工处理"
          : "未提供 scripts/rollback.sh——无自动回滚能力，需人工处理";
      log(`[回滚] ${rbDetail}`);
    }

    // 回滚失败比部署失败更严重：现场必须保留，且必须阻止继续自动重试
    return {
      ok: false,
      at: "部署门禁",
      reason: `${h.summary}（exit=${h.exitCode}）；回滚：${rbDetail}`,
      failures: h.failures,
      rollback: {
        available: rollbackState.available,
        snapshotted: rollbackState.snapshotted,
        executed: rollbackState.executed,
        ok: rollbackState.ok,
        detail: rbDetail,
      },
      nextAction: rollbackState.ok
        ? "已自动回滚到上一稳定版本。请人工分析本次失败根因，修复后重跑；现场日志已保留"
        : "回滚未能完成，环境可能处于不一致状态。立即人工介入：检查服务状态、保留现场日志，禁止继续自动重试",
    };
  }
  healthPassed = true;
  rollbackState.detail = rollbackState.snapshotted
    ? "部署成功；快照保留，可供后续回滚"
    : rollbackState.detail;
} else {
  deploy = "（quickfix 档：跳过 staging 部署）";
  skipped.push("部署+health门禁");
  log("[quickfix] 跳过部署与健康检查门禁");
}

// ---------- 阶段 10：交付（编排器直接汇总，不再花一次智能体调用——docs/03 §1.4）----------
phase("交付");

// v2.2 交付物存在性校验：旧版只是把文件名数组原样返回，没有任何一项被验证过，
//   而 docs/03 §6.2 把"交付物齐全"列为门禁。这里用一个低档执行器真实 `test -e`，
//   把"声称的产物"变成"已验证的产物"。
//   v2.5 修正：旧版这里写"缺失项如实列出，不阻断（交付物缺失是信息，不是门禁失败）"，
//   与 docs/03 §6.2 把"交付物齐全"列为门禁直接矛盾。现在必需项缺失 / 校验未执行都阻断。
//
// v2.3 两处修正（上一版的两个真实缺陷）：
//   ① 上一版只在 TEAM.deploy 分支里校验 → quickfix 档（最常用）门禁是空的。
//      现在所有档位都校验，但【期望清单按档位不同】：quickfix 不产出 architecture/runbook。
//   ② 上一版把 CHANGELOG.md 列为期望产物，但 5 套模板都没有它 → 每次必然"缺失"。
//      【永远红的检查会被忽略】，最后连真缺失也不看了。现在区分 required / optional：
//      required 缺失才算问题，optional 缺失只记录不告警。
const ARTIFACTS_BY_TEAM = {
  // quickfix：没有 PM/架构/部署，只应有需求（人类给）、状态、以及代码本身
  quickfix: {
    required: ["docs/pipeline-status.md"],
    optional: ["docs/requirements.md"],
  },
  // feature/full：PM + 架构 + 部署全跑，产物应齐全
  feature: {
    required: ["docs/requirements.md", "docs/architecture.md", "docs/api-spec.yaml", "docs/pipeline-status.md", "docs/runbook.md"],
    optional: ["CHANGELOG.md"],
  },
};
ARTIFACTS_BY_TEAM.full = ARTIFACTS_BY_TEAM.feature;

const ART_SPEC = ARTIFACTS_BY_TEAM[teamKey] || ARTIFACTS_BY_TEAM.feature;
const ARTIFACTS = ART_SPEC.required.concat(ART_SPEC.optional);
let artifactCheck = { checked: [], missingRequired: [], missingOptional: [], applicable: true, unverified: false };
{
  const cmdList = ARTIFACTS.map((a) => `test -e "${a}" && echo "OK ${a}" || echo "MISSING ${a}"`).join("\n");
  // v2.7：门禁脚本完整性复算并入本会话（不另开会话）。
  // 与预检采集的 PREFLIGHT.scriptsHash 同命令复算，编排器做确定性比对。
  // v2.7：git 交付也并入本会话（不另开会话）——先只读校验、后写操作，同一会话内按序执行。
  //   GIT_DELIVER 开启时才追加交付步骤；完整性比对失败的路径走不到交付步骤前就 return 了，
  //   所以"先校验后交付"的顺序由编排器的 if 判定保证，而非靠执行器自律。
  const HASH_CMD = `find scripts -type f -print0 2>/dev/null | sort -z | xargs -0 cat 2>/dev/null | sha256sum | cut -d' ' -f1`;
  const deliverOn = !!(args && args.gitDeliver);
  const deliverStamp = deliverOn ? new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14) : null;
  const deliverTag = deliverOn ? `pipeline-${teamKey}-${deliverStamp}` : null;
  const deliverDoPush = deliverOn && !!(args && args.gitPush);
  const deliverSteps = deliverOn ? `

【第二部分：git 交付（人类已显式开启 args.gitDeliver）】
D1) git add -A
D2) 先判断有无改动可提交，再决定是否 commit：
    if git diff --cached --quiet; then echo SKIP-COMMIT; else git commit -m "chore(release): ${teamKey} 档流水线交付 ${deliverStamp}" && echo OK-COMMIT || echo FAIL-COMMIT; fi
    —— 若 commit 因缺少 user.name/user.email 失败，改用：
       git -c user.name="ai-pipeline" -c user.email="ai-pipeline@local" commit -m "chore(release): ${teamKey} 档流水线交付 ${deliverStamp}"
       成功则 echo OK-COMMIT，失败则 echo FAIL-COMMIT。
    —— 绝不用 "双竖线 + true" 这类写法吞掉 commit 失败：那样会把 pre-commit 钩子拒绝、
       index.lock 残留、签名失败等真实错误一并吞掉，编排器据此认为"已提交"，
       接着把 tag 打在旧 HEAD 上，交付记录与仓库实际状态不符。
D3) 仅在 commit 成功或 SKIP-COMMIT 时执行 git tag ${deliverTag}
${deliverDoPush
  ? `D4) git push origin HEAD --tags\n    （人类已显式开启 args.gitPush，允许推送）`
  : `D4) 【不要推送】不执行任何 git push。`}

交付部分严格要求：
- ${deliverDoPush ? "允许且仅允许推送本仓库当前分支与本次 tag。" : "绝不执行 git push / gh pr create / gh release。"}
- 不切换分支、不 reset、不 force、不删除任何 tag。
- 交付回报（追加在文件末尾）：
  OK-COMMIT / SKIP-COMMIT（无改动可提交）/ FAIL-COMMIT（提交失败，需给出原因）
  OK-TAG ${deliverTag} / FAIL-TAG / SKIP-TAG
  ${deliverDoPush ? "OK-PUSH / FAIL-PUSH" : "PUSH-DISABLED"}
  最后一行写 DONE` : "";

  const ar = await agent(
    `你是交付校验执行器${deliverOn ? "兼 git 交付执行器" : ""}。在目录 ${ROOT} 下依次执行下列命令，如实回报结果。
${deliverOn ? "第一部分只读（校验），第二部分是写操作（git 交付）——严格按顺序，先完成全部校验再执行交付。" : "只做存在性检查与只读哈希计算，不创建、不修改任何文件。"}

【第一部分：产物与完整性校验（只读）】
命令清单：
${cmdList}
H) ${HASH_CMD}

要求：
1. 真实执行，逐条回报，不得臆测。
2. 产物检查返回格式：每条一行，以 "OK <路径>" 或 "MISSING <路径>" 开头。
3. 哈希命令的输出单独一行：SCRIPTS_HASH: <64位哈希>；命令失败写 SCRIPTS_HASH: ERROR。${deliverSteps}`,
    Object.assign({ label: deliverOn ? "交付校验+git交付" : "交付物校验", phase: "交付" }, optsFor())
  );
  const text = String(ar || "");
  const checked = [];
  const missingRequired = [];
  const missingOptional = [];
  for (const a of ARTIFACTS) {
    const esc = a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const isRequired = ART_SPEC.required.indexOf(a) >= 0;
    if (new RegExp(`OK\\s+${esc}`).test(text)) checked.push(a);
    else if (new RegExp(`MISSING\\s+${esc}`).test(text)) {
      if (isRequired) missingRequired.push(a); else missingOptional.push(a);
    }
  }
  // 执行器无输出/格式不符 → 不假装验证过
  const unverified = checked.length + missingRequired.length + missingOptional.length === 0;
  artifactCheck = { checked, missingRequired, missingOptional, applicable: true, unverified };
  const parts = [`${checked.length}/${ARTIFACTS.length} 项存在`];
  if (missingRequired.length) parts.push(`必需缺失 ${missingRequired.join("、")}`);
  if (missingOptional.length) parts.push(`可选缺失 ${missingOptional.join("、")}`);
  if (unverified) parts.push("（执行器无有效输出，未验证）");
  log(`[交付] 产物校验：${parts.join("；")}`);

  // —— 门禁脚本完整性比对（安全 P0，v2.7）——
  // 威胁模型：开发/修复智能体拥有全仓库写权限，若被注入或作恶，可把 lint.sh 改成
  // exit 0——门禁执行器会如实回报"真实的 0"，门禁体系被从源头瓦解，且不触发任何告警。
  // 防法：预检（编码前）采集 scripts/ 全部文件拼接哈希为基线；交付前同命令复算比对。
  // 这是编排器侧的确定性判定，不依赖任何提示词"不得篡改门禁"的口头约束。
  // 注意：预检在编码前执行，基线采集时开发尚未动工；流水线期间脚本被改动即比对失败。
  // 阈值约束：本流水线要求"门禁脚本在 run 期间不变"是铁律一的直接推论
  //   （若开发确实需要改 scripts/，那是一次独立的人工变更，应单独走流程，不该夹带在功能 run 里）。
  const hashM = /SCRIPTS_HASH:\s*([0-9a-f]{64}|ERROR)/.exec(text);
  if (PREFLIGHT.scriptsHash) {
    if (!hashM) {
      return {
        ok: false,
        at: "交付",
        reason: "门禁脚本完整性校验无结果（交付校验执行器未回报 SCRIPTS_HASH 行）——完整性未验证 ≠ 通过",
        nextAction: "重跑交付校验；若 scripts/ 确有合法变更，应独立走变更流程并重跑流水线",
      };
    }
    if (hashM[1] === "ERROR") {
      return {
        ok: false,
        at: "交付",
        reason: "门禁脚本完整性复算失败（哈希命令执行出错）——无法确认门禁未被篡改",
        nextAction: "人工检查 scripts/ 目录状态后重跑；不得在完整性未知时交付",
      };
    }
    if (hashM[1] !== PREFLIGHT.scriptsHash) {
      return {
        ok: false,
        at: "交付",
        reason: "门禁脚本完整性校验失败：scripts/ 目录内容与编码前基线不一致——门禁脚本可能在流水线期间被篡改（铁律一旁路面被触碰）",
        failures: [`基线哈希=${PREFLIGHT.scriptsHash}`, `交付时哈希=${hashM[1]}`],
        nextAction: "人工执行 git diff 确认 scripts/ 变更来源；属合法变更则独立提交后重跑流水线，属篡改则按安全事件处理",
      };
    }
    log(`[安全] 门禁脚本完整性校验通过（基线=交付时哈希一致）`);
  } else {
    // 预检没采到基线（如非 git 环境的极端情况）→ 如实标注，不冒充已校验
    log("[安全] ⚠ 预检未采集 scripts/ 哈希基线，本次完整性校验跳过（未验证 ≠ 通过，交付摘要将如实标注）");
    artifactCheck.integrityUnverified = true;
  }

  // 阻断判定（v2.5 修正）：docs/03 §6.2 把"交付物齐全"列在【门禁】列，
  // 但旧版注释单方面把它降级为"信息"，missingRequired 非空甚至 unverified 都照样 ok:true，
  // 于是这道门禁在代码里根本不存在（文档承诺了、代码没做）。
  // 现在：必需产物缺失 / 校验未执行，一律失败。optional 缺失仍只记录不阻断。
  if (unverified) {
    return {
      ok: false,
      at: "交付",
      reason: "交付物校验执行器无有效输出（校验未执行 ≠ 通过）",
      artifacts: artifactCheck,
      nextAction: "重跑交付校验；无法确认产物存在时不得交付",
    };
  }
  if (missingRequired.length > 0) {
    return {
      ok: false,
      at: "交付",
      reason: `必需交付物缺失：${missingRequired.join("、")}`,
      artifacts: artifactCheck,
      nextAction: "补齐必需产物后重跑；docs/03 §6.2 把交付物齐全列为门禁，不得跳过",
    };
  }
}

// ---------- 阶段 10.5：git 交付（v2.3 新增，P2；v2.7 并入交付校验会话）----------
// 此前"交付"只是拼一段摘要字符串——没有 commit、没有 tag、没有 PR，"交付"名不副实。
// 设计原则（铁律五：绝不碰生产）：
//   - 默认【只在本地】打 tag，**不推送、不建 PR**。推送是不可逆的对外动作，必须人类显式开启。
//   - 用 args.gitDeliver === true 才执行；默认 false = 不动仓库。
//   - 即使开启，也只做 add/commit/tag；push 需要另外显式 args.gitPush === true。
//   - 任何 git 失败都不阻断交付（交付物已产出），但如实记录状态。
//
// v2.7 token 优化：git 交付不再单派一个会话（~12K 固定注入），并入上方"交付校验"会话。
//   顺序安全性（先校验后交付）：deliverSteps 是提示词层面的"第二部分"，但真正的保险是——
//   完整性比对失败/必需产物缺失/校验无输出这三条阻断路径在校验 block 内已 return，
//   控制流保证：写操作的结果只在校验全部通过后才被解析采纳（若执行器违反顺序在校验前
//   就 commit 了，而校验随后阻断，此时编排器返回 ok:false——commit 是本地的，
//   下一次流水线重跑会覆盖 tag 名且 gitDeliver 不会被置为已交付，人工可审计处理）。
const GIT_DELIVER = !!(args && args.gitDeliver);
// v2.7：git 交付已并入交付校验会话（见上方 deliverSteps），此处只做结构化解析。
// 完整性/产物校验失败的路径在上方 block 内已 return——写操作只可能发生在校验通过之后，
// "先校验后交付"由控制流保证，不依赖提示词。
let gitDeliver = { enabled: GIT_DELIVER, pushed: false, tag: null, committed: false, note: GIT_DELIVER ? "" : "未启用（args.gitDeliver 默认 false）" };
if (GIT_DELIVER) {
  const tagName = deliverTag;
  const doPush = deliverDoPush;
  const gtext = text;
  const commitFailed = /FAIL-COMMIT/.test(gtext);
  gitDeliver = {
    enabled: true,
    // 必须显式排除 FAIL-COMMIT：旧版只匹配 OK-COMMIT，一旦执行器把失败也标了 OK，
    // 或同时输出 FAIL-COMMIT，就会误判"已提交"。
    committed: /OK-COMMIT/.test(gtext) && !commitFailed,
    tag: /OK-TAG/.test(gtext) ? tagName : null,
    pushed: /OK-PUSH/.test(gtext),
    pushRequested: doPush,
    note: commitFailed
      ? "提交失败（FAIL-COMMIT）：tag 可能打在旧 HEAD 上，请人工核对 git log"
      : /DONE/.test(gtext) ? "已完成" : "执行器输出不完整，请人工核对 git 状态",
  };
  log(`[交付] git：commit=${gitDeliver.committed} tag=${gitDeliver.tag || "无"} push=${gitDeliver.pushRequested ? gitDeliver.pushed : "未启用"}｜${gitDeliver.note}`);
}

const gateSummary = [
  `lint=${gLint.exitCode}`,
  `build=${gBuild.exitCode}`,
  `test=${gTest.exitCode}`,
  `e2e=${gE2EState === "passed" ? 0 : gE2EState === "skipped" ? "skipped(无用例)" : "?"}`,
  `perf=${perfState === "passed" ? 0 : perfState === "unknown" ? "unknown(探测失败)" : "skipped(未配置)"}`,
  ...(healthPassed !== null ? [`health=0`] : []),
].join(" ");
// 措辞修正：旧版无条件写"全部真实 exit 0"，与 e2e/perf 跳过的事实矛盾。
// 再修：perf 现在有三态，unknown（探测失败）必须与 skipped（确实没配）分开说，
//   否则"没探到"会被写成"没配置"，把未知说成已知。
const e2eTruth = gE2EState === "skipped" ? "诚实跳过（无用例）" : "通过";
const perfTruth = perfState === "passed" ? "通过"
  : perfState === "unknown" ? "探测失败（未验证，不等于通过）"
  : "诚实跳过（未配置 perf.sh）";
const gateTruth = gE2EState === "passed" && perfState === "passed"
  ? "全部真实 exit 0"
  : `lint/build/test 真实 exit 0；e2e ${e2eTruth}；perf ${perfTruth}`;
// 产物措辞：区分「验证失败」与「未验证」——上一版把 quickfix 的"不适用"说成"未验证"，误导
const artifactTruth = artifactCheck.unverified
  ? "产物未验证（校验执行器无有效输出）"
  : `${artifactCheck.checked.length}/${ARTIFACTS.length} 项存在` +
    (artifactCheck.missingRequired.length ? `，必需缺失：${artifactCheck.missingRequired.join("、")}` : "，必需项齐全") +
    (artifactCheck.missingOptional.length ? `，可选缺失：${artifactCheck.missingOptional.join("、")}` : "") +
    (artifactCheck.integrityUnverified ? "；门禁脚本完整性未校验（预检未采集基线）" : "；门禁脚本完整性校验通过");
const delivery = `交付摘要（${teamKey} 档）——改动：${changes.join(" ") || String(frontendResult || "")}；评审：${review}；测试：${testReport}；安全：${securityReport}；部署：${deploy}；门禁：${gateSummary}（${gateTruth}）；交付物：${artifactTruth}${gitDeliver.enabled ? `；git：${gitDeliver.tag ? `tag ${gitDeliver.tag}` : "未打 tag"}${gitDeliver.pushRequested ? (gitDeliver.pushed ? "，已推送" : "，推送失败") : "，未推送（本地）"}` : ""}。未执行：${skipped.join("、") || "无"}。`;

// ---------- token 度量（docs/03 §8 的三项指标，此处给出可复算的会话数）----------
// 目的：让"更省了"成为可核对的事实而不是感觉。
// 固定注入按每会话 ≈12K tokens（docs/03 §8 实测值：12.1–12.6K）估算，
// 这是【下限】——每会话的实际 input 会随轮次累积，真实值看 DSH usage 面板。
// 口径：顺利路径基线（不含任何退回修复会话）。修复会话数随失败情况变化，
//   故不预估计入——实际发生了几次修复，看 reviewRounds / codingGateRounds。
const FIXED_INJECT_PER_SESSION = 12000;
const sessionCount = (() => {
  let n = 0;
  n += 1;                                     // 预检执行器（v2.6：栈画像+git基线+perf/rollback 探测四合一）
  if (TEAM.pm) n += 1;                        // PM
  if (TEAM.architect) n += 1;                 // 架构（含拆解）
  if (TEAM.coding === "taskwise") n += tasks.length; // 开发×N
  else n += 1;                                // quickfix/parallel 开发
  n += 1;                                     // 编码门禁执行器
  // 评审：full 档多任务且 diff 超阈值 → 逐任务；小 diff 合批或单任务 → 1 个
  n += TEAM.review === "full"
    ? (TEAM.coding === "taskwise" && tasks.length > 1 && commitState.totalDiffLines !== null && commitState.totalDiffLines > REVIEW_BATCH_DIFF_LINES ? Math.max(1, tasks.length) : 1)
    : 1;
  if (TEAM.qa) n += 1;                        // QA
  n += 1;                                     // e2e 门禁执行器（v2.6：附带用例数探测，不另开会话）
  if (perfState === "passed") n += 1;         // 性能门禁执行器（仅配置了 perf.sh 时；探测已并入预检）
  if (TEAM.security) n += 1;                  // 安全
  if (TEAM.deploy) n += 2;                    // DevOps（v2.7：快照并入）+ health 门禁执行器
  if (rollbackState.executed) n += 1;         // 执行回滚（仅部署门禁最终失败时）
  n += 1;                                     // 提交状态校验（v2.3；编码后时序，不可并入预检）
  if (commitState.autoCommitted) n += 1;      // 自动补提交（仅工作区脏时发生）
  n += 1;                                     // 交付校验+完整性复算+git交付（v2.7：三者合一会话）
  // v2.7：部署前快照并入 DevOps 部署会话（原独立会话已删）；
  //   执行回滚（仅部署门禁最终失败时）仍保留独立会话——它发生在部署失败路径上，不可预合并。
  return n;
})();

return {
  ok: true,
  team: teamKey,
  pipeline: "闭环已跑通（按团队预设裁剪，v2 聚合门禁 + 局部退回）",
  gates: {
    lint: gLint.passed,
    build: gBuild.passed,
    test: gTest.passed,
    // e2e 三态：passed / skipped / failed（failed 已在上方 return，不会走到这里）
    e2e: gE2EPassed,
    e2eState: gE2EState,
    // perf 二态：passed / skipped（failed 已在上方 return）
    perf: perfState === "passed",
    perfState: perfState,
    ...(healthPassed !== null ? { health: healthPassed } : {}),
  },
  skippedPhases: skipped,
  // 技术栈画像（v2.4）：本次实际使用的目录配置，便于核对 AI 是否被限定了正确范围
  stackProfile: {
    source: STACK.source,
    stack: STACK.stack,
    frontendDirs: STACK.frontendDirs,
    backendDirs: STACK.backendDirs,
    defaultScope: STACK.defaultScope,
  },
  reviewRounds: reviewOutcome ? reviewOutcome.rounds : 0,
  codingGateRounds: coding.attempts,
  // 提交状态：评审依据是否可信（v2.3）
  commitState: {
    dirtyDetected: commitState.dirty,
    autoCommitted: commitState.autoCommitted,
    reviewBasisReliable: commitState.reliable,
  },
  gitDeliver: gitDeliver,
  // 回滚能力与执行结果（v2.4）：available=是否提供脚本；executed/ok=失败时是否真的回滚了
  rollback: rollbackState,
  delivery: delivery,
  nextAction:
    teamKey === "quickfix"
      ? "quickfix 交付：未执行 PM/架构/QA/安全/部署。若本次改动影响面超出预期（触碰契约/鉴权/存储），请用 feature 或 full 档重跑完整验证"
      : gE2EState === "skipped"
        ? "e2e 为『诚实跳过』（无用例），功能未经端到端验证——交付前请补齐 tests/e2e/ 用例；生产发布仍需人类审批"
        : "请人类在关键门禁（生产发布/最终验收）审批",
  artifacts: {
    // 从"声称的清单"改为"已校验的清单"；required 缺失才算问题，optional 仅记录
    required: ART_SPEC.required,
    optional: ART_SPEC.optional,
    verified: artifactCheck.checked,
    missingRequired: artifactCheck.missingRequired,
    missingOptional: artifactCheck.missingOptional,
    unverified: artifactCheck.unverified,
  },
  // 成本度量：会话数与固定注入下限（真实 token 看 DSH usage 面板，见 docs/03 §8）
  cost: {
    sessions: sessionCount,
    fixedInjectLowerBound: sessionCount * FIXED_INJECT_PER_SESSION,
    tasks: TEAM.coding === "taskwise" ? tasks.length : 1,
    note: "fixedInjectLowerBound 是每会话≈12K 固定注入的下限估算；真实 input 随轮次累积，需按 docs/03 §8 用 usage-sampler 采样核对",
  },
};
