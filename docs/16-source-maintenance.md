# R3 源站维护：后台与 SearXNG 的归属

状态：2026-11-30 形成 R3 设计；**2026-12-05 R3-K 配方收敛已实现**——三层验证收敛为应用内单一验证器＋受控探针门禁（决策记录见 [CHANGELOG](CHANGELOG.md)），后台可编辑声明式配方，新站点接入改为后台自服务。本文件是来源管理合同。

## 单一运行真源与种子资料

运行真源 = 应用 SQLite sources 表（含完整资料、绑定与声明式配方）。验证 = `src/source-validate.ts` 单一验证器（schema、host 硬校验、builtin 白名单、xpath 字段白名单）＋受控探针门禁（唯一接触真实站点的验证）。SearXNG settings.yml 受管块是唯一派生产物。

| 资料 | 角色 | 内容 | 不负责 |
| --- | --- | --- | --- |
| 运行站表（真源） | 应用 SQLite，单管理员后台 | sourceId、名称、已核对域名、能力标签、引擎绑定、**声明式配方**（builtin 或 xpath）、启停、评分、核验与故障状态 | 存放可执行代码（配方为纯声明式字段白名单）、用户侧的选择开关与积分 |
| 种子文件 | 首次启动一次性导入 + 只读参考 | catalog.json / registry.json / recipes.json / searxng-engines.json / ratings.json | 运行时不再读取；不与 DB 对 digest |
| SearXNG 有效配置 | `sources:build --apply` 从 DB 生成 | engines、唯一 shortcut、超时、JSON 输出、实例 secret／代理 | 第二份人工业务目录 |

后台可写配方是经评审的策略变化（风险与缓解见 docs/21 §5）：definition 为纯声明式字段白名单、searchUrl host 硬校验 ⊆ allowedHosts、probe 门禁强制、审计含 before/after digest。builtin 引擎名对照代码白名单 `BUILTIN_ENGINES`（扩名单是故意的代码改动）。

registry.json 与 ratings.json、catalog.json、recipes.json 均为**首次启动种子／只读参考资料**，运行时以数据库为准。现有五源保留启用状态（核验记录来自 R2d 实测登记），人工分值仍全未评；其他目录站点以 `catalog_only` 导入，不自动执行。非站点条目（工具、介绍页、配置接口）继续只作目录资料，不导入站表。catalog.json 已转只读参考，`sources:merge` 归档不再重新生成。

## 后台页面和人工评分

来源列表可以按媒体、目标、启停、接通状态、评分是否过期筛选，默认显示已接通来源。每行显示名称／域名、支持目标、有效分、已评覆盖率、最近核验时间、引擎状态及启停开关；访问体验与连接健康分栏展示。

人工评分页沿用 [五维标准](14-source-ranking.md)：广告干扰、跳转、门槛、标题、链接落地。每维是“未观察／0／1／2”单选，旁边显示对应判据；不是让模型打分，也不从接口非空自动勾好评。

1. 管理员打开站点及少量公开结果页面，人工判断，不下载文件也不要求绕过验证码或付费。
2. 对实际观察到的维度勾选档位，填写样本页面／异常说明；无法观察保持未评。
3. 保存时记录管理员、核验日期、证据引用、旧值和新值；审计记录不含 Key 或票据。
4. 有效分与覆盖率由后端计算，页面不能提交一个任意总分。未评中性、30 天过期的默认规则继续使用；有效期可在后台有界设置，历史测量值保留。
5. 测试连接只更新搜索健康，不改变人工分；修改评分不自动启用来源。

源站关闭是业务门禁：马上禁止新请求／新轮次／等待队列对它发起查询，并在每次实际调度前重验。已发出的请求尽力取消；旧聊天中的结果仍是历史，不批量删除。即使 SearXNG 仍注册着该引擎，应用也不得执行它。

## 状态和启用条件

来源同时保存 desiredEnabled（管理员开关）和 readiness（是否可以执行）。有效可查询条件为两者同时满足，并通过当前任务硬约束。界面不能只显示一个“开”字掩盖缺失配方。

| 状态 | 含义 | 处理 |
| --- | --- | --- |
| catalog_only | 只有候选记录 | 可人工评分，不能查询 |
| recipe_pending | 站点资料已有，缺执行配方 | 后台提示需要适配；不能靠填写域名直接启用 |
| engine_missing | 应有配方，但实例未注册对应引擎 | 不发请求；显示配置问题，不作为正常空结果 |
| verification_pending | 新／变更的配方尚未通过受控实查 | 在管理员检查成功前不面向访客启用 |
| ready | 配方、映射、实例注册和核验均满足 | 开关打开后进入任务适配与评分排序 |
| cooling_down | 近期出现限流、超时或解析异常 | 暂时跳过，明确可重试时间；不永久扣体验分 |
| disabled | 管理员关闭 | 永不因健康恢复或镜像更新自动打开 |

