# 前端 Dockerfile（React 18 + TypeScript + Vite）
# 位置：frontend/Dockerfile
# 用途：staging 隔离环境。构建产物由 Nginx 托管，并把 /api 反代到后端。
#
# v1.6.1 降权：运行阶段基于 nginx:1.27-alpine 但以非 root 跑——
#   监听 8080（非特权端口），master 与 worker 都以 nginx 用户（uid 101）运行。
#   端口映射在 compose 里改为 127.0.0.1:13000:8080，对外暴露的宿主端口不变。

# ---- 构建阶段 ----
FROM node:20-alpine AS builder
WORKDIR /app

# 先拷依赖清单，利用层缓存
COPY package.json ./
RUN npm install

# 再拷源码构建（tsc 类型检查 + vite 打包）
COPY . .
RUN npm run build

# ---- 运行阶段 ----
FROM nginx:1.27-alpine
COPY --from=builder /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

# 非 root 运行：监听 8080；pid/error 写 /tmp；uid 101（镜像自带 nginx 用户）
RUN sed -i -E 's#^[[:space:]]*pid[[:space:]]+[^;]+;#pid /tmp/nginx.pid;#' /etc/nginx/nginx.conf \
 && sed -i -E 's#^[[:space:]]*error_log[[:space:]]+[^;]+;#error_log /tmp/error.log warn;#' /etc/nginx/nginx.conf \
 && sed -i -E 's#^user[[:space:]]+[^;]+;##' /etc/nginx/nginx.conf \
 && chown -R 101:0 /var/cache/nginx /var/run \
 && chmod -R g+w /var/cache/nginx /var/run

EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8080/ >/dev/null 2>&1 || exit 1
