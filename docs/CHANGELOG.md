# CHANGELOG / 版本记录

由 PLAN.md 与各批次计划文档合并而来（2026-12-06 收尾整理，原文件已删除）。只保留里程碑与已拍板决策；实现细节见对应主题文档。

| 批次 | 日期 | 交付 | 关键决策 |
| --- | --- | --- | --- |
| R0 | 2026-11-29 | 调研与设计：Dify 参考盘点、产品范围、架构分工 | 不继承 demo 实现；AI Search 调研延后（用户决定） |
| R1 | 2026-11-30 | 模型与搜索探针、首轮样本（超时/429/Bing 质量问题留档） | 证据分层：离线/浏览器/在线 |
| R2 | 2026-11-30 | 本地搜索应用原型、关键词编排、小站扩展与并列候选 | 同名/续作/原声带/版本并列展示，不要求自动消歧 |
| R2b/c | 2026-11-30 | 源站清单合并（340 条输入 → 207 条目/155 站点）、来源评分五维 | 旧评分仅作历史资料，不虚填分数 |
| R2d | 2026-11-30 | 来源评分与排序落地（五维、30 天过期、选源顺序） | 未评维度按中性处理 |
| R3-A | 2026-12-01 | SQLite 持久设置、单管理员会话、后台设置页 | — |
| R3-B | 2026-12-01 | 运行站表、配方包与 manifest、来源后台、漂移诊断 | 后台"来源"页是运行站表唯一真源 |
| R3-C | 2026-12-02 | 分轮搜索、签名 cursor、IndexedDB 本地历史 | 查询原文不出服务器；历史只在浏览器 |
| R3-D | 2026-12-02 | 主站关联（默认隐藏）：根域 cookie 身份、服务令牌、幂等扣费 | 失联不降级免费；不读其他目录 .env |
| R3-E | 2026-12-02 | 容器发布包（Dockerfile/compose/探活/部署文档），本机实跑验收 | 构建上下文排除全部 secret；零运行时 npm 依赖 |
| R3-F | 未做 | 整体验收（含真实主站在线扣费） | 主站真实在线验收需主站方配合 |
| R3-G | 2026-12-02 | 模型平台预设模板（OpenAI 兼容）、访问三档隐身收尾、settings.yml 应用持有、来源备注列 | 不做旧配置兼容；settings.yml 由应用持有（用户决定 2026-12-02） |
| R3-H | 2026-12-03 | 判定链合并：forms 单一标签层（schema v5 DROP 重建） | 不做 ALTER 兼容（用户决定）；目录候选绑定+核验后可参与未选类型轮次 |
| R3-I | 2026-12-03 | 前台改版（sidebar/顶栏/新对话页）、mediaTypes 数组化 | — |
| R3-J | 2026-12-03 | 后台导航平铺＋仪表盘＋来源双栏；部署侧收尾 | — |
| R3-K | 2026-12-05 | 配方收敛：schema v6 recipe 列、单一验证器、DB 真源生成管线、后台配方编辑；首批 5 站 verified | 三层验证收敛为应用内单一验证器＋受控探针门禁（用户拍板）；不做 searxng 容器自动重启 |
| CF 中继 | 2026-12-06 | CF Worker `rsa-edge`：/proxy HMAC 中继上线、/ai 预留；schema v7 proxy 列；btsj6 经中继 verified | 只代理搜索请求；签名只覆盖主机名；workers.dev 大陆不可达需自定义域 |
| 收尾 | 2026-12-06 | 拆分 rsa-edge 独立仓库；运行态快照 `sources/runtime-export.json` 入库；GHCR 直拉部署（Actions 构建、compose 内联占位 env、APP_MASTER_KEY 支持）；删除 PLAN 与批次计划文档 | 部署参数假数据内联 compose，文件式 secrets 仍兼容 |
| 部署常量改名 | 2026-12-06 | 环境变量改名 `APP_SECRET`/`ADMIN_USERNAME`/`ADMIN_PASSWORD`/`SECURE_COOKIES`（文件式 *_FILE 变体删除）；主站关联改 `AIYA_CORE_ENABLED`/`AIYA_CORE_BASE_URL`/`AIYA_CORE_SERVICE_KEY`（首启种子）；compose 改 `${VAR:?}` 从 .env 取值；Worker 中继地址/PROXY_KEY 移入后台"来源"页（SQLite，计入 sourcesVersion），删除 CF_PROXY_* env | 旧变量名不兼容，需改 .env；已有实例的 site 配置不受影响（种子只在首启生效） |
| 收尾-2 | 2026-12-06 | 模型面板远程拉取 `/models` 列表（失败手填，预设不再内置模型清单）；来源页 Worker 代理三档全局开关（按站点/全部经 Worker/全部直连，计入 sourcesVersion）；rsa-edge 取消 `/ai` 路由并重部署 | Workers AI 走公开 REST 直连已实测可用，worker 内转无必要 |
| builtin 批次 | 2026-12-06 | 新增 gitlab/huggingface/npmjs/pypi/dailymotion/vimeo/sourcehut 7 个站点条目并绑定 SearXNG 内置引擎；wikipedia 绑定启用；searxng 需 `SEARXNG_CONTACT_URL` 否则 wikipedia/wikidata/openstreetmap 注册失败；npmjs/pypi/dailymotion/vimeo/sourcehut/gitlab/wikipedia 探针 verified，启用源 5→17 | 受管块只写自定义 xpath 引擎，builtin 引擎检索时显式传 `engines=` 参数；pypi 引擎在镜像内空结果（上游 API 已废）、huggingface 探针失败，两者绑定保留待验证 |
| 后台收敛 | 2026-12-07 | pypi/huggingface 探针未过，解绑跳过接入；后台 profile 编辑收敛为优先级+备注（PUT 只收这两个字段，展示名/媒体类型/资源形态/通用标记改目录种子只读）；来源编辑器三页签合一页（媒体类型/资源形态只读徽标展示）；verify 为 builtin-batch 目录条目加不变量隔离（provenance pointer 唯一、legacy 计数剔除） | MEDIA/FORMS 枚举本轮不变；盘点结论：建议补 `live`（IPTV/直播源约 10 站）与 `doujin`（同人 19 站），unmapped labels（online_video→play、cloud_search→netdisk、subtitles→subtitle、buy→store）可映射到现有 forms，种子 forms 目前写死 ['info'] 待改进 |

| 标签词表扩展 | 2026-12-07 | 媒体类型新增 `live`（直播）、`doujin`（同人）；catalog 155 站按标签派生资源形态（54 play / 18 magnet / 7 netdisk / 4 store / 3 subtitle，其余 info），种子不再写死 `['info']`，magnet_search 标签正式落入 `magnet` 形态 | forms 由 catalog 标签派生（catalog.ts formMap），后台只读展示；dailymotion/vimeo 手工补 play |

| 站源分层文档 | 2026-12-07 | 新增 docs/23-source-tiers.md：按提取位置把站源分为 L1 内置引擎（11）/L2 自定义 xpath（6）/L3 独立提取脚本（0，未实施，候选 dmxq/2dfan/4kcz）三层，含各层约束、配置存放位置与新站判定顺序 | L3 仅登记判定标准与候选清单，架构决策（进程内 worker vs 独立渲染层）未做 |

历史证据（R1/R2 各轮实测、评估报告）保留在 `research/*.json` 与 docs/01、08、09、12。
