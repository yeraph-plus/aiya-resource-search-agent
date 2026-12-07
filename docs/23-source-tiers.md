# 23 · 站源接入分层

> 标注站源配置的三种接入层级。分层依据是**提取发生在哪**：SearXNG 内置引擎、SearXNG 自定义脚本（xpath 配方）、以及 SearXNG 处理不了、需要单独维护提取脚本的源。运行时选源与记账对三层一视同仁，差别只在配置的存放位置与维护动作。

## 分层总览（本批，2026-12-07）

| 层级 | 名称 | 提取位置 | 当前接入 |
| --- | --- | --- | --- |
| L1 | SearXNG 内置搜索源 | SearXNG 自带引擎代码 | 12 个（pypi 解绑待观察；vimeo 绑定停 pending） |
| L2 | SearXNG 自定义脚本源 | 受管块里的 xpath 自定义引擎 | 11 个 |
| L3 | 独立提取脚本源 | 应用侧自维护提取器（SearXNG 之外） | 0 个（未实施，候选清单见下） |

启用源共 22 个（12+11 − vimeo 未启用 − pypi 未绑定）；目录共 162 站点条目，其中 140 个为未绑定候选。

### 候选池分批处理记录（2026-12-07，145 → 140 候选）

以 catalog legacy 元数据（access/blockedBy/searchNote）分诊后分三批：

- **Batch A（L1 补绑）**：huggingface 绑定+探针 verified+启用（配套放宽 `SearxngClient` 结果护栏 500→2000，HF 无分页 API 一次返回 1000 条）；pypi 复探仍空结果（上游 API 废弃），维持解绑。
- **Batch B（L2 静态站）**：sukebei / acgrip / dmhy / btbtla / kchai 五站写 xpath 配方接入，全部探针 verified+启用。中途两个配套修复：`proxiedSearchUrl` 还原被 WHATWG URL 编码的 `%7Bquery%7D`（路径式 {query} 的中继模板）；worker 契约加 `_abs=1`（转发前剥除，响应 HTML 相对链接重写为源站绝对 URL，否则中继站的相对链接会被 SearXNG 解析到 worker 域名、被结果范围校验拒绝）。
- **Batch B 排除**：ylts（整站 500）、mjf2020（直连/代理均 TLS 失败）、subhd（搜索结果 JS 渲染）、dyg22（搜索不回结果）、cilixiong（表单 POST，SearXNG 不支持）、kemono（SPA）→ 全部进 L3 候选。
- **Batch C（L3 缓议）**：其余约 90 个 worker 批次影视站（access=chrome/proxy、CF 质询、JS 渲染、需梯子）维持 L3 候选，等独立提取层立项，本批不动。

**运行注意**：gitlab/btbtla 存在间歇性超时（gitlab.com 对容器出口时快时慢、btbtla 对 curl_cffi 指纹间歇 tarpit，已走中继+冷却重试），探针失败先重试一次再判定。

## L1 · SearXNG 内置搜索源

直接绑定 SearXNG 镜像自带的引擎，**不需要**写 settings.yml 条目——应用检索时对该源显式传 `engines=<引擎名>` 参数。

| 站点 | 引擎名 | 备注 |
| --- | --- | --- |
| github | github | **经 Worker 中继**（见 docs/22 适用矩阵） |
| gitlab | gitlab | 容器直连可达；gitlab.com 对 worker 出口 IP 持续 429，不中继；容器出口间歇超时，探针失败先重试 |
| youtube | youtube | **经 Worker 中继** |
| wikipedia | wikipedia | searxng 需配置 `general.contact_url`，否则注册失败；从语言 traits 动态算域名，不可中继 |
| npmjs | npm | **经 Worker 中继**；引擎名与站点 id 不同 |
| pypi | — | 镜像内引擎空结果（上游 API 已废弃），已解绑待观察 |
| dailymotion | dailymotion | **经 Worker 中继**（中继模板保留尾部 `?`，引擎是字符串拼接） |
| vimeo | vimeo | 直连 JWT 端点超时；中继不适用（引擎发 `authorization: jwt` 头，worker 不转发）→ 停 recipe_pending |
| sourcehut | sourcehut | 容器直连可达，不中继（结果 URL 由 base_url 拼接，覆写会污染结果） |
| nyaa | nyaa | 容器直连可达，不中继（同上） |
| steam | steam | 容器直连可达，不中继（同上） |
| mwmbl | mwmbl | **经 Worker 中继**；通用网页元搜索 |
| huggingface | huggingface | 直连；2026-12-07 批次接入 verified+启用 |

**内置中继适用矩阵**（2026-12-07 实测，证据见 docs/22）：

| 引擎 | 中继 | 原因 |
| --- | --- | --- |
| github / youtube / npm / dailymotion / mwmbl | ✅ verified | 结果 URL 来自响应 payload（JSON 字段/绝对链接） |
| steam / nyaa / sourcehut | ❌ | 结果 URL = `base_url` 拼接，覆写后结果变成 workers.dev 链接，探针正确拒绝；但三者容器直连本就可达 |
| vimeo | ❌ | 请求带 JWT `authorization` 头，worker 不转发自定义头（401） |
| gitlab | ❌ | gitlab.com 对 CF worker 出口 IP 429；直连正常，中继无收益 |

**约束与维护**：

- 可绑定引擎受 `BUILTIN_ENGINES` 白名单限制（见 `src/recipes.ts`）；扩白名单是代码改动。
- 接入动作：后台绑定引擎 → 探针（结果域必须 ⊆ allowedHosts）→ 启用。全程不触碰 settings.yml。
- 配置存放：DB `sources.engine='builtin'` + recipe 记录；无任何 SearXNG 配置文件痕迹。

## L2 · SearXNG 自定义脚本源

