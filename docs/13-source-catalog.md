# 源站清单合并

状态：2026-11-30，Asia/Shanghai。已完成旧 demo 清单的静态合并、别名去重和历史评分留档；本批没有联网复测或启用新增站点。可直接查看 [完整总表](../sources/CATALOG.md)，机器数据在 [catalog.json](../sources/catalog.json)。运行时选源继续读取 [registry.json](../sources/registry.json)。

**R3-K（2026-12-05）起本目录转为只读参考**：catalog.json / CATALOG.md / recipes.json / registry.json 仅作首次启动种子与历史资料，运行真源与应用内验证见 [16 来源维护](16-source-maintenance.md) 与 [21 配方收敛](21-recipe-consolidation-plan.md)。`npm run sources:merge` 已归档，不再重新生成；新站点接入走后台自服务，不再进本目录。

## 输入与合并结果

| 输入 | 记录数 | 范围 |
| --- | ---: | --- |
| publisher 主清单 | 57 | skills/_shared/sources/catalog.json |
| resource-chat-for-worker 主清单 | 95 | sources.json |
| search-agent-probe 主清单 | 26 | registry/sources/ 下的 26 份文件 |
| Worker 补充资源收藏 | 128 | scripts/zhuiju-resources.json |
| Worker 用户补充列表 | 29 | observations/user-list-2026-11-14.json |
| 当前项目已集成来源 | 5 | 当前 registry.json 的五源快照 |
| 合计 | 340 | 三份主清单 178 条＋补充 157 条＋当前 5 条 |

340 条输入记录归并为 **207 个条目**，合并重复记录 133 条：

| 条目类型 | 数量 | 处理 |
| --- | ---: | --- |
| 站点 | 155 | 包含原有五源；其他为未重新验证的候选站点 |
| 软件项目 | 17 | GitHub 按 owner/repo 区分，保留项目原链接 |
| 工具／介绍页 | 12 | 共享介绍站的不同页面分别保留 |
| 订阅／配置接口 | 21 | 不作为可搜索网站启用，保留端口与路径 |
| 本机服务 | 1 | 旧 Prowlarr 配置；不导入认证信息 |
| 跨站搜索配置 | 1 | 旧网盘引擎代理；目标域名仅保留为历史元数据 |

SKILLS_ME 是文章与导出数据，没有独立源站注册表；本次不将文章中的全部外链变成搜索源。搜索执行通道、探针输出、运行配置与凭据不作为源站清单导入。旧项目代码没有导入或执行。

## 身份与去重规则

- 同一域名忽略 www、大小写和尾随点。其他域名仅在旧 Worker 显式 aliases 或同一条用户列表中列为多个地址时合并；域名关系是旧清单声明，不是当前跳转验证。
- 不按展示名自动合并，不把不同子域一律归为同站。工具页和接口按路径保留；同一主机的不同端口接口也分别保留。
- 当前五源的 ID 优先保留。Bangumi 的 bangumi／bgm、X 的 official-sns／x／xtwitter 均可从 aliases 和 provenance 回查。
- 旧 pansou ID 同时指网盘搜索站和 GitHub 项目，分别登记为 pansou、pansou-project，避免错误归并。
- URL 拒绝内嵌用户名密码，去除 query 和 fragment，避免继承推广或邀请码；原输入文件指纹保留在 inputs，未将认证字段、执行配方或请求头导入。

每条记录包含原清单名、文件、JSON pointer、原 ID、原名称、地址和挑选过的描述字段。340 条输入各有一条 provenance，名称和历史 enabled 不一致时保留双方值；共有 22 个条目存在这类差异，其中名称差异也包含正常别名，不据此判断站点不可用。

## 旧评分如何保留

旧口径互不等价，本批没有生成统一质量分，也没有改变当前优先级：

| 旧来源 | 留档内容 | 当前作用 |
| --- | --- | --- |
| publisher | tier、provides、retrieval 的分类／grade／order 与说明 | 描述与历史档位 |
| Worker | kind、categories、grade、旧验证日期与备注 | 描述与历史档位 |
| probe 来源表 | entities、access、biz、deliver、trust、weight | 描述与旧权重 |
| probe 质量表 | 16 条 ads／redirect／gate／title_q／broken／fresh 等记录，以及量表、权重和公式定义 | 历史评分，未重新验证 |
| Worker 收藏 | more／speed／clean／stable／ease、原 verification 与评分说明 | 旧收藏评分，不是本项目实测 |

这些数据在 provenance[].legacy；旧评分定义在 legacyRatingSystems。tagHints 仅对明确媒体标签作词表转换，doujin／person／general 等不强行映射为某种作品类型。全部导入标签都不能直接成为运行时能力声明。

当前集成状态单独保存在 integration；只有当前 registry.json 的五个来源启用。旧 enabled=true、trust 或五星评分不会自动启用来源。之后接入仍需补齐执行方式、真实搜索样本与能力范围。

## 复现与验证

~~~powershell
# 仅在本机旧目录仍存在、确实需要重新导入时执行；只读旧项目
npm run sources:merge
# 验证生成的独立清单，无需访问旧目录或联网
npm run verify
~~~

合并入口为 scripts/merge-source-catalogs.ts，纯去重逻辑在 src/catalog.ts；生成 sources/catalog.json 与 sources/CATALOG.md。再次导入会按旧文件重新生成，因此后续人工裁决应先固化进合并规则，不在生成文件里单独改后遗失。

本批 npm run verify 通过 83／83 项离线测试、32 个语法文件、17 份 JSON 与 74 个本地文档链接检查，未运行 tsc。重复生成 catalog.json 和 CATALOG.md 的 SHA-256 均相同。

验证包含 340 条输入完整归属、ID／身份唯一、输入 SHA-256 格式、16 条质量记录完整留档、旧启用状态与当前五源隔离、标签形状、地址和凭据字段检查。另有五项合并边界测试覆盖显式别名链、同名不同站、共享平台项目、接口端口、旧评分隔离和 ID 冲突。语法及离线测试不代表 155 个站点当前可访问。

下一步可基于这份清单按媒体与任务整理接入顺序，再单独确定源站评分与最终卡片排序规则。AI Search 与本机发帖仍按既定边界延后。

R2d 已接入独立的来源体验评分和排序；目录旧分数仍不导入，新规则、未评状态与维护方式见 [14 来源评分与排序](14-source-ranking.md)。
