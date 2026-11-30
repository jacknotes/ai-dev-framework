# 前端 Dockerfile（React + Vite）
# 用途：staging 隔离环境。构建产物由 Nginx 托管，反代 /api 到后端。
#
# v1.6.1 降权：运行阶段基于 nginx:1.27-alpine 但以非 root 跑——
#   监听 8080（非特权端口），master 与 worker 都以 nginx 用户（uid 101）运行。
#   端口映射在 compose 里改为 127.0.0.1:13000:8080，对外暴露的宿主端口不变。

FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json ./
RUN npm install
COPY . .
RUN npm run build

FROM nginx:1.27-alpine
COPY --from=builder /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

# 非 root 运行：
#   1. 监听端口改 8080（>1024 无需 CAP_NET_BIND_SERVICE）；
#   2. nginx.conf 顶层 pid/error 指向 /tmp（运行期唯一可写目录，compose 以 tmpfs 挂载）；
#   3. 以 uid 101（镜像自带的 nginx 用户）运行，master/worker 全程非 root。
RUN sed -i -E 's#^[[:space:]]*pid[[:space:]]+[^;]+;#pid /tmp/nginx.pid;#' /etc/nginx/nginx.conf \
 && sed -i -E 's#^[[:space:]]*error_log[[:space:]]+[^;]+;#error_log /tmp/error.log warn;#' /etc/nginx/nginx.conf \
 && sed -i -E 's#^user[[:space:]]+[^;]+;##' /etc/nginx/nginx.conf \
 && chown -R 101:0 /var/cache/nginx /var/run \
 && chmod -R g+w /var/cache/nginx /var/run

EXPOSE 8080
