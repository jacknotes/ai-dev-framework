// ============================================================
// AI 多智能体协同开发 —— 最小闭环编排脚本（DSH Workflow）v3
//
// 用途：串起「需求→架构→编码→评审→测试→安全→部署→交付」。
//
// 如何使用：
//   1. 在 DSH 中新建 workflow，把【本文件全部内容】粘进 script。
//   2. meta 不要写在脚本里（DSH 要求由工具的 meta 参数提供）：
//        { name: "ai-dev-pipeline",
//          description: "AI 多智能体协同开发最小闭环",
//          phases: [{title:"需求澄清"}, ...] }
//   3. args 传入：
//        { requirement: "你的需求",
//          projectRoot: "D:/path/to/project",
//          team: "quickfix" | "feature" | "full",   // 可选，默认 feature
//          scope: "frontend" | "backend" | "both",  // 可选，仅 quickfix 生效
//          tasks: [ { id: "T1", title: "...", acceptance: "...", paths: ["backend/"] } ],
//          lightModel:  { provider: "...", model: "..." }, // 执行器/汇总类低档模型（最大省钱杠杆）
//          strongModel: { provider: "...", model: "..." }  // 编码/评审类强档模型
//
// 【重要】必须在【新项目目录】打开的 agent 会话中运行（projectRoot="."）。
//   DSH 会给每个子智能体注入"会话所在目录"的 AGENTS.md 指令链——
//   在框架仓库里运行，全部子智能体都会背框架级指令，既贵又与项目无关。
//
// 团队预设路由：鉴权/密码/支付/存储、对外接口、发版前 → full；
//   常规契约功能 → feature（默认）；无契约变更的小改动 → quickfix。
// 三条铁律不因降档裁剪：真实退出码门禁 / 独立评审 / 失败退回。
//
// 历史缺陷复盘、成本度量口径、设计决策详见 docs/05 维护知识手册与 docs/03 §8。
// 本文件每个注释块只保留一行"不变式"，完整叙事外迁 docs/（脚本每次运行
// 都作为输入整体计入 token，注释瘦身 = 直接省钱）。
// ============================================================

// ---------- 可调参数 ----------
// MAX_GATE_ROUNDS = 门禁总轮数（1 次初始 + N 次修复重跑；显式总轮数防 off-by-one，docs/05）
const MAX_GATE_ROUNDS = 3;
const MAX_REVIEW_LOOP = 2;
// v2.7 评审合批阈值：全部任务 diff 行数 ≤ 此值时合为一个评审会话，省 (N-1)×12K 固定注入；
// 大 diff 仍逐任务评审（上下文有界优先于省钱）。
const REVIEW_BATCH_DIFF_LINES = 300;
const ROOT = (args && args.projectRoot) || ".";

// ---------- 模型分档 ----------
// 只执行命令、搬运文本的会话用低档；写代码、评审、定契约的会话用强档。
// light 不设置时退化：优先栈画像 light_model（PREFLIGHT.lightModel），否则跟随父会话。
// 由于预检发生在任何 agent 调用之前，用惰性求值在首次使用时读取已解析的画像。
const MODEL = {
  light: (args && args.lightModel) || null,
  strong: (args && args.strongModel) || null,
};
// 惰性读取：预检执行器带回的画像 light_model（args 显式传入优先）
let PREFLIGHT = { baseline: null, perf: "UNKNOWN", rollback: "UNKNOWN", scriptsHash: null, lightModel: null };
function optsFor(extra) {
  const o = Object.assign({}, extra || {});
  const light = MODEL.light || (PREFLIGHT && PREFLIGHT.lightModel);
  if (light) Object.assign(o, light);
  return o;
}
function optsForStrong(extra) {
  const o = Object.assign({}, extra || {});
  if (MODEL.strong) Object.assign(o, MODEL.strong);
  return o;
}