“连接成功”至少检查实际响应引擎、允许的结果主机、解析结构与故障列表。正常空可以证明链路完成，不能证明结果提取正确；新配方启用前至少用一个已知有结果的查询检查提取。不得从 HTTP 200 或旧 probe 成绩直接提升到 ready。

健康记录以 sourceId＋engineName＋recipeVersion 维护，区分 empty／timeout／429／解析失败／scope rejected，不混成新的体验总分。健康只形成当前不可用的过滤／冷却门禁；合格来源之间仍只按人工有效分排序，同分按 sourceId。

## 新站点接入流程（后台自服务）

1. 管理员在后台"来源"页新建草稿（sourceId、名称、域名），或从候选目录选既有站。
2. 在"引擎绑定与探针"页签选择执行配方：SearXNG 内置引擎（对照代码白名单）或自定义声明式 XPath 配方（搜索 URL、四个提取 XPath、唯一 shortcut）；已核对域名必须包含配方声明的搜索域名（硬校验）。
3. 保存配方 → 状态 `verification_pending`；`npm run sources:build -- --apply` 写 settings.yml 受管块 → 部署者重启 searxng → 实例注册引擎（builtin 引擎已在注册表中，无需重启）。
4. 后台受控探针（known-result 查询＋结果域核对＋解析检查）：通过即写入核验记录、进入 `ready`；失败停在 `verification_pending`，不承诺"输入域名便支持任意站"。
5. 人工抽查结果域后打开启用开关。人工评分可先后进行，未评不阻止已核验站点运行。

2026-12-05 首批实接验收样本（github/youtube/npm/huggingface 内置引擎 + reimu XPath 配方）见 [CATALOG.md 首批实接记录](../sources/CATALOG.md)。需单独评审的适配（非声明式 API、需登录站点）仍走开发者代码路径。

## 生成、应用和漂移诊断

命令已落定（`scripts/sources.ts`，`npm run sources:*`）：

| 命令 | 做什么 | 副作用边界 |
| --- | --- | --- |
| `sources:export` | 导出可移植的后台站表、评分与核验摘要到 `data/sources-export.json`（`--out=` 可改） | 默认脱敏，不导出密钥／主站令牌 |
| `sources:import <file>` | 按 sourceId 导入业务设置；`--dry-run` 事务内预演后回滚 | 校验冲突；文件里标为启用但本机不可执行的来源保持关闭并报告；不覆盖本地秘密 |
| `sources:build` | 从 DB 配方生成 manifest（`docker/searxng/manifest.json`）；`--apply` 同时替换私有 settings.yml 的受管区 | 不查询源站、不调用模型、不操纵 Docker；无时间戳与随机量，重复生成一致 |
| `sources:check` | 比对 DB 配方版本、manifest 和实例 `/config` 注册；默认读一次 GET /config，`--offline` 跳过 | 只读检查；报告 `recipe_corrupt`／`engine_missing`／`verification_pending`／`manifest_missing`／`manifest_outdated`；有问题时退出码 1 |
| `sources:probe <id> --query=` | 点名一个 sourceId 执行有界测试，通过则写入核验记录 | 明确真实检索，不全量扫站或自动扣主站积分 |

manifest 包含 sourcesVersion、generator、预期 SearXNG 镜像、每个引擎的 engineName／kind／recipeVersion／sourceHosts。摘要只覆盖非敏感配置，不包含 secret／代理认证。相同输入产物可重现，不把当前时间或随机 secret 混入业务版本。

应用启动只做 DB 自洽校验（配方 schema 正确、绑定指向自身表内配方），不再与发版文件对 digest；再读取 SearXNG 的已注册引擎：运行时每次发现实例（或后台"检查实例"）都把注册结果写回库，来源状态里的"实例缺引擎"以此为准；**SearXNG /config 只能观察注册能力，不能证明 XPath 配方内容与磁盘文件一致**，因此后台只显示 `engine_missing`／`verification_pending`，不显示"已加载同一配方"。

受管部署的推荐方式（R3-E 实现容器时落地）：应用包持有全部已批准配方；config-init 写入专用配置卷；SearXNG 只读挂载该产物。业务开关和评分留在数据库，日常关站无需重启 SearXNG。配方包升级／实例 secret 或搜索代理变更才生成新版本并要求部署者执行对应服务重建；界面显示 desiredVersion／lastVerifiedVersion 与待应用状态。

Web 进程不得挂 Docker socket 或拿宿主 Docker 管理权限。后台只能保存需要应用的设置和生成受限导出；部署者在宿主运行文档里的配置应用命令。生成失败保留旧配置，启动验证失败可回退上一版，不能把一个空 engines 段写成“成功”。

开发期 SearXNG 由 compose.yaml 编排（原 search:up 已删除）；线上配置应用走后台"来源"页或 `sources:build --apply`，不让线上镜像假定宿主有源码、Node CLI 或 Docker 命令。

## SearXNG 侧的规定

