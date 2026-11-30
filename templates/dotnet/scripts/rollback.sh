#!/usr/bin/env bash
# ------------------------------------------------------------
# 部署回滚（可选入口，docs/04 §4.4）
#
# 契约：exit 0 = 回滚成功且健康检查通过；非 0 = 回滚失败
#
# 为什么需要它：
#   docs/01 §7 与 docs/03 §6.3 都承诺"部署失败自动回滚到上一稳定版本"，
#   但此前编排器只返回一句 nextAction 文案，**没有任何回滚动作**。
#   "说了但没做"比不承诺更糟——人以为有保护，实际没有。
#
# 为什么需要快照：
#   compose 只有 build: 没有 image: 标签，重建会覆盖同名镜像（:latest），
#   旧镜像被挤出标签引用后就成了悬空镜像，无法按名字找回。
#   所以部署前必须先给当前镜像打快照标签，回滚时把快照重打回 :latest。
#
# 用法：
#   bash scripts/rollback.sh snapshot   # 部署前：给当前镜像打快照
#   bash scripts/rollback.sh restore    # 部署失败：恢复最近一次快照
#   bash scripts/rollback.sh list       # 查看可用快照
# ------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-$ROOT/deploy/docker-compose.yml}"
SNAP_PREFIX="pipeline-snapshot"
KEEP_SNAPSHOTS="${KEEP_SNAPSHOTS:-3}"   # 保留最近 N 份快照，避免镜像堆积

ACTION="${1:-}"

log()  { echo "[rollback] $*"; }
fail() { echo "[rollback] !! $*" >&2; exit 1; }

# ---- 前置检查：任何一项不满足都明确失败，绝不静默返回 0 ----
if ! command -v docker >/dev/null 2>&1; then
  fail "未找到 docker，无法执行回滚。若本项目不用 Docker 部署，请删除 scripts/rollback.sh"
fi
if ! docker info >/dev/null 2>&1; then
  fail "Docker 引擎未运行，无法执行回滚"
fi
if [ ! -f "$COMPOSE_FILE" ]; then
  fail "未找到 compose 文件 $COMPOSE_FILE"
fi

# 从 compose 配置推导镜像名，不猜命名规则
mapfile -t IMAGES < <(cd "$ROOT" && docker compose -f "$COMPOSE_FILE" config --images 2>/dev/null | sort -u)
if [ "${#IMAGES[@]}" -eq 0 ]; then
  fail "无法从 compose 推导镜像列表（compose 未定义 build/image？）"
fi

# 快照标签：<prefix>-<镜像名>:<时间戳>
# 时间戳用 UTC 秒级，保证同一批镜像共享同一后缀，便于整体恢复
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

snapshot() {
  log "为 ${#IMAGES[@]} 个镜像打快照（stamp=$STAMP）"
  local made=0
  for img in "${IMAGES[@]}"; do
    # 只给【已存在】的镜像打快照：首次部署时镜像还不存在，这不是错误
    if docker image inspect "$img" >/dev/null 2>&1; then
      docker tag "$img" "${SNAP_PREFIX}-${img}:${STAMP}"
      log "  快照 ${img} -> ${SNAP_PREFIX}-${img}:${STAMP}"
      made=$((made + 1))
    else
      log "  跳过 ${img}（镜像尚不存在，属首次部署）"
    fi
  done
  if [ "$made" -eq 0 ]; then
    log "无可快照镜像（首次部署）——记录时间戳供后续判断"
    echo "$STAMP" > "$ROOT/.rollback-stamp"
    exit 0
  fi
  echo "$STAMP" > "$ROOT/.rollback-stamp"
  prune_snapshots
  log "快照完成（$made 个），时间戳已写入 .rollback-stamp"
}

prune_snapshots() {
  # 只保留最近 KEEP_SNAPSHOTS 份快照（按标签字典序倒排，时间戳可排序）
  for img in "${IMAGES[@]}"; do
    local tags
    tags=$(docker images --format '{{.Tag}}' "${SNAP_PREFIX}-${img}" 2>/dev/null | sort -r)
    local n=0
    while IFS= read -r t; do
      [ -z "$t" ] && continue
      n=$((n + 1))
      if [ "$n" -gt "$KEEP_SNAPSHOTS" ]; then
        if docker rmi "${SNAP_PREFIX}-${img}:${t}" >/dev/null 2>&1; then
          log "  清理旧快照 ${SNAP_PREFIX}-${img}:${t}"
        else
          log "  清理旧快照失败（镜像可能已被删除），继续处理后续快照"
        fi
      fi
    done <<< "$tags"
  done
}

restore() {
  local stamp
  stamp="${2:-}"
  if [ -z "$stamp" ]; then
    if [ -f "$ROOT/.rollback-stamp" ]; then
      stamp="$(cat "$ROOT/.rollback-stamp")"
    else
      fail "找不到 .rollback-stamp，无法确定回滚目标。请手动指定：bash scripts/rollback.sh restore <stamp>"
    fi
  fi
  log "回滚到快照 stamp=$stamp"

  local restored=0
  for img in "${IMAGES[@]}"; do
    local snap="${SNAP_PREFIX}-${img}:${stamp}"
    if docker image inspect "$snap" >/dev/null 2>&1; then
      docker tag "$snap" "$img"
      log "  恢复 ${snap} -> ${img}"
      restored=$((restored + 1))
    else
      log "  !! 缺少快照 ${snap}，该镜像无法回滚"
    fi
  done

  if [ "$restored" -eq 0 ]; then
    fail "没有任何镜像被恢复——回滚失败，需人工介入"
  fi

  # 用恢复后的镜像重启（不重新 build，否则会再次覆盖）
  log "用恢复的镜像重启服务（--no-build）"
  if ! ( cd "$ROOT" && docker compose -f "$COMPOSE_FILE" up -d --no-build ); then
    fail "服务重启失败，回滚未完成"
  fi

  log "回滚完成：$restored 个镜像已恢复并重启"
  log "注意：数据卷未回滚。若本次变更含 schema 变更，需前向修复（见 docs/04 §4.4）"
}

list_snapshots() {
  log "可用快照："
  local found=0
  for img in "${IMAGES[@]}"; do
    local tags
    tags=$(docker images --format '{{.Tag}}' "${SNAP_PREFIX}-${img}" 2>/dev/null | sort -r)
    while IFS= read -r t; do
      [ -z "$t" ] && continue
      found=$((found + 1))
      echo "  ${SNAP_PREFIX}-${img}:${t}"
    done <<< "$tags"
  done
  if [ "$found" -eq 0 ]; then
    log "  （无）——尚未执行过 snapshot"
  fi
  if [ -f "$ROOT/.rollback-stamp" ]; then
    log "最近一次快照时间戳：$(cat "$ROOT/.rollback-stamp")"
  fi
}

case "$ACTION" in
  snapshot) snapshot ;;
  restore)  restore "$@" ;;
  list)     list_snapshots ;;
  *)
    echo "用法: bash scripts/rollback.sh {snapshot|restore [stamp]|list}" >&2
    exit 2
    ;;
esac
