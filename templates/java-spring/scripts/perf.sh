#!/usr/bin/env bash
# ------------------------------------------------------------
# 可选门禁：性能（性能门禁，docs/04 §2 可选入口）
# 契约：exit 0 = 达标；非 0 = 不达标或无法执行
#
# 为什么是"可选入口"而不是第 6 个必需入口：
#   五入口契约的存在理由是"新增技术栈只实现 5 个脚本，编排器零改动"。
#   把性能做成必需入口，没有压测工具链的栈就永远无法通过，会逼人写假脚本。
#   所以：有这个脚本 → 真实退出码判定；没有 → 编排器诚实跳过（跳过≠通过）。
#
# 判定依据：k6 的 thresholds（在 tests/performance/load-test.js 里定义）
#   不达标时 k6 自身以非 0 退出，本脚本如实透传该退出码。
# ------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PERF_DIR="$ROOT/tests/performance"
SCRIPT="$PERF_DIR/load-test.js"

# 被测目标：隔离环境内的服务地址（绝不压生产）
# java-spring 后端经 compose 发布在 127.0.0.1:18080（容器内 8000）
BASE_URL="${API_BASE_URL:-http://127.0.0.1:18080}"

echo "==> [perf] 性能门禁（k6）"
echo "    目标：${BASE_URL}"
echo "    用例：${SCRIPT}"

# ---- 前置检查：任何一项不满足都明确失败，绝不静默返回 0 ----
if [ ! -f "$SCRIPT" ]; then
  echo "!! 未找到性能用例 $SCRIPT" >&2
  echo "   若本项目暂不需要性能门禁，请删除 scripts/perf.sh（编排器会自动跳过）" >&2
  exit 1
fi

if ! command -v k6 >/dev/null 2>&1; then
  echo "!! 未找到 k6，无法执行性能门禁" >&2
  echo "   安装：https://k6.io/docs/get-started/installation/" >&2
  echo "   或在 Docker 中运行：docker run --rm -i grafana/k6 run -" >&2
  exit 1
fi

# 绝不压生产：对非本地目标做一次显式确认闸门
case "$BASE_URL" in
  *localhost*|*127.0.0.1*|*://backend*|*://frontend*)
    : ;;  # 本地/容器内服务名，允许
  *)
    echo "!! 目标 ${BASE_URL} 不像隔离环境地址。" >&2
    echo "   本框架铁律：所有压测只打一次性 staging，绝不压生产。" >&2
    echo "   如确认该地址为隔离环境，请显式设置 PERF_ALLOW_REMOTE=1。" >&2
    if [ "${PERF_ALLOW_REMOTE:-0}" != "1" ]; then
      exit 1
    fi
    ;;
esac

# ---- 真实执行：退出码即结论 ----
echo "==> [perf] k6 run --vus ${PERF_VUS:-50} --duration ${PERF_DURATION:-30s}"
if ( cd "$PERF_DIR" && API_BASE_URL="$BASE_URL" k6 run \
      --vus "${PERF_VUS:-50}" --duration "${PERF_DURATION:-30s}" "$SCRIPT" ); then
  echo "[perf] 通过：性能指标达标"
  exit 0
else
  code=$?
  echo "[perf] 失败：性能指标未达标（k6 exit=${code}）" >&2
  echo "   阈值定义见 tests/performance/load-test.js 的 options.thresholds" >&2
  echo "   不得为让门禁变绿而放宽阈值——阈值变更必须有依据并记录" >&2
  exit "$code"
fi
