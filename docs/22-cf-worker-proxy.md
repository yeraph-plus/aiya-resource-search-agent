# 22. CF Worker：WAF 代理通道（/ai 渠道已取消）

状态：**2026-12-06 已实施上线**（rsa-edge worker 部署并实测；本文件保留契约与实施记录）。**2026-12-06 收尾修订：`/ai` 路由取消**——Workers AI 可经公开 REST API（`api.cloudflare.com/client/v4/accounts/{account}/ai/...`）直连调用（@cf/qwen/qwen3.8-27b 已实测），worker 内部转发不提供任何必要能力，worker 现为单路由 `/proxy`。前提事实：R3-K 第二批摸底中 4 站被 WAF/TLS 封锁（czzymovie 403、2dfan 403、btsj6 指纹特异 404、dmxq TLS EOF），SearXNG 出站流量被拒而宿主机浏览器可访问。用户实测：**从 Cloudflare 网络侧（Worker）访问可绕开 CF 攻防挑战**。

## 实施记录（2026-12-06）

- **部署**：Worker 已拆为独立仓库 `rsa-edge`（与本仓库同级，含 README/部署步骤；本仓库历史上曾内嵌 `worker/` 目录，2026-12-06 收尾拆出），`index.ts` + `wrangler.toml`（name `rsa-edge`），CF API token 来自 `.secrets/resource-chat-for-worker.env`；`https://rsa-edge.yeraphplus.workers.dev`；`PROXY_KEY` 已注入。
- **app 侧**：schema v7（`sources.proxy` 列）、validateBinding 接受 `proxy:'cf'`（仅限 xpath 配方；改动作废核验）、`definitionsOf` 改写 search_url+timeout 10、`searxng-settings.ts` 校验放行 timeout 10 并校验中继形状（解码 origin host ∈ allowedHosts、worker 域名须匹配后台配置的中继地址）、绑定 UI 加开关、export/import 携带 proxy、sourcesVersion 纳入 proxy。**2026-12-06 起 Worker 中继地址与 PROXY_KEY 改存 SQLite（后台"来源"页配置），不再读部署 env。**
- **worker 实测**：404/501/坏签名路由全对；经中继 `btsj6` 返回 200 且含"庆余年"真实结果（此前 curl_cffi 404）；容器→workers.dev 可达（UA 带值即可，空 UA 被 CF 边缘 403）。
- **站点闭环**：btsj6（proxy=cf）probe **verified**（"庆余年" 2 条全 btsj6.com/subject/*）→ 已启用。dmxq：TLS 封锁解除、可达，但搜索为 JS 渲染，不适用 xpath。2dfan：可达，搜索需登录。4kcz：可达但 SPA，无静态结果结构。三站停回 recipe_pending。
- **SearXNG 侧出口代理（2026-12-07）**：workers.dev 域名在本机网络环境可能整域不可达（容器直连超时）。新增部署 env `SEARXNG_RELAY_PROXY`（如 `http://host.docker.internal:10808`）：设置后受管块里**所有中继条目**（xpath timeout=10 与 builtin 覆写）注入 SearXNG 原生 `proxies: {all://: [...]}` 属性（同名合并补丁同样生效），只有中继流量走该出口，直连引擎不受影响；留空则全部直连。改 env 后需在后台"来源"页重写 settings.yml 并重启 searxng。
- **中继适用矩阵实测（2026-12-07）**：本机代理恢复 workers.dev 可达后全量探针（13 中继 + 4 直连复查）。verified 13：github/youtube/npm/dailymotion/mwmbl（builtin 中继）+ btsj6/hacg/reimu/sndiary（xpath 中继）+ gitlab/nyaa/steam/sourcehut（直连复查可达）。结构性教训三条，已固化进 `BUILTIN_RELAY` 白名单：①结果 URL 由 `base_url` 拼接的引擎（steam/nyaa/sourcehut）覆写后结果全变 workers.dev 链接，探针 fail-closed 正确拦截；②请求带自定义鉴权头的引擎（vimeo JWT `authorization`）worker 不转发即 401；③裸 `?`/`/` 结尾的模板有语义（npm/dailymotion 引擎字符串拼接、gitlab 引擎拼 `/api/...` 双斜杠触发 429），`proxiedSearchUrl` 已保留尾部 `?`、去掉裸 `/`。gitlab.com 对 worker 出口 IP 持续 429（直连正常），中继无收益。部署侧还修了 `SEARXNG_MANIFEST_PATH` 未指向挂载目录导致 check 报 manifest_outdated 的问题。
- **中继域名切换 edge.yeraph.com（2026-12-07）**：workers.dev 在本机网络直连不可达，改绑自定义域名 `https://edge.yeraph.com`（worker 自定义域，容器直连可达）。切换动作：后台"来源"页改中继地址（sig=HMAC(origin host,PROXY_KEY) 不随可见域名变，PROXY_KEY 不变签名即不变）→ 重写 settings.yml → 重启 searxng → 移除 `SEARXNG_RELAY_PROXY`（容器直连可达，本机代理不再需要）。**排障记录**：切换中 edge.yeraph.com 的 `/proxy/*` 带 `?s=` 参数被 CF 挑战页拦截（`Cf-Mitigated: challenge`），定位为 zone 上一条按参数名匹配的自定义 WAF 规则（站长早年为 WP 站设的），删除规则后全通；`?q/?page/?search/?x` 等参数均不受影响。切后全量探针 13/14 verified（唯一 vimeo 结构性不可中继），check ok:true。
- **`_abs=1` 相对链接重写（2026-12-07）**：xpath 源经中继后，SearXNG 把响应里的**相对结果链接**解析到 worker 域名，被应用结果范围校验拒绝（btbtla 首例）。worker 契约追加 `_abs=1` 控制参数：转发前剥除该参数、不透传给源站；响应为 HTML 时把 `href/src/action/poster` 的站内相对路径（`/x`，排除协议相对 `//x`）重写为源站绝对 URL。应用生成器对**所有中继 xpath 模板**追加 `_abs=1`（绝对链接站点不受影响）。另外 worker 对源站 fetch 超时（AbortSignal）增加 try/catch，改报 504 而非 1101 异常。

## 结论先行

可行。方案 = Cloudflare Worker 做**签名限定的 URL 转发器** + 来源表加一个 `proxy` 执行开关（不动配方 schema）。预期：2dfan / btsj6 / dmxq 三站可复活；czzymovie 大概率仍失败（非 CF 的 JS 挑战 WAF，Worker 无法执行 JS），保留尝试、probe fail-closed 兜底。

## 源站封锁面分析（2026-12-05 实测）

| 站点 | 源站 | 封锁方式 | Worker 通道预期 |
| --- | --- | --- | --- |
| 2dfan | Server: cloudflare（橙云） | CF 自家 challenge | ✅ Worker→源站走 CF 内部网络（orange-cloud 到 orange-cloud），与用户实测一致 |
| btsj6 | Server: nginx（直连） | 对 curl_cffi 指纹特异 404（宿主 curl/urllib 均 200） | ✅ CF 出口 + Worker 侧浏览器 UA，指纹完全不同 |
| dmxq | Server: nginx（直连） | 容器 TLS 握手 EOF（宿主正常） | ✅ CF 边缘 TLS 栈，非 curl_cffi |
| czzymovie (4kcz.com) | 非 CF，`sl-session` cookie 挑战 | JS 挑战 WAF，宿主 curl 也 403 | ❌ 大概率失败：Worker 不执行 JS、不发挑战 cookie。可选试一次 |

## 架构

```
SearXNG (容器)                    CF Worker (边缘)                 源站
  │ GET w.workers.dev/{sig}/{b64host}/{path}?<原查询串>
  │──────────────────────────────▶│ 校验 HMAC(host) ∈ 白名单
  │                               │ 设置浏览器 UA（可选 per-host）
  │                               │──────────────────────────────▶│ 正常 200
  │ ◀── HTML（xpath 引擎照常解析）──│ ◀────── 原始 HTML ────────────│
```

- **只有搜索请求被代理**。结果页 `url_xpath` 提取出的链接仍是源站原始 URL，直接返给查询方，不走 Worker——allowedHosts 校验、probe 结果域断言、manifest 全部不变。
- 配方保持纯声明式：`viaProxy` 不是配方字段，而是 `sources.proxy` 执行开关。配方可以被导到任何部署，代理通道是部署侧决定。

## 合并部署：一个 Worker，两条路由

```
                        ┌─ CF Worker（单项目，wrangler 部署）─┐
SearXNG (容器) ─────────▶│ /proxy/{sig}/{b64host}/{path...}  │──▶ WAF 站（CF 内部通道）
                        │ /ai/v1/...（模型代理，后续批次）    │──▶ Workers AI（binding，免费额度）
应用后端 (Node) ────────▶│                                   │
  - 模型调用走 /ai 路由（替代直连 CF REST，token 收敛到 Worker env）
  - 生成 settings.yml 时产出 /proxy 形状的 search_url
```

**可以合并的依据：**

- **路由独立**：`fetch` handler 按路径前缀分发到 `proxy.ts` / `ai.ts` 两个模块，互不共享状态，单路故障不影响另一路。
- **配额独立**：Workers AI 走 Neurons（10k/天）；代理走普通请求配额（免费版 100k 请求/天）与 CPU 时间。两条计费线互不挤占，费用核算仍分开（沿用 docs/05 的拆账惯例）。
- **CPU 时间无忧**：免费版 10ms CPU/请求，但两个路由都是 I/O 等待型（await fetch 不计 CPU），实测此类转发在免费版稳定可行。
- **secret 收敛**：`PROXY_KEY`、模型 token（或干脆用 AI binding 免 token）、Worker 域名全部在同一份 wrangler 配置/env，单点管理。

**合并的代价（接受并缓解）：**

- 失效半径耦合：一次部署出错两条路由同时受影响。缓解：模块化 + 部署前 `wrangler dev` 本地验证两路由；代理路由无状态，回滚无副作用。
- 安全审计两份契约：`/ai` 的鉴权（谁有资格烧 Neurons）与 `/proxy` 的 HMAC 各自独立评审；`/ai` 路由落地时另立鉴权设计（沿用主站服务令牌或独立 key），本文件只冻结 `/proxy` 契约。

## Worker 契约（/proxy 路由）

请求形状（由生成器改写 `search_url` 产出）：

```
https://<worker-host>/{sig}/{base64url(host)}/{path-and-query}
```

- `{path-and-query}` 原样承载源站路径+查询串（含 `{query}` / `{pageno}` 占位符，SearXNG 在整串上做替换，无编码冲突）。
- `sig` = HMAC-SHA256(key, host) 前 24 hex。**签名只覆盖主机名**：防开放代理（拿 sig 无法转向别的域名），生成期可算（host 固定），查询词不参与签名（攻击者最多在已签名站点上任意搜索，无安全边界破坏）。
- Worker 校验：sig 有效且与 `{base64url(host)}` 解码结果匹配、目标是 https、host 不在私有/内网段、host ≠ *.workers.dev 自身。可选 per-host UA 覆盖表（环境变量 JSON）。
- 无日志（默认不开启 Workers 日志）、`cache: no-store`、单请求超时 15s、免费额度 10 万请求/天（探针+查询远用不完）。

## 集成改动（按依赖序）

1. **Worker 本体**（单项目两模块：`proxy.ts` 本批交付，`ai.ts` 随提供方批次交付；wrangler 部署或 dashboard 粘贴；`PROXY_KEY` 用 wrangler secret 注入）。建议绑定自定义域名——workers.dev 在中国大陆不可达，若部署机在国内必须用自有 CF 域名。
2. **schema v7**：`sources` 加 `proxy TEXT NULL`（'cf' 或 NULL）。v6→v7 是纯 ALTER，无回填。
3. **binding API/UI**：PUT body 加 `proxy?: 'cf'|null`；来源编辑页在 xpath 配方模式显示"经 CF Worker 代理"开关。
4. **生成器**（`recipes.ts` `definitionsOf`）：`proxy==='cf'` 的源改写 `search_url` 为 Worker 形状、`timeout` 5→10。生成时校验后台配置的 Worker 中继（host＋PROXY_KEY）存在，缺失则报错拒绝生成（fail-closed，不产出坏配置）。
5. **probe/启用闭环不变**：`sources:build --apply` → 重启 searxng → probe → 人工抽查 → 启用。失败自动停 `verification_pending`。
6. **文档**：docs/18 部署节补 Worker 部署步骤；docs/05 提供方计划标注模型渠道将走 `/ai` 路由；本文件保留契约。

## 安全边界

- Worker 不成为通用代理：HMAC 绑定 host，密钥仅存 Worker env（`PROXY_KEY`）＋应用后台"来源"页配置（SQLite 加密外明文 meta；不进 git/manifest/日志）。
- 查询词经 Cloudflare 中转：对 CF 橙云站无新增暴露（本来就走 CF）；对直连 nginx 站（btsj6/dmxq）是新引入的第三方可见性——文档明示。
- 源站侧看到的 UA/IP 是 CF 边缘+伪造 UA：与当前"部署侧全局 curl_cffi impersonate"备选方案同一性质，均不写入配方。两方案互斥时选 Worker：curl_cffi 方案要求升级 SearXNG 镜像与 outgoing 配置，影响所有引擎；Worker 只影响打了开关的源。
- 密钥轮换：换 `PROXY_KEY` 重新生成 settings.yml + 重启容器 + Worker 侧同步，旧 sig 全部失效（自动 fail-closed）。
- `/ai` 路由鉴权独立设计（落地批次定），不与本文件 `/proxy` 契约耦合；两者共享的只有部署物与域名。

## 明确不做

- 不做 WebSocket CONNECT 型通用代理（复杂且无必要）。
- 不在配方 schema 增加 UA/伪装/代理字段（保持声明式与可移植性）。
- 不为 JS 挑战 WAF（4kcz 类）实现无头浏览器方案——那是"JS 渲染站点接入"评审项，另行立项。
