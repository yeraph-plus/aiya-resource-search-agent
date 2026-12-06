# 18 部署（R3-E）：容器发布包

状态：2026-12-06 更新为 **GHCR 镜像直拉部署**：GitHub Actions 自动构建并推送 `ghcr.io/yeraph-plus/aiya-resource-search-agent`，VPS 上 `docker compose up -d` 即可、无需本地构建；master key 与首启密码以内联环境变量进 compose（占位假数据，部署前替换），不再需要宿主机 `.secrets/` 文件。单应用实例＋独立 SearXNG，数据在 SQLite 数据卷，普通模式完全离线于主站独立工作，主站关联默认隐藏。主站关联语义见 [03 应用架构](03-architecture.md)。容器实跑验收（空数据卷首启、管理员首启登录、searxng 内网可达）已于 2026-12-02 在本机完成；原 `rsa-deploy/` 本机测试栈已退役删除，运行态来源快照固化到 `sources/runtime-export.json`。

## 文件清单

| 文件 | 作用 |
| --- | --- |
| `Dockerfile` | 多阶段构建：build 阶段跑 `npm ci`＋Vite 构建＋`sources:build`（确定性生成 SearXNG manifest，不含 secret）；运行阶段 `node:24-slim`，**零运行时 npm 依赖**，非 root 用户，`/app/data` 数据卷，内置 `HEALTHCHECK`。轮次报告目录由 `APP_REPORTS_DIR` 指向 `/app/data/reports`（非 root 进程不能写源码旁目录） |
| `.github/workflows/docker.yml` | push main / tag `v*` / 手动触发：构建 `linux/amd64` 镜像推 GHCR（tags：latest＋语义版本＋sha），GHA 层缓存 |
| `compose.yaml` | 生产编排：app（**直接引用 GHCR 镜像**）＋searxng 两容器；master key／首启密码内联占位（部署前替换）；端口只绑宿主回环 |
| `sources/runtime-export.json` | 运行态来源快照（无秘密）：新实例 `sources:import` 一键恢复全部来源绑定 |
| `.dockerignore` | 把 `.env`、`data/`、`docker/searxng/settings.yml`（含 secret）、测试与文档排除在构建上下文外 |
| `docker/searxng/settings.example.yml` | SearXNG 配置样例（本机开发基线，含占位 secret） |

镜像不包含任何密钥：构建上下文排除了全部 secret 来源；运行时密钥只经环境变量或数据卷进入容器。

## 首次部署

前置：Docker 与 Compose v2（能访问 ghcr.io）；除本仓库外不需要其他项目。若 GHCR 包为 private，先 `docker login ghcr.io` 或把包改为 public。

1. **clone 仓库**，编辑 `compose.yaml` 顶部占位值：
   - `PUBLIC_ORIGIN=https://your.domain`（决定允许的 Host/Origin 并启用 Secure cookie）；可选 `SITE_INTEGRATION_ENABLED=1` 开启主站关联（默认 0 完全隐藏，语义见 [03](03-architecture.md)）；
   - `APP_MASTER_KEY=$(openssl rand -hex 32)`（加密 SQLite 中保存的 API Key；**丢失它 = 已存 Key 全部无法解密**，与数据卷一起备份）。也可以不设：首启时应用在数据卷里自动生成 `master.key`（此时备份=数据卷整体）。文件方式 `APP_MASTER_KEY_FILE` 仍支持（compose secrets 场景）；
   - `ADMIN_INITIAL_PASSWORD=<首启密码>`（只在首次初始化管理员时生效，首启后在 /admin/ 改掉）。
2. **启动**：`docker compose up -d`。app 监听 `127.0.0.1:8798`；searxng 只在 compose 内网（app 通过 `http://searxng:8080/` 访问）。
3. **（可选）恢复来源快照**：`docker compose exec app node scripts/sources.ts import sources/runtime-export.json`，恢复全部 163 个来源绑定（内置 5 源之外的全部定制来源都来自这里）。
4. **首启配置**：无模型 Key 也能进入 `/admin/`（首启密码登录），`/health/ready` 返回 503 `needs_config` 但进程不崩溃。在后台填模型 API Key 与搜索设置（首启从环境变量种子初始化），改掉首启密码（会撤销旧会话）；"来源"页写入 settings.yml 后 `docker compose restart searxng`。

## 探活

- `GET /health/live`：进程能响应即 200（容器 HEALTHCHECK 与 Compose 依赖顺序用）。
- `GET /health/ready`：设置、数据库和搜索配置能服务时 200；未配置时 503 `needs_config`。模型临时故障不影响后台登录，也不影响 liveness。

## 反向代理示例

应用自己校验 Host/Origin（以 `PUBLIC_ORIGIN` 为准），反代只需转发：

**Caddy**
```
search.example.com {
    reverse_proxy 127.0.0.1:8798
}
```

**nginx**
```nginx
server {
    listen 443 ssl;
    server_name search.example.com;
    location / {
        proxy_pass http://127.0.0.1:8798;
        proxy_set_header Host $host;
        proxy_read_timeout 90s;      # SSE 轮次最长约 60 秒
        proxy_buffering off;         # 不要缓冲 SSE 进度流
    }
}
```

## 升级、回滚、备份与恢复

