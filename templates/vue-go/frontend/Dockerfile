# 前端 Dockerfile（Vue 3 + Vite）
# 用途：staging 隔离环境使用。构建产物用 Nginx 托管，反向代理 /api 到后端。
#
# v1.6.1 降权：运行阶段基于 nginx:1.27-alpine 但以非 root 跑——
#   监听 8080（非特权端口），master 与 worker 都以 nginx 用户（uid 101）运行。
#   端口映射在 compose 里改为 127.0.0.1:13000:8080，对外暴露的宿主端口不变。

# ---- 构建阶段 ----
FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json ./
RUN npm install
COPY . .
RUN npm run build

# ---- 运行阶段：Nginx 托管静态产物 ----
FROM nginx:1.27-alpine
COPY --from=builder /app/dist /usr/share/nginx/html
# 反向代理 /api 到后端服务（隔离网络内）
COPY nginx.conf /etc/nginx/conf.d/default.conf

# 非 root 运行：监听 8080；pid/error 写 /tmp；uid 101（镜像自带 nginx 用户）
RUN sed -i -E 's#^[[:space:]]*pid[[:space:]]+[^;]+;#pid /tmp/nginx.pid;#' /etc/nginx/nginx.conf \
 && sed -i -E 's#^[[:space:]]*error_log[[:space:]]+[^;]+;#error_log /tmp/error.log warn;#' /etc/nginx/nginx.conf \
 && sed -i -E 's#^user[[:space:]]+[^;]+;##' /etc/nginx/nginx.conf \
 && chown -R 101:0 /var/cache/nginx /var/run \
 && chmod -R g+w /var/cache/nginx /var/run

EXPOSE 8080