- 业务字段（媒体标签、目标、体验分、用户来源范围）只在应用维护；SearXNG categories 不作为业务意图词表。
- 显式 engines 参数与查询控制语法校验继续执行；返回 engines／专属主机仍需复核，不能让用户文本扩大引擎范围。
- 受管实例只注册当前配方包需要的内置／自定义引擎，不开放公共 SearXNG 界面和随机全网 fan-out。内置列表可用 use_default_settings 的 keep_only 控制，需按本项目固定镜像实测（S35），不直接套最新文档到旧镜像。
- SearXNG disabled 表示默认停用，inactive 的含义不同，均不等同于应用后台的业务开关（S34）。应用不通过改这些值同步每次评分或关站。
- 启动模板、受管 engines、私有 secret／代理分开处理；不覆盖其他项目配置，不在公共导出中携带服务密钥。
- 上游页面结构变动时，只更新配方和相应核验版本，不要求用户重新给站点五维打分；体验确实变化时才人工复评。

若部署者接自己的外部 SearXNG，后台可以改地址和凭据，sources:check 只读检查。应用不会接管远端配置或替它重启；远端维护者按导出的配方应用。没有可验证 manifest 时明确显示 recipeVersion 未验证，注册同名不能直接确认为兼容，需管理员受控 probe 和显式登记。外部实例功能在普通受管 Compose 可用后验收，不影响默认两容器部署。

## 更新和故障操作表

| 修改 | 在哪里改 | 是否要应用／重启 SearXNG |
| --- | --- | --- |
| 体验分、日期、证据 | 后台评分页 | 否 |
| 已 ready 来源的启停 | 后台列表 | 否；调度前即时门禁 |
| 展示名、媒体／目标标签 | 目录种子（sources/catalog.json），后台只读展示；2026-12-07 起后台只可改优先级与备注 | 否，新轮次使用 |
| 当前批量、应用查询超时 | 后台搜索设置 | 否，在程序硬上限内生效 |
| 应用侧 SearXNG 地址／访问凭据 | 后台搜索设置 | 否，重新检查注册与兼容性 |
| 新增站点或改配方（builtin 选择 / 声明式 XPath） | 后台"来源"页（写 DB 真源） | builtin 引擎否；xpath 配方是——`sources:build --apply` + 重启 searxng + probe 后确认 |
| SearXNG 镜像或底层代理／实例 secret | 部署配置／受控私有设置 | 是；只操作指定实例 |
| 从旧 demo 再导入目录 | 开发者 merge，再受控导入候选 | 否；不影响运行启停或评分 |

## 本批验收约束

R3-B 要证明：业务表只有一个运行真源；后台不能启用不存在的配方；旧分不会变成新分；无 Key／无主站的普通模式能维护来源；关站后不会再调度；生成确定性且不泄漏私有配置；缺引擎／旧配方不被当正常空；容器更新保留人工设置与禁用状态。

R3-C 要证明：同一目标"继续"不会再遍历已完成来源；查询条件变更会重新筛选；评分改变只影响新轮；关闭来源对等待中的轮次也有效；进度 cursor 不可用于越权启用来源或扩大预算。假数据通过与真实配方成功分别报告。2026-12-02 的离线证据：前四项由 `tests/rounds.test.ts`、`tests/source-store.test.ts`（关站后下一请求不再发出）与 `tests/runtime-round.test.ts`（真实运行时链路）覆盖；第五项 cursor 只携带目标指纹与已查来源，签名不符即 400，不携带任何授权字段；**真实配方与真实模型下未实测**。等待队列尚不存在。

## 当前实现（R3-K，2026-12-05）

| 合同项 | 实现与证据 | 未覆盖 |
| --- | --- | --- |
| 单一验证器 | `src/source-validate.ts`：validateProfile／validateBinding／validateDefinition 白名单校验；`npm run check` 全绿 | 非声明式 API 配方（需单独评审，未实现） |
| DB 配方真源 | sources 表 `recipe` JSON 列 + `recipeVersion` 内容 digest（schema v6 迁移）；审计含 before/after digest | — |
| 后台配方编辑 | 来源页引擎绑定页签：内置引擎下拉 + XPath 7 字段表单；无头 Chrome 验收（创建→绑定→保存，0 CSP） | probe→ready 的 UI 闭环仅以 API 实测（真实站点） |
| 后台自服务接入 | 首批 5 站经 API 实测接入（github/youtube/npmjs/huggingface builtin + reimu xpath），全部 probe verified + 启用；证据见 CATALOG.md | 其余 ~150 站未接入；probe 大结果集有 20s 预算上限（huggingface 大查询 request_failed，小查询通过） |
| DB 真源生成管线 | `sources:build --apply` 从 DB managedBlock 写 settings.yml；K2 golden 比对与旧配方包逐字节一致 | 容器内 config-init 与"待应用"状态（R3-E 已交付容器栈，语义同此流程） |
| 旧文件降级 | recipes.json/registry.json/catalog.json 仅首启种子；运行时不读；`sources:merge` 归档 | — |

官方依据来自 [来源登记](../research/source-register.json) 中的 S1、S29、S34、S35；实际当前实现以 [R2d 规则](14-source-ranking.md) 与 scripts/sources.ts 为准。