- **升级**：`git pull` → `docker compose pull app` → `docker compose up -d`（或 pin 到具体 tag）。数据卷不动；SQLite 迁移在应用启动时自动执行（只新增表/列）。有数据的实例升级后设置、评分与扣费状态全部保留。
- **回滚**：回退到上一个镜像 tag 重新 `up -d`。迁移只做加法，旧版本镜像一般可读新 schema；不建议跨大版本回滚。
- **备份**（三样缺一不可，只备份数据库无法恢复）：
  1. `docker run --rm -v resource-search-agent_app-data:/data alpine tar -c -C /data .` 导出 `app.sqlite`（可先用 `sqlite3 .backup` 保证一致性）；
  2. master key——compose 里 `APP_MASTER_KEY` 的值（或 `APP_MASTER_KEY_FILE` 指向的文件；若两者都没设则是数据卷里的 `master.key`，已随第 1 步导出）。没有它，数据库里加密保存的 API Key 全部不可解密；
  3. 管理员在后台导出的自定义来源（`sources:export`，不含秘密）。
- **恢复**：新机恢复数据卷内容＋同一 master key（以 `APP_MASTER_KEY` env 或 `APP_MASTER_KEY_FILE` 提供；key 与数据库不匹配时加密数据全部不可解密——应用对"有库无 key"直接拒绝启动，防止误配后假恢复）。
- **管理员重置**（不删库）：
  ```
  docker compose run --rm app node scripts/admin-reset.ts --username admin --password-stdin
  ```

## 日常维护边界

- **单实例**：SQLite 维护共享额度与扣费幂等，应用服务不可横向扩容；`rounds` 表按 400 天清理，`eval/runs` 报告按 14 天清理。
- **SearXNG 引擎变更流程**（R3-K 起 settings.yml 受管块以应用 SQLite 为真源）：配方在后台"来源"页编辑（内置引擎或声明式 XPath，写 DB）→ 后台"来源"页**写入 settings.yml**（等价 CLI：`npm run sources:build -- --apply`，以 DB 受管块重写文件，保留部署侧 secret）→ `docker compose restart searxng`（SearXNG 无热重载，应用不操作 docker；改配方后必须重启）→ 后台受控探针核验（probe 通过才面向访客）→ 打开启用开关。关站启停与评分是纯业务开关，不需要重启。compose 把 searxng 配置目录同时挂进 app 容器（`SEARXNG_CONFIG_FILE=/searxng/settings.yml`）。宿主机目录需允许容器用户（uid 1000）写入。**searxng 外网可达性**默认关闭（无端口映射），compose 中有注释端口块：本机调试取消 `127.0.0.1:8797:8080` 注释；公网暴露必须先开 `limiter: true` 并换强 secret_key，再加反代。
- **模型平台**（R3-G 起）：预设模板（Groq／Cloudflare／NVIDIA NIM／OpenRouter／DeepSeek／SiliconFlow／Moonshot／本地 vLLM 等）只是 OpenAI 兼容端点的默认值，后台可改端点、模型 ID、token 上限字段；除 Cloudflare 的 `@cf/qwen/qwen3.8-27b` 外其余模板**未做真实调用验证**，接入新平台用"检查模型连接"按钮验收。首启种子环境变量为 `MODEL_PRESET`／`MODEL_ENDPOINT`／`MODEL_NAME`／`MODEL_API_KEY`／`MODEL_ACCOUNT_ID`。
- **CF Worker 中继**（docs/22，独立仓库 `rsa-edge`，与主应用仓库同级；单路由 `/proxy`；原预留的 `/ai` Workers AI 渠道已于 2026-12-06 取消——Workers AI 走公开 REST API 直连，无需 worker 内部转发）：给 WAF 站点的执行通道。代理模式在后台"来源"页顶部切换：**按站点逐个设置**（默认，勾选来源绑定的"经 CF Worker 代理"）／**全部站点经 Worker**／**全部直连**；模式计入 sourcesVersion，切换后需重新写入 settings.yml 并重启 searxng。部署：在 rsa-edge 仓库 `npx wrangler deploy` → `npx wrangler secret put PROXY_KEY`（与 app 侧 `CF_PROXY_KEY` 同值）→ 把 worker 域名填入 app env `CF_PROXY_HOST`（compose.yaml 已透传，写进 `.env` 即可）。来源绑定勾选"经 CF Worker 代理"后，`sources:build` 会把该源的 search_url 改写为 `https://<worker>/proxy/{hmac}/{b64host}/...`（签名只覆盖主机名，防开放代理；生成时缺 env 直接 fail-closed）。**workers.dev 在中国大陆不可达**——容器在国内时必须给 Worker 绑自定义域名。注意 `npm run sources:build` 脚本本身不带 env-file，需 `node --env-file-if-exists=.env scripts/sources.ts build --apply`。实测（2026-12-06）：btsj6 经中继 probe verified（此前被 curl_cffi 指纹 404）；dmxq/2dfan/4kcz 变为可达但搜索结果 JS 渲染或登录墙，不适用 xpath。
- **日志**：应用不打印密钥、bearer 或查询原文；轮次报告只含元数据。
- **主站关联**：默认关闭。开启后服务令牌在后台填写并存 SQLite 加密，永不进入浏览器或日志；主站失联时拒绝收费搜索，不降级为免费游客。