// ---------- 团队预设 ----------
// 裁剪依据 = docs/03 §1.4 切角色三条件（权限边界不同/产物形态不同/需要并行）。
// 永不裁剪：真实门禁、独立验收方（评审）、失败退回。
const TEAMS = {
  quickfix: {
    desc: "小修复档：单开发智能体 + 轻量评审；跳过 PM/架构/QA/安全/部署",
    pm: false,
    architect: false,
    tasks: false,
    coding: "single",
    review: "light",
    qa: false,
    security: false,
    deploy: false,
  },
  feature: {
    desc: "常规功能档：PM+架构+按任务编码+评审+QA+部署；跳过安全红队",
    pm: true,
    architect: true,
    tasks: true,
    coding: "taskwise",
    review: "full",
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
// lightModel 缺省告警：执行器类会话占一次 run 的 40-60%，低档模型是单价层面最大的
// 节省杠杆（远超任何提示词瘦身）——不能静默退化成强档计费。
if (!MODEL.light) {
  log("[模型分档] ⚠ args.lightModel 未配置且栈画像无 light_model：执行器类会话将按父会话（强档）模型计费");
} else {
  log(`[模型分档] 执行器类会话使用低档模型 ${MODEL.light.provider}/${MODEL.light.model}`);
}
const skipped = [];

// ---------- 入口校验：需求不能为空 ----------
// 空需求会让 PM 编造需求文档、最终交付无人要的产物；统一收口成 REQ。
const REQ = String((args && args.requirement) || "").trim();
if (!REQ) {
  return {
    ok: false,
    at: "启动",
    reason: "缺少 args.requirement（需求为空不得启动流水线）",
    nextAction: "在工具参数里提供 requirement 后重跑",
  };
}

// ---------- 预拆任务（可选）----------
// args.tasks 提供时跳过架构师拆解。paths 兜底在 STACK 画像解析之后统一做（见归一化）。
let preTasks = null;
if (args && Array.isArray(args.tasks) && args.tasks.length > 0) {
  preTasks = args.tasks.filter((t) => t && t.id && t.title);
  if (preTasks.length > 0) {
    log(`[任务] 使用外部预拆任务清单：${preTasks.map((t) => t.id).join(", ")}`);
  }
}

// ---------- 技术栈画像 ----------
// 布局写成数据（docs/stack-profile.md YAML 块），编排器读数据而非假设；
// 读不到时退化为"探测实际存在的目录"，绝不硬编码 frontend/backend。
const STACK_PROFILE_DEFAULT = {
  stack: "unknown",
  frontendDirs: ["frontend"],
  backendDirs: ["backend"],
  defaultScope: "both",
  source: "default（未读到 stack-profile.md）",
};

// ---------- 角色提示词（精简内联版；prompts/ 原文用于人工会话）----------
// 角色对照表（宪法 9 角色 ↔ 运行时 12 角色）见 docs/04 §4.1，改这里必须同步改那张表。
// 每个角色写死 token 预算：长产物落文件，短结论进上下文。
const ROLE = {
  pm: `你是产品经理智能体。阅读原始需求，产出含"可测验收标准"的需求文档，写入 docs/requirements.md。只产出文档，不写代码。
预算：文档写进文件，返回只给【验收标准清单摘要，≤200 字】。`,
  architect: `你是架构师智能体。基于 docs/requirements.md 完成技术选型、系统架构图(Mermaid)、接口契约(OpenAPI)，写入 docs/architecture.md 和 docs/api-spec.yaml。只产出设计，不写实现代码。
预算：设计写进文件，返回只给【技术选型 + 接口清单摘要，≤200 字】；任务清单用 JSON 返回（见编排器要求）。`,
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

// 门禁执行器角色：只回报、不判断——门禁不可伪造的唯一载体。
const GATE_EXECUTOR_ROLE = `你是门禁执行器。只做一件事：如实执行给定命令并回报真实退出码。
你不写代码、不修问题、不判断是否通过——你只回答"退出码是多少"。
必须真实执行，绝不臆测结果、绝不跳过、绝不用 "看起来应该通过" 代替执行。
预算：不读源码、不分析根因、不给出修复建议——那些是修复会话的职责。`;

// 门禁执行器 schema：skipped 必须执行器显式回报（禁止编排器猜 summary 关键词，
// 自然语言判据双向误判是历史反复出错的根源）；extra 承载附加只读命令的逐条输出。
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
          skipped: { type: "boolean" },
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

// e2e 扩展 schema：specCount 供编排器对 skipped 声明做确定性交叉校验
// （0 用例 → 强制 skipped；>0 → 不接受 skipped；探测失败沿用声明）。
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

// 评审结论：verdict 取代 v1 的 /驳回/ 正则（结构化判定，不猜自由文本）。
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

// e2e 附带探测：用例计数，供编排器交叉校验 skipped 声明（不新增会话）。
const E2E_PROBE_SUFFIX = `

附带探测（不计入门禁结论，仅用于编排器交叉校验 skipped 声明）：
执行 find tests/e2e -type f \\( -name '*.spec.ts' -o -name '*.spec.js' -o -name '*.test.ts' -o -name '*.test.js' \\) 2>/dev/null | wc -l
在 ran[0] 的 specCount 字段回报该数字（目录不存在或命令失败记为 UNKNOWN）。`;

// ---------- e2e 门禁（+可选 perf 合并执行）----------
// v3：scripts 数组可含 e2e.sh 与 perf.sh，一个执行器会话跑完两个门禁（省一次 ~12K 固定注入）。
// specCount 探测与 skipped 交叉校验只作用于 e2e.sh；perf 按各自 exitCode 独立判定。
async function runE2EPerfGates(stageLabel, withPerf) {
  const scripts = withPerf ? ["scripts/e2e.sh", "scripts/perf.sh"] : ["scripts/e2e.sh"];
  const scriptList = scripts.map((s) => `bash ${s}`).join("\n");
  const r = await agent(
    `${GATE_EXECUTOR_ROLE}

命令清单（按顺序执行；某条失败也继续执行后面的，不得短路）：
${scriptList}
${E2E_PROBE_SUFFIX}

严格要求：
1. 每个命令的 exitCode 必须是该命令的真实退出码；passed 判定由编排器完成，你只如实回报。
2. 每个命令 summary 一句话结论（≤30 字）；若失败，failures 里逐条列出失败的检查项或关键报错行（可先 tail 末 40 行再回报）。
3. 如果命令不存在或脚本缺失，exitCode 记为 127 或 1，并在 failures 说明（不要记 0）。
4. ran 数组必须与命令清单一一对应、顺序一致，script 字段与清单【逐字一致】（不要加 bash 前缀）。
5. skipped 字段：仅当该脚本【明确自述"跳过 / 未配置 / 未发现用例"且 exitCode=0】时填 true，其余情况一律填 false。填错等于把跳过伪装成通过。
预算：不读源码、不分析根因、不给出修复建议。`,
    Object.assign({ label: `门禁聚合:${scripts.length}项`, schema: GATES_SCHEMA_EXT, phase: stageLabel }, optsFor())
  );
  const ran = (r && Array.isArray(r.ran)) ? r.ran : null;
  if (!ran) {
    return scripts.map((s) => ({
      ok: false, script: s, stageLabel, passed: false, exitCode: -1,
      skipped: false, specCount: null, summary: "门禁执行器无结构化输出",
      failures: ["agent 未返回结构化结果"],
    }));
  }
  return scripts.map((s, i) => {
    const item = ran.find((x) => x.script === s) || ran[i];
    if (!item) {
      return { ok: false, script: s, stageLabel, passed: false, exitCode: -1,
        skipped: false, specCount: null, summary: "执行器未回报该命令",
        failures: [`缺少 ${s} 的执行结果`] };
    }
    const ok = item.exitCode === 0;
    // 交叉校验（确定性规则覆盖执行器声明，只作用于 e2e.sh）：
    const sc = (s === "scripts/e2e.sh") ? item.specCount : undefined;
    let skippedFlag = ok && item.skipped === true;
    if (ok && s === "scripts/e2e.sh") {
      if (typeof sc === "number" && sc === 0) {
        if (!skippedFlag) log(`[门禁] ⚠ 执行器未回报 skipped 但探测到 0 用例——编排器强制改判 skipped（交叉校验生效）`);
        skippedFlag = true;
      } else if (typeof sc === "number" && sc > 0 && item.skipped === true) {
        log(`[门禁] ⚠ 执行器回报 skipped 但探测到 ${sc} 个用例——编排器改判 passed（交叉校验生效）`);
        skippedFlag = false;
      }
    }
    return { ok, script: s, stageLabel, passed: ok, exitCode: item.exitCode,
      skipped: skippedFlag,
      specCount: typeof sc === "number" ? sc : null,
      summary: item.summary || "", failures: Array.isArray(item.failures) ? item.failures : [] };
  });
}

// ---------- 聚合门禁执行器 ----------
// workflow 脚本无进程权限，由一个子智能体代跑；一次调用跑完多脚本（不短路），
// passed 由每个脚本的真实 exitCode === 0 推出。extraCommands 供其它阶段搭车
// 执行只读命令（不新增会话，省 ~12K 固定注入/次），回报在 ran[0].extra。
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
    const skippedFlag = ok && item.skipped === true;
    return { ok, script: s, stageLabel, passed: ok, exitCode: item.exitCode, skipped: skippedFlag,
      summary: item.summary || "", failures: Array.isArray(item.failures) ? item.failures : [],
      extra: Array.isArray(item.extra) ? item.extra : [] };
  });
}

