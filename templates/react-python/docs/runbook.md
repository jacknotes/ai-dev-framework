# 运维实施文档（Runbook）— React + Python 模板

> 判据：**任何人不看对话、只读本仓库，能否从零重建环境？** 不能，就是没交付。

## 1. 环境架构（dev / staging / prod）

| 环境 | 用途 | 数据 | 凭证 | 生命周期 |
|---|---|---|---|---|
| dev | 本地开发自测 | 内存/SQLite | 无 | 常驻 |
| staging | 隔离测试（功能/安全/性能/UI） | 合成数据，tmpfs | 仅测试凭证 | 一次性，用完即销毁 |
| prod | 生产 | 真实数据 | 生产密钥 | 常驻，**只读禁地** |

## 2. 依赖与前置条件

| 依赖 | 版本 | 校验命令 |
|---|---|---|
| Docker + Compose | ≥ 24 | `docker --version` |
| Node.js | ≥ 20 | `node -v` |
| Python | ≥ 3.12 | `python --version` |

## 3. 构建步骤（可复现命令）

```bash
# 前端
cd frontend && npm ci && npm run build

# 后端
cd backend && python -m venv .venv && pip install -r requirements.txt

# 统一门禁入口（契约见 docs/04）
bash scripts/lint.sh
bash scripts/build.sh
bash scripts/test.sh
```

## 4. 部署步骤（含回滚）

```bash
# 部署到隔离环境
cd deploy && docker compose up -d --build

# 健康检查
PORT=8000 bash scripts/health.sh

# 回滚：销毁重建（隔离环境无状态，回滚 = 重来）
docker compose down -v && docker compose up -d --build
```

### 4.1 自动化回滚（推荐，`scripts/rollback.sh`）

上面"销毁重建"能恢复可用状态，但**回不到上一个版本**——它只是重新构建当前代码。
要真正回退到上一稳定版本，用镜像快照：

```bash
# 部署【前】：给当前镜像打快照（编排器会自动做这一步）
bash scripts/rollback.sh snapshot

# 部署失败时：恢复到最近一次快照并重启（不重新构建）
bash scripts/rollback.sh restore

# 查看可用快照
bash scripts/rollback.sh list
```

> **为什么需要快照**：`docker-compose.yml` 只有 `build:` 没有 `image:` 标签，镜像都是 `:latest`。
> 重建会覆盖同名镜像，旧镜像失去标签引用后无法按名字找回。
> 快照就是给旧镜像一个可寻址的名字（`pipeline-snapshot-<镜像>:<时间戳>`）。
>
> **限制**：只回滚镜像，**不回滚数据卷**。若本次变更含 schema 变更，需前向修复，
> 不能"回滚镜像 + 不回滚 schema"。默认保留最近 3 份快照。

## 5. 健康检查与监控指标

| 指标 | 阈值 | 采集方式 |
|---|---|---|
| `/health` 状态码 | 200 | `scripts/health.sh` |
| 启动就绪时间 | < 30s | 健康检查重试次数 |
| 容器内存 | < 512M | `docker stats` |

## 6. 故障排查手册

| 现象 | 可能原因 | 处置 |
|---|---|---|
| 健康检查一直失败 | 端口占用 / 依赖未起 | 查 `docker compose logs backend` |
| 前端 502 | nginx 反代后端未就绪 | 确认 `depends_on` 与 healthcheck |
| 构建失败 | 依赖漂移 | 用锁文件重装（`npm ci`） |

## 7. 备份与恢复

隔离环境**不备份**（数据在 tmpfs，重启即清空，这是设计意图）。
生产备份策略由生产 runbook 单独维护，**不得复用本文件的测试凭证**。

## 8. 凭证与权限清单（分级）

| 凭证 | 使用环境 | 存放位置 | 备注 |
|---|---|---|---|
| `TEST_DB_PASSWORD` | 仅 staging | compose 默认值 | 测试专用，非真实密码 |
| 生产密钥 | 仅 prod | 生产 secrets | **绝不注入测试流水线** |
