# syntax=docker/dockerfile:1.7
#
# OpenDesk Web 镜像（纯 Node，不含 Electron）：运行上游 Web 平台入口 src/main/web-main.ts，
# 界面经 HTTP/WebSocket 提供给浏览器。
#
#   docker build -f docker/node-web/Dockerfile -t opendesk-node-web .
#   docker run -p 8080:8080 -e OPENDESK_WEB_TOKEN=<token> -v opendesk-home:/home/opendesk opendesk-node-web
#
# 多架构：JS 构建（vite/esbuild，与架构无关）只在构建机原生架构上跑一次；
# 依赖安装（含原生模块）与 Linux 沙箱编译按目标架构进行。

ARG NODE_IMAGE=node:22-bookworm
ARG RUNTIME_IMAGE=node:22-bookworm-slim

# ── 1. JS 构建（构建机架构）────────────────────────────────
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS js-build
WORKDIR /src
ENV HUSKY=0 \
    npm_config_audit=false \
    npm_config_fund=false \
    npm_config_update_notifier=false \
    ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json .npmrc ./
COPY packages ./packages
# postinstall 需要 scripts/setup-native-modules.cjs
COPY scripts ./scripts
RUN --mount=type=cache,target=/root/.npm npm install
COPY . .
# renderer（dist/renderer）与内置插件（dist/plugins）沿用桌面构建；Web 服务入口另打成单文件
RUN npm run build:plugins \
    && OPENDESK_BUILD_SEQUENTIAL=1 NODE_OPTIONS=--max-old-space-size=6144 node scripts/build-electron.cjs \
    && node scripts/build-web-server.mjs

# ── 2. 运行依赖（目标架构）──────────────────────────────────
FROM ${NODE_IMAGE} AS deps
WORKDIR /src
ENV HUSKY=0 \
    npm_config_audit=false \
    npm_config_fund=false \
    npm_config_update_notifier=false \
    ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json .npmrc ./
COPY packages ./packages
COPY scripts ./scripts
COPY native ./native
RUN --mount=type=cache,target=/root/.npm npm install \
    && npm run build-sandbox:linux \
    && npm prune --omit=dev

# ── 3. 运行时 ──────────────────────────────────────────────
FROM ${RUNTIME_IMAGE} AS runtime
# 不需要 Xvfb / GTK / Chromium 运行库；只装 agent 常用命令行工具
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates tini \
        git curl wget procps less nano openssh-client unzip zip xz-utils jq ripgrep \
        python3 python3-pip python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    # 复用基础镜像中 uid 1000 的 node 用户，改名为 opendesk（与 Electron 版镜像一致，数据卷可通用）
    && groupmod -n opendesk node \
    && usermod -l opendesk -d /home/opendesk -m node

WORKDIR /opt/opendesk
# 源码目录结构保留：部分资源（内置技能、语言包等）按应用根目录相对路径查找
COPY . .
COPY --from=deps /src/node_modules ./node_modules
COPY --from=deps /src/native/linux/sandbox/runtime ./native/linux/sandbox/runtime
COPY --from=js-build /src/dist ./dist
COPY --from=js-build /src/packages/plugin-sdk/dist ./packages/plugin-sdk/dist
RUN install -m 755 docker/node-web/entrypoint.sh /usr/local/bin/opendesk-web \
    && install -D -m 644 docker/node-web/trust-extra-ca.sh /usr/local/lib/opendesk/trust-extra-ca.sh

ENV OPENDESK_WEB_PORT=8080 \
    OPENDESK_WEB_HOST=0.0.0.0 \
    HOME=/home/opendesk \
    NODE_ENV=production
USER opendesk
WORKDIR /home/opendesk
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
    CMD curl -fsS "http://127.0.0.1:${OPENDESK_WEB_PORT}/__opendesk/health" || exit 1
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/opendesk-web"]