静态 HTML 可解析、SearXNG 没有现成引擎的站，用 xpath 自定义引擎接入。配方（search_url + 结果/标题/URL/摘要 xpath）存进来源配方记录，由应用生成**受管块**写入 `/etc/searxng/settings.yml`（`BEGIN/END RESOURCE-SEARCH-AGENT` 之间），改完需重启 searxng。

| 站点 | 引擎名 | shortcut | 说明 |
| --- | --- | --- | --- |
| btsj6 | aiyabtsj6 | rsabtsj6 | **经 CF Worker 中继**（rsa-edge）+ SearXNG 侧代理出口（`SEARXNG_RELAY_PROXY`），probe verified |
| hacg | aiyahacg | rsahacg | **经 Worker 中继**，probe verified |
| reimu | aiyareimu | rsareimu | **经 Worker 中继**，probe verified |
| sndiary | aiyasndiary | rsasnd | **经 Worker 中继**，probe verified |
| down423 | aiya423down | rsa423 | 直连 |
| ghxi | aiyaghxi | rsaghxi | 直连 |
| sukebei | aiyasukebei | rsasukebei | 直连（sukebei.nyaa.si，2026-12-07 批次 verified） |
| acgrip | aiyaacgrip | rsacgrip | 直连（acg.rip，term= 参数） |
| dmhy | aiyadmhy | rsadmhy | 直连（share.dmhy.org，#topic_list 表格） |
| btbtla | aiyabtbtla | rsabtbtla | **经 Worker 中继 + `_abs=1`**（站点对容器 curl_cffi 指纹间歇 tarpit；结果为相对链接，靠 worker 重写） |
| kchai | aiyakchai | rsakchai | 直连（www.kkkhai.org，301 目标；WordPress ?s=，zibll 主题） |

**SearXNG 侧出口代理**（2026-12-07）：部署 env `SEARXNG_RELAY_PROXY`（如 `http://host.docker.internal:10808`）设置后，受管块里**所有中继条目**（xpath timeout=10 与 builtin 覆写）注入 SearXNG 原生 `proxies: {all://: [...]}` 属性；只有中继流量走该出口，直连引擎不受影响。适用于 workers.dev 域名本机网络不可达、宿主有可用 HTTP 代理的场景。改 env 后需后台重写 settings.yml 并重启 searxng。

**约束与维护**：

- 命名约定：引擎名 `aiya<源id>`，shortcut `rsa<缩写>`；timeout 缺省 5，走中继的源为 10。
- Worker 中继（cf）按站点逐个开启或全局三档（off/per-source/all），写入配方后计入 sourcesVersion，生成受管块时 fail-closed（缺中继配置则拒绝生成）。
- 接入动作：写配方 → 写入 settings.yml → 重启 searxng → 探针 → 启用；searxng 重启后应用进程的实例注册表有 TTL 缓存，需重启 app 或刷新检查。
- 配置存放：DB `sources.recipe`（xpath 形状，schema v6+）→ 生成物落 `docker/searxng/settings.yml`（容器挂载 `/etc/searxng/settings.yml`）。
- 历史种子文件 `sources/searxng-engines.json`（down423/ghxi 两条）为早期形态，现以配方记录为准。

## L3 · 独立提取脚本源（未实施）

SearXNG 引擎管线处理不了的站：JS 渲染（首屏无静态结果）、登录墙、需要鉴权 API 或复杂反爬。这类站**不进 SearXNG**，由应用侧单独维护提取脚本，结果直接进统一的轮次记账与展示。

**判定标准**（满足其一即升 L3，不再尝试 xpath）：

1. 搜索结果由前端 JS 渲染，静态 HTML 无结果节点；
2. 搜索/详情需要会话 Cookie 或登录态；
3. 数据来自需鉴权的私有 API；
4. 站点对数据中心 IP 强反爬，静态抓取不可用。

**当前候选**（catalog 在册、实测 xpath 不可用；2026-12-07 分批处理后新增）：

| 站点 | 类型 | 实测障碍 |
| --- | --- | --- |
| dmxq | 影视聚合 | JS 渲染 |
| 2dfan | 字幕/翻译 | JS 渲染 |
| 4kcz | 网盘搜索 | JS 渲染/登录墙 |
| subhd | 字幕 | 搜索结果 JS 渲染（静态页无 /a/ 链接） |
| ylts | 图集 | 整站 500（服务端故障） |
| mjf2020 | 磁力 | 直连/代理均 TLS 握手失败 |
| dyg22 | 影视 | 搜索不回结果（回分类列表页） |
| cilixiong | 磁力 | 站内搜索必须表单 POST，SearXNG xpath 引擎不支持 |
| kemono | 同人 | SPA 前端渲染，需等水合 |
| openlibrary | 图书 | search.json API 可用但直连不通（仅代理），且属 JSON API 非 xpath |
| gugeso | 网盘 | 搜索查询参数未验证（原调研按分类页人工翻） |

**实施预告**（尚未开工）：L3 源以适配器模块形式挂在应用侧（脱离 SearXNG），复用现有 `sources` 表、配方版本、探针与审计；CF Worker 中继同样按源可用。规模落地前需先做架构决策（进程内 worker vs 独立渲染层）。

## 新站接入判定顺序

1. 站点是否命中 `BUILTIN_ENGINES` 白名单里的现成引擎 → **L1**；
2. 静态 HTML 搜索结果可被 xpath 描述 → **L2**；
3. 命中 L3 判定标准 → 暂缓，进入 L3 候选清单，等独立提取层就绪；
4. 都不是（如纯信息页、维护中）→ 保持未绑定候选，不接入。

各层共用：人工评分（ranking）、调用日志（`/api/admin/sources/health`）、来源审计与导入导出（`scripts/sources.ts`）。
