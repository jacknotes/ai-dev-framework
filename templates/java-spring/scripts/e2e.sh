#!/usr/bin/env bash
# =============================================================================
# 门禁5：集成 / UI 测试（E2E）
# 契约见 docs/04-门禁与命令契约.md：exit 0 = 通过，非 0 = 失败
# 执行：bash scripts/e2e.sh
#
# 当前状态：**占位实现**。本模板尚未内置 e2e 用例，因此脚本只做环境自检并输出指引，
#   始终以 0 退出，保证流水线可跑通。
#   注意：这里的 exit 0 是"未配置用例即跳过"的显式决策，不代表功能已验证；
#   接入真实用例后必须删掉 SKIP 分支，改由测试结果决定退出码。
#
# 接入方式（推荐 Playwright，接入后把下方 SKIP 分支替换为真实执行）：
#   1) cd frontend && npm i -D @playwright/test && npx playwright install --with-deps
#   2) 新增 tests/e2e/greeting.spec.ts，覆盖：打开首页 → 显示 "Hello from Java backend"
#   3) 先启动隔离环境：cd deploy && docker compose up -d --build
#   4) 在下方 SKIP 分支处改为：npx playwright test
# =============================================================================
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
E2E_DIR="$ROOT_DIR/tests/e2e"
PORT="${PORT:-8000}"
URL="http://localhost:${PORT}/health"

echo "==> [e2e] 集成 / UI 测试"

# ---- SKIP 分支：未配置 e2e 用例时显式跳过 ----
# 统计真实用例文件数量（排除 README 等文档占位）。
# 只看目录存在是错的：本模板 tests/e2e/ 里只有 README.md，
# 旧版据此误判"已配置 e2e"去调用 npx playwright，
# 在离线（internal 网络）环境下必然失败，掩盖真实结论（与 react-python 同款修复）。
count_specs() {
  local dir="$1"
  [[ -d "$dir" ]] || { echo 0; return; }
  find "$dir" -type f \( -name '*.spec.ts' -o -name '*.spec.js' \
                         -o -name '*.test.ts' -o -name '*.test.js' \) 2>/dev/null | wc -l | tr -d ' '
}
SPEC_COUNT="$(count_specs "$E2E_DIR")"
if [[ "$SPEC_COUNT" -eq 0 ]]; then
  echo "[e2e] 未发现 e2e 用例（tests/e2e/ 下无 *.spec.* / *.test.*），跳过（占位实现，非通过判定）"
  echo "[e2e] 注意：该跳过不代表功能已验证，交付前必须补齐真实用例（见脚本头部接入步骤）"
  # 仅做提示性连通性自检，不影响退出码
  if command -v curl >/dev/null 2>&1; then
    if curl -fsS -m 3 "$URL" >/dev/null 2>&1; then
      echo "[e2e] 环境自检：后端 ${URL} 可访问，可直接接入 e2e 用例"
    else
      echo "[e2e] 环境自检：后端 ${URL} 不可访问，请先执行 'cd deploy && docker compose up -d --build'"
    fi
  else
    echo "[e2e] 环境自检：未检测到 curl，跳过连通性探测"
  fi
  echo "[e2e] 占位执行完成（exit 0）"
  exit 0
fi
echo "[e2e] 发现 $SPEC_COUNT 个用例文件"

# ---- 已配置用例：真实执行 ----
if ! command -v npx >/dev/null 2>&1; then
  echo "!! 未检测到 npx 命令，无法执行 e2e。请安装 Node.js 20 LTS（含 npx）。" >&2
  exit 1
fi

# Playwright 需要可用的 baseURL；未注入则明确失败而不是静默跳过
# （与 react-python / dotnet 同款守卫：静默跳过会让"没配置目标"看起来像"没用例"）
if [ -z "${TEST_BASE_URL:-}" ]; then
  echo "!! 未设置 TEST_BASE_URL，无法确定被测目标" >&2
  echo "   隔离环境下应为 http://frontend（容器网络内服务名）" >&2
  exit 1
fi

echo "[e2e] 执行：npx playwright test（工作目录：$E2E_DIR，目标：${TEST_BASE_URL}）"
if ! ( cd "$E2E_DIR" && npx --no-install playwright test ); then
  echo "[e2e] 失败：存在未通过的 e2e 用例" >&2
  exit 1
fi

echo "[e2e] 通过"
exit 0
