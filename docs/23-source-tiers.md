# 23 · 站源接入分层

> 标注站源配置的三种接入层级。分层依据是**提取发生在哪**：SearXNG 内置引擎、SearXNG 自定义脚本（xpath 配方）、以及 SearXNG 处理不了、需要单独维护提取脚本的源。运行时选源与记账对三层一视同仁，差别只在配置的存放位置与维护动作。

## 分层总览（本批，2026-12-07）

| 层级 | 名称 | 提取位置 | 当前接入 |
| --- | --- | --- | --- |
| L1 | SearXNG 内置搜索源 | SearXNG 自带引擎代码 | 11 个 |
| L2 | SearXNG 自定义脚本源 | 受管块里的 xpath 自定义引擎 | 6 个 |
| L3 | 独立提取脚本源 | 应用侧自维护提取器（SearXNG 之外） | 0 个（未实施） |

启用源共 17 个（11+6）；目录共 162 站点条目，其中 145 个为未绑定候选。

## L1 · SearXNG 内置搜索源

直接绑定 SearXNG 镜像自带的引擎，**不需要**写 settings.yml 条目——应用检索时对该源显式传 `engines=<引擎名>` 参数。

| 站点 | 引擎名 | 备注 |
| --- | --- | --- |
| github | github | 代码/仓库 |
| gitlab | gitlab | |
| youtube | youtube | |
| wikipedia | wikipedia | searxng 需配置 `general.contact_url`，否则注册失败 |
| npmjs | npm | 引擎名与站点 id 不同 |
| pypi | — | 镜像内引擎空结果（上游 API 已废弃），已解绑待观察 |
| dailymotion | dailymotion | |
| vimeo | vimeo | |
| sourcehut | sourcehut | |
| nyaa | nyaa | 动漫种子 |
| steam | steam | |
| mwmbl | mwmbl | 通用网页元搜索 |

**约束与维护**：

- 可绑定引擎受 `BUILTIN_ENGINES` 白名单限制（见 `src/recipes.ts`）；扩白名单是代码改动。
- 接入动作：后台绑定引擎 → 探针（结果域必须 ⊆ allowedHosts）→ 启用。全程不触碰 settings.yml。
- 配置存放：DB `sources.engine='builtin'` + recipe 记录；无任何 SearXNG 配置文件痕迹。

## L2 · SearXNG 自定义脚本源

静态 HTML 可解析、SearXNG 没有现成引擎的站，用 xpath 自定义引擎接入。配方（search_url + 结果/标题/URL/摘要 xpath）存进来源配方记录，由应用生成**受管块**写入 `/etc/searxng/settings.yml`（`BEGIN/END RESOURCE-SEARCH-AGENT` 之间），改完需重启 searxng。

| 站点 | 引擎名 | shortcut | 说明 |
| --- | --- | --- | --- |
| btsj6 | aiyabtsj6 | rsabtsj6 | 经 CF Worker 中继（rsa-edge）出站，timeout 10 |
| hacg | aiyahacg | rsahacg | |
| reimu | aiyareimu | rsareimu | |
| sndiary | aiyasndiary | rsasnd | |
| down423 | aiya423down | rsa423 | |
| ghxi | aiyaghxi | rsaghxi | |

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

**当前候选**（catalog 在册、实测 xpath 不可用）：

| 站点 | 类型 | 实测障碍 |
| --- | --- | --- |
| dmxq | 影视聚合 | JS 渲染 |
| 2dfan | 字幕/翻译 | JS 渲染 |
| 4kcz | 网盘搜索 | JS 渲染/登录墙 |

**实施预告**（尚未开工）：L3 源以适配器模块形式挂在应用侧（脱离 SearXNG），复用现有 `sources` 表、配方版本、探针与审计；CF Worker 中继同样按源可用。规模落地前需先做架构决策（进程内 worker vs 独立渲染层）。

## 新站接入判定顺序

1. 站点是否命中 `BUILTIN_ENGINES` 白名单里的现成引擎 → **L1**；
2. 静态 HTML 搜索结果可被 xpath 描述 → **L2**；
3. 命中 L3 判定标准 → 暂缓，进入 L3 候选清单，等独立提取层就绪；
4. 都不是（如纯信息页、维护中）→ 保持未绑定候选，不接入。

各层共用：人工评分（ranking）、调用日志（`/api/admin/sources/health`）、来源审计与导入导出（`scripts/sources.ts`）。
