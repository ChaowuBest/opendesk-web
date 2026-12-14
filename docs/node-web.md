# 纯 Node Web 部署（不含 Electron）

上游 Web 平台（`src/main/web-main.ts`）的部署方式：一个 Node 进程同时提供界面（HTTP）和 IPC（WebSocket `/channel`），
浏览器直接访问，不需要 Electron、Xvfb 或 Chromium。

## 构建与运行

```bash
npm run build                 # 产出 dist/renderer 与内置插件
npm run build:web-server      # 产出 dist/web-server/opendesk-web.mjs
OPENDESK_WEB_TOKEN=<令牌> node dist/web-server/opendesk-web.mjs --host 0.0.0.0 --port 8080
```

浏览器打开 `http://<主机>:8080/?token=<令牌>`；令牌写入 HttpOnly Cookie 后地址栏里的令牌会被去掉。

镜像：`docker build -f docker/node-web/Dockerfile -t opendesk-node-web .`，入口 `opendesk-web`，
参数原样传给 web-main。

## 配置

| 环境变量                    | 命令行               | 说明                                         |
| --------------------------- | -------------------- | -------------------------------------------- |
| `OPENDESK_WEB_HOST`         | `--host`             | 监听地址，镜像默认 `0.0.0.0`                 |
| `OPENDESK_WEB_PORT`         | `--port`             | 监听端口，镜像默认 `8080`                    |
| `OPENDESK_WEB_TOKEN`        | `--token`            | 访问令牌；未设置时任何能访问端口的人都能使用 |
| `OPENDESK_CONFIG_DIRECTORY` | `--config-directory` | 数据目录，默认 `~/.opendesk`                 |
| `OPENDESK_WEB_WORKSPACE`    | `--workspace`        | 固定工作空间                                 |
| `OPENDESK_EXTRA_CA_CERTS`   | —                    | 额外信任的 CA（PEM 文件或目录，仅镜像入口）  |

存活探针：`GET /__opendesk/health`（免认证）。

## 与桌面版相比的限制

- 没有内置浏览器应用（依赖 Electron webview），agent 不能操作网页；
- 打开本地文件、在文件夹中显示、内置终端、账号登录、应用更新等桌面功能不可用。