// 编码门禁轮：执行 + 聚合修复，返回 { results, attempts }。
// 一轮收集全部失败（lint/build/test），一个修复会话拿完整清单（不逐道重试）。
// v3：提交状态只读命令作为 extraCommands 搭在每次门禁执行上（v2 是独立会话，省 ~12K）。
//   最后一轮的 extra 反映最终状态：门禁通过后改动已落盘，时序等价于"编码后、评审前"。
function commitProbeCommands() {
  // N = 编码前基线 commit 数（预检带回）；基线未知时 N=1（采集不到就退化为保守判定）。
  const n = (PREFLIGHT.baseline !== null && typeof PREFLIGHT.baseline === "number" && PREFLIGHT.baseline >= 1)
    ? Math.max(1, PREFLIGHT.baseline) : 1;
  return [
    `git status --porcelain`,
    `git rev-list --count HEAD`,
    `git diff HEAD~${n} --stat 2>/dev/null | tail -1`,
  ];
}

async function codingGateRound(stageLabel, repairContext) {
  const scripts = ["scripts/lint.sh", "scripts/build.sh", "scripts/test.sh"];
  const probe = commitProbeCommands();
  let results = await runGates(scripts, stageLabel, probe);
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
    results = await runGates(scripts, stageLabel, probe);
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
// 驳回不终止流水线：带问题清单调修复会话后重审，上限 MAX_REVIEW_LOOP。
// 独立性不破坏：评审会话每次全新上下文，修复会话拿不到评审推理过程。
async function reviewWithLoop(reviewPrompt, label, phaseName, repairContext) {
  for (let round = 1; round <= MAX_REVIEW_LOOP + 1; round++) {
    let r = await agent(reviewPrompt, Object.assign({ label, schema: REVIEW_SCHEMA, phase: phaseName }, optsForStrong()));
    if (!r) {
      // 评审器瞬时故障：先重试评审本身（不轮修复），仍无输出才判不通过
      log(`[评审] ${label} 无结构化输出，重试一次`);
      r = await agent(reviewPrompt, Object.assign({ label: `${label}:重试`, schema: REVIEW_SCHEMA, phase: phaseName }, optsForStrong()));
    }
    if (!r) {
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
  return { verdict: "reject", issues: [], summary: "评审循环异常退出", rounds: MAX_REVIEW_LOOP + 1, review: null };
}

// ---------- 阶段 -1：预检执行器（栈画像+git基线+可选门禁探测+scripts哈希，单会话）----------
// 四件事全是"跑一两条只读命令"，合并一个会话（此前各自派会话 = 4 次 ~12K 门票）。
// light_model：栈画像可声明执行器类会话的低档模型（args.lightModel 显式传入优先）。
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

四、门禁脚本完整性基线（防篡改）：
6) 执行 find scripts -type f -print0 2>/dev/null | sort -z | xargs -0 cat 2>/dev/null | sha256sum | cut -d' ' -f1

回报格式严格如下，不要解释：
PROFILE: <找到 stack-profile.md 且含 yaml 块写 FOUND，否则写 ABSENT>
FRONTEND_DIRS: <YAML 里的 frontend_dirs 原样；无则 UNKNOWN>
BACKEND_DIRS: <YAML 里的 backend_dirs 原样；无则 UNKNOWN>
DEFAULT_SCOPE: <YAML 里的 default_scope 原样；无则 UNKNOWN>
STACK: <YAML 里的 stack 原样；无则 UNKNOWN>
LIGHT_MODEL: <YAML 里的 light_model 原样（形如 "provider/model"）；无该字段或无画像写 UNKNOWN>
EXIST_FRONTEND: <探测到 frontend 目录写 YES，否则 NO>
EXIST_BACKEND: <探测到 backend 目录写 YES，否则 NO>
BASELINE: <第3条命令输出的数字；非 git 仓库或失败写 ERROR>
PERF: <第4条输出 EXISTS 或 ABSENT；命令失败写 ERROR>
ROLLBACK: <第5条输出 EXISTS 或 ABSENT；命令失败写 ERROR>
SCRIPTS_HASH: <第6条输出的 64 位哈希；失败写 ERROR>`,
    Object.assign({ label: "预检执行器", phase: "栈画像" }, MODEL.light ? Object.assign({}, MODEL.light) : {})
  );
  const t = String(raw || "");
  const get = (k) => {
    const m = t.match(new RegExp(k + ":\\s*([^\\n]*)"));
    return m ? m[1].trim() : "";
  };
  const parseDirs = (s) => {
    // 必须剥行尾 YAML 注释（模板每行都带注释），否则解析出垃圾目录写进提示词。
    // 白名单校验：脏值说明格式没被理解 → 返回 null 走"目录探测"回退。
    if (!s || s === "UNKNOWN") return null;
    const noComment = String(s).replace(/#.*$/, "").trim();
    const inner = noComment.replace(/^\[|\]$/g, "").trim();
    if (!inner) return [];
    const parts = inner.split(/[,\s]+/).map((x) => x.replace(/^["']|["']$/g, "").trim()).filter(Boolean);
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
    const v = String(get("STACK") || "").replace(/#.*$/, "").trim();
    return v && v !== "UNKNOWN" ? v : "unknown";
  })();
  STACK.source = profileFound ? "docs/stack-profile.md" : "目录探测";

  // default_scope 同样必须剥注释，否则与 "both" 严格比较永远不等 → 静默退回推断。
  const ds = String(get("DEFAULT_SCOPE") || "").replace(/#.*$/, "").trim();
  if (ds === "frontend" || ds === "backend" || ds === "both") {
    STACK.defaultScope = ds;
  } else {
    STACK.defaultScope = STACK.frontendDirs.length && STACK.backendDirs.length
      ? "both"
      : STACK.frontendDirs.length ? "frontend"
      : STACK.backendDirs.length ? "backend" : "both";
  }

  // light_model 解析（v3）：形如 "provider/model" 或 "provider=model"，剥注释后校验。
  // 声明无效时保守回退（不设低档），并明确告警——绝不静默。
  const lmRaw = String(get("LIGHT_MODEL") || "").replace(/#.*$/, "").trim();
  if (lmRaw && lmRaw !== "UNKNOWN") {
    const lm = /^([A-Za-z0-9._\-]+)[\/=]([A-Za-z0-9._\-]+)$/.exec(lmRaw);
    if (lm) {
      PREFLIGHT.lightModel = { provider: lm[1], model: lm[2] };
      log(`[模型分档] 栈画像 light_model 生效：${lm[1]}/${lm[2]}（执行器类会话用低档）`);
    } else {
      log(`[模型分档] ⚠ 栈画像 light_model 格式无效（${lmRaw}），期望 "provider/model"——已忽略，执行器将按父会话模型计费`);
    }
  }

  // 一致性告警：画像说有某目录但实际不存在 → 明确提示，不静默
  if (profileFound) {
    if (STACK.frontendDirs.length && !exFe) log(`[栈画像] ⚠ 声明 frontend_dirs=${JSON.stringify(STACK.frontendDirs)} 但未探测到 frontend/ 目录`);
    if (STACK.backendDirs.length && !exBe) log(`[栈画像] ⚠ 声明 backend_dirs=${JSON.stringify(STACK.backendDirs)} 但未探测到 backend/ 目录`);
  }
  log(`[栈画像] 来源=${STACK.source} 栈=${STACK.stack} 前端=${JSON.stringify(STACK.frontendDirs)} 后端=${JSON.stringify(STACK.backendDirs)} 默认范围=${STACK.defaultScope}`);

  const baselineM = /^BASELINE:\s*(\d+)/m.exec(t);
  PREFLIGHT.baseline = baselineM ? parseInt(baselineM[1], 10) : null;
  const pf = (k) => {
    const m = new RegExp("^" + k + ":\\s*(\\S+)", "m").exec(t);
    return m ? m[1].trim() : "";
  };
  const normProbe = (v) => (v === "EXISTS" || v === "ABSENT") ? v : "UNKNOWN";
  PREFLIGHT.perf = normProbe(pf("PERF"));
  PREFLIGHT.rollback = normProbe(pf("ROLLBACK"));
  // scripts/ 完整性基线（安全 P0）：开发/修复对 scripts/ 有写权限，若被改成 exit 0
  // 门禁被从源头瓦解。编码前采集哈希，交付前复算比对（编排器侧确定性判定）。
  const scriptsHashM = /^SCRIPTS_HASH:\s*([0-9a-f]{64})/m.exec(t);
  PREFLIGHT.scriptsHash = scriptsHashM ? scriptsHashM[1] : null;
  log(`[预检] git 基线=${PREFLIGHT.baseline === null ? "未知" : PREFLIGHT.baseline}；perf.sh=${PREFLIGHT.perf}；rollback.sh=${PREFLIGHT.rollback}；scripts 哈希基线=${PREFLIGHT.scriptsHash ? "已采集" : "未采集（交付前无法校验完整性）"}`);
}

// ---------- 预拆任务的 paths 归一化（必须在 STACK 解析之后）----------
// 旧版预拆任务不过兜底，"只允许修改：涉及目录"等于没有约束。统一补成画像目录。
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

  // 解析架构师返回的任务清单（容错：JSON 解析失败退化为单任务，不中断流水线）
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

// ---------- 阶段 3：编码 ----------
// 编码前基线 commit 数由预检带回（PREFLIGHT.baseline）——旧版死字段 hasNewCommit 从未
// 生效的教训：没有基线就无法判断"本次是否真的新增了提交"（docs/05）。
const baselineCommitCount = PREFLIGHT.baseline;
log(`[提交] 编码前基线 commit 数=${baselineCommitCount === null ? "未知" : baselineCommitCount}`);

phase("编码");
const changes = [];   // 每个任务一段简短改动摘要（评审/门禁退回用，不注全文）
let frontendResult = null;
let backendResult = null;

if (TEAM.coding === "taskwise") {
  // 按任务迭代执行，每任务一个独立开发会话（上下文有界，功能复杂不爆上下文）。
  // 注入瘦身：架构摘要只给前 ARCH_DIGEST 字，其余让开发按需自行 read（N 任务 = N 倍浪费）。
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
} else {
  // quickfix：单开发智能体，scope 限定可触碰目录（最小权限），默认值来自栈画像。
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

// —— 编码门禁：三道真实脚本，聚合执行 + 聚合修复，提交探测作为 extra 搭车 ——
phase("编码门禁");
const coding = await codingGateRound("编码门禁", `${ROLE.fixer}\n\n本次改动摘要：\n${changes.join("\n") || String(frontendResult || "")}`);
const [gLint, gBuild, gTest] = coding.results;
const codingAbort = abortOn("编码门禁", coding.results);
if (codingAbort) return codingAbort;
log(`[门禁] 编码门禁 ${coding.attempts} 轮通过（lint=${gLint.exitCode} build=${gBuild.exitCode} test=${gTest.exitCode}）`);

// ---------- 阶段 3.5：提交状态校验（从编码门禁 extra 搭车解析，不新增会话）----------
// 为什么必须有这一步：评审用 `git diff HEAD~1` 取真实改动，依赖"开发真的做了增量提交"。
// 开发没提交时 HEAD~1 是上一次别人的改动——评审员认真评审错误对象且返回 approve（静默错误）。
// 判定全部来自门禁执行器的真实命令输出，编排器按结构化行解析，不猜措辞。
phase("提交校验");
let commitState = { dirty: null, hasNewCommit: null, autoCommitted: false, reliable: true, totalDiffLines: null };
{
  // 取门禁【最后一轮】lint 结果上的 extra（每轮都搭了 probe，最后一轮反映最终状态）。
  // results[0] 是 lint（scripts 顺序第一位）；extra 元素顺序 = commitProbeCommands() 顺序。
  // 注意：git status --porcelain 干净时输出是空字符串（不是 MISSING）——
  //   只有 extra 数组缺失/不足 3 项才判"状态未知"，空串本身 = 工作区干净。
  const lastLint = coding.results[0];
  const extra = Array.isArray(lastLint && lastLint.extra) ? lastLint.extra : [];
  const probeOk = extra.length >= 3;
  const statusLine = String(extra[0] || "").trim();
  const countRaw = String(extra[1] || "").trim();
  const dsLine = String(extra[2] || "").trim();
  const commitCount = /^\d+$/.test(countRaw) ? parseInt(countRaw, 10) : null;
  commitState.dirty = !probeOk ? null : (statusLine ? true : false);
  commitState.commitCount = commitCount;
  // 本次流水线全部改动的 diff 行数（insertions+deletions），供评审合批判定。
  // 采集不到（extra 缺失/格式不符/工作区脏）记 null → 合批判定退化为逐任务评审（保守）。
  const insM = /(\d+)\s+insertions?\(\+\)/.exec(dsLine);
  const delM = /(\d+)\s+deletions?\(-\)/.exec(dsLine);
  commitState.totalDiffLines = (probeOk && commitState.dirty === false && (insM || delM))
    ? (insM ? parseInt(insM[1], 10) : 0) + (delM ? parseInt(delM[1], 10) : 0)
    : null;
  if (!probeOk) {
    commitState.reliable = false;
    log("[提交] ⚠ 门禁执行器未回报提交探测结果（extra 缺失）——提交状态未验证");
  }
  log(`[提交] 工作区${commitState.dirty === true ? "有未提交改动" : commitState.dirty === false ? "干净" : "状态未知"}；commit 总数=${commitCount === null ? "未知" : commitCount}；本次 diff 行数=${commitState.totalDiffLines === null ? "未知" : commitState.totalDiffLines}`);

  // 工作区脏 → 评审的 HEAD~1 会漏掉未提交部分，自动补一次提交（低风险：把已有改动落盘）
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

  // —— 本次是否真的新增了提交 ——（必须在自动补提交之后再比，否则编排器补的提交被误判为开发没提交）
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
// 评审员用 git 命令自取真实改动：既拿到真实 diff 又不把 diff 全文注入上下文（省 token 且更准）。
// 要求开发会话增量提交（ROLE.developer），每个任务恰好一个 commit 可评审。
const DIFF_RULE = `【如何看改动】用 git 命令自行获取本次改动，不要通读全仓库：
- 优先：git diff HEAD~1 --stat 看范围，再 git diff HEAD~1 看具体改动
- 若本任务跨多个提交：git log --oneline -5 找到范围后 git diff <base>..HEAD
- 只 read 与本次改动直接相关的文件，不要扫全仓库
${commitState.reliable ? "" : "⚠ 注意：编排器未能确认工作区已全部提交，`git diff HEAD~1` 可能不包含未提交的改动。若 diff 为空或明显不符，请改用 `git status` + 直接 read 相关文件来评审，并在 summary 中注明。"}`;
if (TEAM.review === "full") {
  // 逐任务评审：每会话只看一个任务的改动（上下文有界 + 可归因）；
  // 小 diff 合批（低于阈值）：省 (N-1)×12K 固定注入且消除串行等待，问题用 taskId 归因。
  // 独立性不受影响：评审会话仍是全新上下文的独立实例，与开发会话隔离。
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
      // 合并结论：任一任务 reject 即整体 reject；taskId 独立字段标注归属（防被 file 覆盖）。
      if (per.verdict === "reject") {
        reviewOutcome = {
          verdict: "reject",
          issues: reviewOutcome.issues.concat((per.issues || []).map((i) => Object.assign({}, i, { taskId: t.id }))),
          summary: (reviewOutcome.summary ? reviewOutcome.summary + "；" : "") + `${t.id}: ${per.summary}`,
          rounds: Math.max(reviewOutcome.rounds, per.rounds),
          review: per.review,
        };
        break; // 有 Critical/High 未清，后面任务等修复后重跑
      }
      reviewOutcome.issues = reviewOutcome.issues.concat((per.issues || []).map((i) => Object.assign({}, i, { taskId: t.id })));
      reviewOutcome.summary += (reviewOutcome.summary ? "；" : "") + `${t.id}: ${per.summary}`;
      reviewOutcome.rounds = Math.max(reviewOutcome.rounds, per.rounds);
    }
  } else if (TEAM.coding === "taskwise" && tasks.length > 1) {
    // —— 小 diff 合批评审 ——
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
  // 验收角色无输出 = 验收未执行 = 失败（与 PM/架构/开发一致，绝不放行）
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

// —— 验收门禁 + 性能门禁（v3：有 perf.sh 时两道门禁同一执行器会话，省 ~12K）——
// 所有档位都跑 e2e：脚本在无用例时明确跳过（exit 0 但注明"跳过≠通过"）。
// perf.sh 存在（预检探明）→ 同会话真实执行；不存在 → 诚实跳过，标注"未配置"。
// 性能门禁不能做成第 6 个必需入口（docs/04 §2 五入口契约不可增删），可选脚本即可插拔。
phase("验收门禁");
const perfExists = PREFLIGHT.perf === "EXISTS";
const e2ePerfResults = await runE2EPerfGates("验收门禁", perfExists);
const gE2E = e2ePerfResults[0];
const perfGateResult = perfExists ? e2ePerfResults[1] : null;
if (!gE2E.ok) {
  // e2e 失败退回：先让测试智能体按失败清单修一轮（绝不改断言变绿）。
  // 修复预算 + 环境护栏：e2e 失败典型根因是 staging 未启动（实测 91 请求/7.9M tokens 教训），
  // 修复智能体不允许自举环境——那属于 deploy/install.ps1 的人类确认流程。
  const failLines = gE2E.failures.join("\n");
  // 只认【连接层】信号。"健康检查"是业务词：/health 断言失败会被伪装成环境问题，
  // 真实缺陷被丢给人工——业务词不得用于判定环境状态。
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
  // 重跑只验 e2e（perf 未失败不需重跑，重跑既浪费又可能引入无关失败）
  const retry = (await runE2EPerfGates("验收门禁重跑", false))[0];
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
const e2eSkipped = gE2E.skipped === true;
const gE2EState = e2eSkipped ? "skipped" : "passed";
const gE2EPassed = gE2EState === "passed";
if (e2eSkipped) {
  log(`[门禁] e2e 诚实跳过（exit=0 但无用例）——不计入"通过"，交付摘要标注 skipped`);
}

// ---------- 阶段 5.5：性能门禁判定（命令已在验收门禁会话执行，这里只做阻断判定）----------
// 三态：EXISTS→passed/failed；ABSENT→skipped；UNKNOWN（预检失败）→unknown，绝不冒充"未配置"。
phase("性能门禁");
let perfState = "skipped";
let perfDetail = "未配置 scripts/perf.sh（可选入口，跳过不等于通过）";
if (perfExists) {
  const pr = perfGateResult;
  if (pr && pr.ok) {
    perfState = "passed";
    perfDetail = pr.summary || "通过";
    log(`[门禁] 性能门禁通过（exit=0）`);
  } else {
    const failures = (pr && Array.isArray(pr.failures)) ? pr.failures : [];
    const summary = pr ? pr.summary : "性能门禁无结果";
    const exitCode = pr ? pr.exitCode : -1;
    const envFail = /connection refused|ECONNREFUSED|未就绪|无法连接|Failed to connect|k6.*not found/i
      .test(failures.join(" ") + summary);
    if (envFail) {
      // 环境未就绪不自动自举，暂停等人（与 e2e/health 同策略）
      return {
        ok: false,
        at: "性能门禁",
        reason: `环境未就绪（${summary}，exit=${exitCode}）——按 docs/03 §6.3 暂停等人，不自动自举环境`,
        failures,
        nextAction: "人工执行 deploy/install.ps1 或确认压测目标可达后重跑；性能门禁不达标不得交付",
      };
    }
    return {
      ok: false,
      at: "性能门禁",
      reason: `${summary}（exit=${exitCode}）`,
      failures,
      nextAction: "性能指标不达标：退回优化后重跑，或调整 scripts/perf.sh 的阈值（须有依据，不得为变绿而放宽）",
    };
  }
} else if (PREFLIGHT.perf === "ABSENT") {
  log("[门禁] 性能门禁：未配置 scripts/perf.sh，诚实跳过（不计为通过）");
} else {
  // 预检没探明（UNKNOWN）：不冒充"未配置"，如实标注
  perfState = "unknown";
  perfDetail = "性能门禁探测失败（未确认 scripts/perf.sh 是否存在）——未验证，不等于通过";
  log(`[门禁] ⚠ 性能门禁探测无有效输出，记为 unknown（未验证，不计入通过）`);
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
    // 无输出 = 扫描未执行 = 失败（不能视为 0 Critical/High）
    return {
      ok: false, at: "安全测试",
      reason: "安全智能体无输出（扫描未执行，不得视为 0 Critical/High）",
      nextAction: "重跑 full 档或人工补扫；鉴权/支付/存储变更未经安全验收不得交付",
    };
  }
  // 编排器侧真实解析结论（docs/03 §6.2 门禁必须在代码里存在，不能只有文档承诺）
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
  // —— 部署前快照 ——
  // compose 只有 build: 没有 image: 标签，重建会覆盖 :latest——没有快照就没有可回滚对象。
  // 快照并入 DevOps 部署会话（原独立会话已删）；rollback.sh 探测未知时按保守处理：
  // 当作可能存在照常尝试快照——绝不把"没探到"说成"没有"。
  {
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
    // 部署智能体无输出 = 部署未确认 = 失败（与"部署了但健康检查失败"是两种故障，分开归因）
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

  // —— 部署门禁：真实健康检查（聚合执行器跑单脚本；环境未就绪直接暂停等人）——
  phase("部署门禁");
  let h = (await runGates(["scripts/health.sh"], "部署门禁"))[0];
  if (!h.ok) {
    const envFail = /connection refused|ECONNREFUSED|未就绪|无法连接|Failed to connect/i.test(h.failures.join(" ") + h.summary);
    if (envFail) {
      // 环境未就绪 ≠ 部署失败：服务没起来就没有"新版本"可回滚，自动回滚只会掩盖真问题。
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
    // —— 部署门禁最终失败：执行真实回滚（docs/01 §7、docs/03 §6.3 承诺了就必须做）——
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
      // 三种"不可用"必须分开说：探测失败 ≠ 项目没提供脚本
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

// ---------- 阶段 10：交付（编排器直接汇总，不花智能体调用）----------
phase("交付");

// 交付物存在性校验：必需项缺失 / 校验未执行都阻断（docs/03 §6.2 把"交付物齐全"列为门禁）。
// 区分 required / optional：永远红的检查会被忽略（旧版 CHANGELOG 教训），optional 缺失只记录。
const ARTIFACTS_BY_TEAM = {
  quickfix: {
    required: ["docs/pipeline-status.md"],
    optional: ["docs/requirements.md"],
  },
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
  // 完整性复算、git 交付并入本会话（省 ~12K×2）。
  // "先校验后交付"由编排器控制流保证：阻断路径在本 block 内 return，写操作结果
  // 只在校验全部通过后才被解析采纳，不依赖执行器自律。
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

  // —— 门禁脚本完整性比对（安全 P0）——
  // 威胁模型：开发/修复对 scripts/ 有写权限，可把 lint.sh 改成 exit 0 让门禁被从源头瓦解。
  // 防法：预检采集哈希基线，交付前复算比对——编排器侧确定性判定，不靠提示词口头约束。
  // 阈值约束："门禁脚本在 run 期间不变"是铁律一的直接推论（合法变更应独立走流程）。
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
    // 预检没采到基线 → 如实标注，不冒充已校验
    log("[安全] ⚠ 预检未采集 scripts/ 哈希基线，本次完整性校验跳过（未验证 ≠ 通过，交付摘要将如实标注）");
    artifactCheck.integrityUnverified = true;
  }

  // 阻断判定：必需产物缺失 / 校验未执行，一律失败（docs/03 §6.2 门禁列承诺）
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

// ---------- 阶段 10.5：git 交付结果解析（写操作已并入交付校验会话）----------
// 默认只在本地打 tag；push 是不可逆的对外动作，需另外显式 args.gitPush === true（铁律五）。
const GIT_DELIVER = !!(args && args.gitDeliver);
let gitDeliver = { enabled: GIT_DELIVER, pushed: false, tag: null, committed: false, note: GIT_DELIVER ? "" : "未启用（args.gitDeliver 默认 false）" };
if (GIT_DELIVER) {
  const tagName = deliverTag;
  const doPush = deliverDoPush;
  const commitFailed = /FAIL-COMMIT/.test(text);
  gitDeliver = {
    enabled: true,
    // 必须显式排除 FAIL-COMMIT：执行器把失败也标 OK 或同时输出两者时，不能误判"已提交"
    committed: /OK-COMMIT/.test(text) && !commitFailed,
    tag: /OK-TAG/.test(text) ? tagName : null,
    pushed: /OK-PUSH/.test(text),
    pushRequested: doPush,
    note: commitFailed
      ? "提交失败（FAIL-COMMIT）：tag 可能打在旧 HEAD 上，请人工核对 git log"
      : /DONE/.test(text) ? "已完成" : "执行器输出不完整，请人工核对 git 状态",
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
// 措辞必须与事实一致：跳过/探测失败绝不写成"全部真实 exit 0"（旧版矛盾措辞教训）
const e2eTruth = gE2EState === "skipped" ? "诚实跳过（无用例）" : "通过";
const perfTruth = perfState === "passed" ? "通过"
  : perfState === "unknown" ? "探测失败（未验证，不等于通过）"
  : "诚实跳过（未配置 perf.sh）";
const gateTruth = gE2EState === "passed" && perfState === "passed"
  ? "全部真实 exit 0"
  : `lint/build/test 真实 exit 0；e2e ${e2eTruth}；perf ${perfTruth}`;
// 产物措辞：区分「验证失败」与「未验证」
const artifactTruth = artifactCheck.unverified
  ? "产物未验证（校验执行器无有效输出）"
  : `${artifactCheck.checked.length}/${ARTIFACTS.length} 项存在` +
    (artifactCheck.missingRequired.length ? `，必需缺失：${artifactCheck.missingRequired.join("、")}` : "，必需项齐全") +
    (artifactCheck.missingOptional.length ? `，可选缺失：${artifactCheck.missingOptional.join("、")}` : "") +
    (artifactCheck.integrityUnverified ? "；门禁脚本完整性未校验（预检未采集基线）" : "；门禁脚本完整性校验通过");
const delivery = `交付摘要（${teamKey} 档）——改动：${changes.join(" ") || String(frontendResult || "")}；评审：${review}；测试：${testReport}；安全：${securityReport}；部署：${deploy}；门禁：${gateSummary}（${gateTruth}）；交付物：${artifactTruth}${gitDeliver.enabled ? `；git：${gitDeliver.tag ? `tag ${gitDeliver.tag}` : "未打 tag"}${gitDeliver.pushRequested ? (gitDeliver.pushed ? "，已推送" : "，推送失败") : "，未推送（本地）"}` : ""}。未执行：${skipped.join("、") || "无"}。`;

// ---------- token 度量（docs/03 §8 的三项指标，可复算的会话数）----------
// 固定注入按每会话 ≈12K（docs/03 §8 实测 12.1–12.6K）估算，是下限；真实值看 usage 面板。
// 口径：顺利路径基线（不含任何退回修复会话——修复次数看 reviewRounds / codingGateRounds）。
const FIXED_INJECT_PER_SESSION = 12000;
const sessionCount = (() => {
  let n = 0;
  n += 1;                                     // 预检执行器（四合一）
  if (TEAM.pm) n += 1;                        // PM
  if (TEAM.architect) n += 1;                 // 架构（含拆解）
  if (TEAM.coding === "taskwise") n += tasks.length; // 开发×N
  else n += 1;                                // quickfix 开发
  n += 1;                                     // 编码门禁执行器（含 commit 探测搭车 + diffstat 采集）
  n += 1;                                     // 评审（逐任务或合批，此口径按 1 计）
  if (TEAM.qa) n += 1;                        // QA
  n += 1;                                     // e2e+perf 门禁执行器（v3 合并）
  if (TEAM.security) n += 1;                  // 安全
  if (TEAM.deploy) n += 2;                    // DevOps（快照并入）+ health 门禁
  n += 1;                                     // 交付校验+完整性复算+git交付（三合一）
  return n;
})();

return {
  ok: true,
  team: teamKey,
  pipeline: "闭环已跑通（按团队预设裁剪，聚合门禁 + 局部退回）",
  gates: {
    lint: gLint.passed,
    build: gBuild.passed,
    test: gTest.passed,
    // e2e/perf 三态：passed / skipped / failed（failed 已在上方 return，不会走到这里）
    e2e: gE2EPassed,
    e2eState: gE2EState,
    perf: perfState === "passed",
    perfState: perfState,
    ...(healthPassed !== null ? { health: healthPassed } : {}),
  },
  skippedPhases: skipped,
  stackProfile: {
    source: STACK.source,
    stack: STACK.stack,
    frontendDirs: STACK.frontendDirs,
    backendDirs: STACK.backendDirs,
    defaultScope: STACK.defaultScope,
  },
  reviewRounds: reviewOutcome ? reviewOutcome.rounds : 0,
  codingGateRounds: coding.attempts,
  commitState: {
    dirtyDetected: commitState.dirty,
    autoCommitted: commitState.autoCommitted,
    reviewBasisReliable: commitState.reliable,
  },
  gitDeliver: gitDeliver,
  rollback: rollbackState,
  delivery: delivery,
  nextAction:
    teamKey === "quickfix"
      ? "quickfix 交付：未执行 PM/架构/QA/安全/部署。若本次改动影响面超出预期（触碰契约/鉴权/存储），请用 feature 或 full 档重跑完整验证"
      : gE2EState === "skipped"
        ? "e2e 为『诚实跳过』（无用例），功能未经端到端验证——交付前请补齐 tests/e2e/ 用例；生产发布仍需人类审批"
        : "请人类在关键门禁（生产发布/最终验收）审批",
  artifacts: {
    required: ART_SPEC.required,
    optional: ART_SPEC.optional,
    verified: artifactCheck.checked,
    missingRequired: artifactCheck.missingRequired,
    missingOptional: artifactCheck.missingOptional,
    unverified: artifactCheck.unverified,
  },
  cost: {
    sessions: sessionCount,
    fixedInjectLowerBound: sessionCount * FIXED_INJECT_PER_SESSION,
    tasks: TEAM.coding === "taskwise" ? tasks.length : 1,
    lightModel: MODEL.light ? `${MODEL.light.provider}/${MODEL.light.model}` : (PREFLIGHT.lightModel ? `${PREFLIGHT.lightModel.provider}/${PREFLIGHT.lightModel.model}（来自栈画像）` : "未配置"),
    note: "fixedInjectLowerBound 是每会话≈12K 固定注入的下限估算；真实 input 随轮次累积，需按 docs/03 §8 用 usage-sampler 采样核对",
  },
};
