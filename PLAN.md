# 批次与执行记录

## 当前批次：R3 实施（R3-A／R3-B／R3-C／R3-D 基础已交付，2026-12-02）

用户确认五项方向：容器发布、默认隐藏的主站子域／令牌关联、单管理员和后台日常配置、浏览器历史＋简洁聊天、人工评分与关站，以及应用／SearXNG 两侧源站维护。2026-11-30 形成计划；2026-12-01 先做 git 基线提交，随后 R3-A、R3-B 基础落地（见下方记录）；2026-12-02 R3-C 分轮聊天基础与 R3-D 主站关联基础落地。

详细实施合同见 [15 R3 计划](docs/15-r3-plan.md)，两侧维护见 [16 源站维护](docs/16-source-maintenance.md)，只读参考 hah-client 的事实和差异见 [R3 参考记录](research/r3-reference.json)。

| 子批次 | 交付 | 当前状态 |
| --- | --- | --- |
| R3-A | SQLite 持久设置、单管理员登录／恢复、API Key 等后台配置 | **基础已交付 2026-12-01**（见下节）；待：模型／搜索连接检查按钮 |
| R3-B | 后台人工评分／启停、引擎映射、生成配置／manifest、漂移诊断 | **基础已交付 2026-12-01**（见下节）；待：容器内应用配置（R3-E）、五源人工抽查 |
| R3-C | 简洁 chat、本地持久历史、可选标签、按评分每轮默认查 3 个新站 | **基础已交付 2026-12-02**（见下节）；待：轮次状态／取消端点、排队（持久幂等已随 R3-D 落地） |
| R3-D | 默认隐身的主站关联、余额和每轮幂等扣积分 | **基础已交付 2026-12-02**（见下节）；核对后不需要子域票据桥接；待：真实主站在线验收、`/api/chat/rounds/{id}`、排队 |
| R3-E | 应用＋SearXNG 容器发布包、初始化、探活、备份恢复、反代文档 | **基础已交付 2026-12-02**（见下节）；待：容器内实跑验收（空卷首启／升级保留／恢复解密，需 Docker 环境） |
| R3-F | 两种模式与共享预算的集成、浏览器、容器和受控真实样本验收 | 未开始 |
| R3-G | 模型服务商通用化（预设模板）、访问三档彻底隐身、SearXNG settings.yml 应用持有、来源备注列 | **基础已交付 2026-12-02**（见下节）；待：模板真实调用验收、容器内回归 |
| R3-H | 判定链合并：任务/资源种类/交付形式三层并为单一 forms 标签层，取消前台目标与后台角色组，来源增"通用发现源"布尔 | **基础已交付 2026-12-03**（见下节）；待：模型理解 forms 的真实调用验收 |
| R3-K | 配方系统收敛：三层验证合一为应用内单一验证器＋探针门禁，DB sources 表为配方真源，后台可编辑声明式配方，剩余站点批量接入 | **已交付 2026-12-05**（见 [21 配方收敛](docs/21-recipe-consolidation-plan.md) 与 [16 来源维护](docs/16-source-maintenance.md)）；首批 5 站真实接入 probe verified（见 sources/CATALOG.md） |

R3 明确改变的旧方案：用户不再手选来源；来源先按能力过滤后仅按有效人工分排序，旧 priority 不作隐藏权重；首轮取少量站点，继续对话再推进其他站点；全量历史只保存在浏览器，后端仅持久化配置／安全／额度／幂等元数据。R3 实现后才替代当前单源＋一次自动补查的运行方式。

普通自部署实例填写自己的 API Key 即可工作；主站关联能力默认关闭且前后台隐藏。启用后服务令牌只留后端；主站登录 cookie 写在注册根域上、兄弟子域能收到，所以沿用 hah-client 同款的"读 cookie → 签票 → redeem"设计，不做跳转桥接（2026-12-02 核对）。主站入口缺失时不越界改其他仓库。关联模式失效不免费降级。

本批没有修改 hah-client、主站、运行代码或容器，没有模型／扣积分调用与发布动作。下一实施批次从 R3-A 开始，后台与持久配置先落地；人工抽查和扩展 155 个站点不作为前置门槛。

规划验证：npm run verify 通过，94／94 项原有离线测试、20 份 JSON、116 个本地文档链接，0 外部调用；未新增功能测试，不将本次绿色记作 R3 能力验收。hah-client 参考文件指纹前后相同。

### R3 开工前前端选型调研（2026-12-01，仅调研）

用户确认前置测试完成，R3 从 R3-A 开始；界面方向为“用户侧只有左侧会话历史＋右侧聊天框，可配置项全在管理员后台”。选型调研与依赖清单见 [17 前端选型](docs/17-frontend-stack.md)，来源登记新增 S37～S46。结论为建议，**未拍板、未安装依赖、未改前端代码**。

- 本地事实：现有 CSP 禁内联脚本与 eval；无构建链；浏览器不能运行 TS。`src/storage.ts`、`src/settings.ts` 已有 R3-A 后端底稿（node:sqlite、scrypt、AES-GCM、会话／CSRF／限流），但未接入 `server.ts`、无对应测试；Git 仓库尚无提交。
- 建议栈：Preact 11.2.0 + htm 3.1.1，无构建、vendoring 到 `web/vendor/`、import map 以 CSP 哈希放行；前端 JavaScript + JSDoc；IndexedDB 原生封装；无 Markdown／路由／状态库；运行时 npm 依赖保持为零。Vue／Alpine／Solid／Svelte／React／Tailwind 的排除理由见文档。
- 待用户拍板：是否采用该栈、是否引入 typescript 仅作类型检查、signals 是否按需后引、开工前是否先做 git 基线提交。

### R3-A 实施记录（2026-12-01，基础已交付）

用户拍板改用 **shadcn/ui + TS 类型检查**，并说明旧 `web/` 页面是测试产物不保留。shadcn 官方只支持 React（Next／Vite／TanStack／Laravel／React Router／Astro），Preact 移植均为非官方，因此弃用上文 Preact 方案。Git 仓库当时没有配置 user.name／email，基线提交延后到 R3-B 开始时完成（见下节）。

栈：React 19.3.1、Vite 8.4.0、Tailwind 4.3.5（`@tailwindcss/vite`）、shadcn 4.23.1（radix-nova、Lucide、`tw-animate-css`）、TypeScript 7.0.2、`@types/node@24`。全部为 devDependencies 或被打包进 `web/dist/` 的前端依赖；服务端仍零运行依赖。

后端（已接线）：`src/storage.ts`／`settings.ts` 底稿接入 `src/server.ts`；新增 `GET /api/bootstrap`、`POST|GET|DELETE /api/admin/session`、`GET|PUT /api/admin/settings`（`expectedVersion` 防覆盖）、`PUT /api/admin/account`（改密即撤销旧会话并续发新 cookie）、`/health/live`、`/health/ready`（未配置返回 503）；HttpOnly＋SameSite=Strict cookie，HTTPS 部署加 Secure；写操作校验 `x-csrf-token`；静态文件只从 `web/dist/` 提供，`/assets/` 一年 immutable，未构建时 404。`createRuntime({snapshot})` 每轮读取 SQLite 当前配置，SearxngClient 支持可选超时与 Bearer 凭据，`ModelConfig.maxOutputTokens` 真正生效。`scripts/admin-reset.ts` 提供容器内重置。主密钥不匹配时抛出 `invalid master key`。

前端（已交付）：`web/src/admin/` 登录页＋设置页（模型：提供方／模型 ID／Key 只写不回显／Cloudflare Account／输出模式／推理强度／超时／输出 token；搜索：地址／语言／超时／凭据；管理：站点名／访问范围／修改账号）；`web/src/user/` 左侧会话列表＋右侧聊天壳，对接现有 `/api/search`，移除模式／来源控件，访客受限与未配置状态有明确提示。响应头 CSP 保持严格；sonner／next-themes 因运行时注入 `<style>` 被 CSP 拦截而移除，改用页面内提示。

验证证据（分别记录）：
- 离线：`npm run check` 通过——tsc 两套配置 0 错误；`node --test` 103/103（新增 `tests/storage.test.ts` 6 项、`tests/server-admin.test.ts` 3 项，覆盖首启／限流／改密撤销／秘密保留与清除不回显／版本冲突／CSRF／HEAD 不存在构建／路径穿越）；`verify` 含 24 份 JSON、120 个本地链接。
- 浏览器：无头 Chrome 实际加载 `/`、`/admin/`，登录后进入设置页，0 条 CSP 违规、0 未捕获异常（截图未入库）；仅有 favicon 404（已补 `web/public/favicon.svg`）。
- 在线：以管理员会话发起 1 次智能搜索，模型调用 HTTP 200（配置确由 SQLite 读出）；SearXNG 因本机 Docker 未运行而不可达，检索分支**未取得在线证据**。共消耗 1 次模型调用（约 13 秒），未报告 usage。

未做／下一步：模型与搜索"连接检查"按钮（需显式标注消耗额度）；`model.endpoint` 字段为预留，运行时不读取；用户页历史仍是内存态（IndexedDB 属 R3-C）；`/api/status`、关键词模式与 demo 控件为迁移来源，R3-C 移除；反向代理与 `PUBLIC_ORIGIN` 的线上配置属 R3-E。

### R3-B 实施记录（2026-12-01，基础已交付）

用户要求"初始化 git 提交，继续下一批"。仓库此前无 user.name／email，已设置**仓库本地**身份 `ckmsr <ckmsr@localhost>`（未改全局配置，可用 `git config user.*` 更正后 `--amend`），基线提交包含 R3-A 全部内容。

运行站表（`src/source-store.ts`，SQLite schema v2）：`sources`／`source_ratings`／`source_audit`／`source_health` 四张表；首次启动把 `sources/catalog.json` 的 155 个站点导入为候选（150 个 `catalog_only`）、把 `sources/registry.json` 五源按现状导入为已启用并带种子核验记录；`sources/ratings.json` 只提供五维策略与有效期默认值（30 天，后台可改 7～365），五源仍全部未评，旧 demo 评分不导入。之后的启动只按 sourceId 补入新目录候选，不触碰管理员编辑、开关与核验记录。

配方包（`sources/recipes.json`，`src/recipes.ts`）：五条配方（内置 nyaa／steam／mwmbl，XPath aiya423down／aiyaghxi，XPath 定义仍在 `sources/searxng-engines.json`）；每条配方有内容摘要 recipeVersion，整包有 bundleVersion；`manifestOf` 与 `managedBlock` 均为确定性输出，两次 `npm run sources:build` 产物 sha256 相同，manifest 不含密钥／代理。`search:up` 改为从配方包生成受管区并写 `docker/searxng/manifest.json`（已忽略）。

状态机（评估而非存储）：`catalog_only`（未绑定、未编辑）→ `recipe_pending`（已编辑或引擎不在配方包）→ `engine_missing`（实例未注册，含"未检查"）→ `verification_pending`（未核验或配方版本已变）→ `cooling_down`（15 分钟内最近 3 次均失败，冷却 10 分钟）→ `ready`／`disabled`。只有 `ready` 进入调度；运行时每轮从库读有效来源，**每次实际请求前再过一次闸门**，关站、冷却、引擎缺失都以失败类型（`source_disabled`／`cooling_down`／`engine_missing`）报告，不当作空结果。启用开关对不可执行来源返回 409 `source_not_ready`；绑定只能选配方包内引擎，已核对域名必须包含配方声明域名，任何绑定变化都作废旧核验。

后台与接口：`/api/admin/sources`（列表＋策略＋配方包＋实例快照）、`/{id}`（详情含评分／审计／请求记录）、`/{id}/profile|enabled|binding|rating`（PUT）、`/{id}/probe`（POST，一次真实请求，只有返回结果全部在已核对域名且引擎来源一致才记核验；正常空不算）、`/check`（POST，只读 GET /config 后比对绑定／配方版本／manifest／实例注册）、`/export|import`（导入默认预览不落库，文件里标为启用的来源若本机不可执行则保持关闭并报告）、`/policy`。写操作全部写审计（操作人、前后值）；评审人与日期由会话和服务器时钟给出，页面不能提交总分或评审人。前端 `web/src/admin/Sources.tsx`：筛选列表（默认已登记来源）、启停、站点资料、引擎绑定与探针、五维评分（未观察／0／1／2＋证据）、审计与请求记录、漂移检查面板；管理后台顶部增加"设置／来源"导航。

命令：`npm run sources:list|export|import|build|check|probe`（`check` 默认读实例，`--offline` 跳过；`import <file>` 落库，加 `--dry-run` 只预览）。

验证证据（分别记录）：
- 离线：`npm run check` 通过——tsc 0 错误；`node --test` 112/112（新增 `tests/source-store.test.ts` 8 项：种子、启用门禁、绑定与核验作废、评分校验与审计、漂移检查、冷却、导出导入、运行时关站与缺引擎；`tests/server-admin.test.ts` 增 1 项：401／CSRF／409／400／导出不含密码）；verify 26 份 JSON、124 个本地链接。
- 浏览器：无头 Chrome 登录 `/admin/#sources`，列表 5 条、详情四个页签可切换，0 条 CSP 违规／控制台错误（截图未入库）。
- 在线：**未取得**——本机 Docker 仍未运行，SearXNG 不可达，漂移检查返回 `instance_unreachable`，探针未对真实站点执行；五源带种子核验只代表 R2d 实测，不是本批复核。

未做／下一步：容器内 config-init 与"待应用"状态属 R3-E；来源接入新站点（目录候选绑定内置引擎→探针→启用）流程已可用但未对真实站点走通；共享额度／队列属 R3-D／F；`priority` 字段仍参与 R2d 排序，R3-C 改为只按人工分；registry.json／ratings.json 仍被 CLI 预览脚本与 verify 读取，R3-C 一并收口。

### R3-C 实施记录（2026-12-02，基础已交付）

用户要求"继续"，进入分轮聊天。本批只改 resource-search-agent，未提交到主站、未部署，**未发起任何真实模型或 SearXNG 调用**。

后端：新增 `src/cursor.ts`（HMAC-SHA256 签名 cursor，生产密钥由主密钥派生，`bad_signature` 拒绝、格式或过期则从头开始）与 `src/rounds.ts`（`runRound` 分轮编排）。选源先过硬能力过滤，再**只按当前有效人工分降序、同分按 sourceId**（`ranking.ts` 新增 `byQuality`，旧 priority、prefer 与角色不再影响站点顺序）。每轮取 N 个未查来源（新设置项 `search.sitesPerRound`，后台"搜索"页可改 1～5，默认 3），最多并发 2 个源请求，每源请求前重过闸门。轮次类型由最后一句话判断：纯"继续"不再做意图提取，只查未查过的来源；"重试"重新纳入失败源；同目标的其他话（追问、评论）不发起搜索（`no_search`：`same_target`／`explain_existing`）；改目标或条件按新任务重置并在结果里说明；全部查完返回 `all_sources_queried`。可选复查只标记相关性，不再换词或另开一批。类型／目标标签是显式条件，覆盖模型对这两个字段的判断；后台提供的标签只含启用来源能覆盖的取值，其余作为覆盖缺口提示。

接口：`POST /api/chat/rounds`（roundId＋有限消息＋可选标签＋cursor；SSE `progress`／`result`／`error`）**替换** `/api/search` 与 `/api/status`，访客受限、未配置、并发互斥（同一时刻一轮，409 `search_in_progress`）、Origin 检查沿用。同一 roundId 且内容相同在 10 分钟内重放已存结果（进程内最多 50 条），内容不同返回 409 `round_id_reused`。`GET /api/bootstrap` 增加 `sitesPerRound` 与 `labels`。CLI 样本脚本（`eval:app`、`eval:app:ranking` 等）不再访问已删除的 `/api/search`，改为进程内调用原单次编排（`scripts/lib/legacy-run.ts`），口径不变。每轮写入 `eval/runs/*-round-<id>.json` 的报告**只含元数据**（轮次、状态、本轮所查 sourceId、用量），不含查询原文、意图或结果正文。

前端：`web/src/user/App.tsx` 重做——会话、结果卡、标签与来源进度（cursor）存 IndexedDB（`resource-search-agent-history`），刷新后恢复；进行中的一轮刷新后标记为"未取得结果"；可删除单条或清空；停止按钮取消实际请求；服务端拒绝失效 cursor（400 `invalid_cursor`）时清掉该会话的进度并提示重新说明目标，不会卡死。`components/ui/select.tsx` 改为**原生 `<select>` 封装**：Radix Select 会在运行时注入 `<style>`（popper 视口样式与随滚动条宽度变化的滚动锁样式），被 `style-src 'self'` 拦截，哈希白名单也不可行；在"不放宽 CSP"的约定下弃用，选项列表改由浏览器绘制。

验证证据（分别记录）：
- 离线：`npm run check` 通过——tsc 两套配置 0 错误；`node --test` 127/127（新增 `tests/rounds.test.ts` 13 项：签名往返与篡改、只按人工分排序、首轮不超批量、继续只用未查源、改目标重置、同目标不重复、失败源不自动重试、进度随配置变化标为 adjusted、篡改拒绝／过期重来、标签优先与覆盖缺口、请求拒收多余字段与并发上限、无模型不当空结果、续接词识别；新增 `tests/runtime-round.test.ts` 1 项：真实运行时链路（库→模型适配→SearXNG 适配→请求前闸门）走首轮／继续／查完，并核对报告只含元数据）。
- 浏览器：无头 Chrome 对真实前端＋假运行时（临时夹具，不入库）执行发送→继续→查完、刷新恢复、标签选择与清除、伪造 cursor 后恢复、新建对话；后台登录、设置页四个下拉、"每轮查询站点数"、来源页三个筛选；三种窗口尺寸无溢出。0 条 CSP 违规、0 未捕获异常；替换 Select 前实测有 2 条 `style-src` 违规。
- 在线：**本批未取得**——未调用真实模型与 SearXNG（本机 Docker 未运行）。

未做／下一步：`/api/chat/rounds/{id}` 轮次状态／取消端点、轮次幂等元数据持久化与访客排队（计划每访客 1 轮、实例 2 轮、队列 4）未实现，随 R3-D 的扣费幂等一起做；重放缓存仅在进程内，重启后同一 roundId 会重新执行；cursor 携带目标指纹与已查来源，不含来源配置版本，配置变化以 `adjusted` 状态说明而非重置；registry.json／ratings.json 仍被 `sources:rank` 与 verify 读取，收口顺延；真实模型下的分轮效果（意图提取对"继续／追问／改目标"的判断）未实测。

### R3-D 实施记录（2026-12-02，基础已交付）

用户指示"主站关联计划使用 hah-client 的同款管理员单登录设计和主站关联令牌，继续"。本批只改 resource-search-agent；对主站插件 aiya-core 与前台 front-station **只读核对，未修改**；未部署，**未向主站发出任何真实请求、未真实扣费**。

核对结论（文件指纹与已核实事实见 [R3 参考记录](research/r3-reference.json)）：主站前台把登录 cookie `aiya_session` 写成 Domain＝注册根域（HttpOnly、SameSite=Lax），兄弟子域的请求自动携带；因此沿用 hah-client 同款设计——后端读 cookie → 以其中的主站 bearer 调 `POST /auth/tickets` 签 60 秒一次性票据 → 用服务令牌 `POST /auth/tickets/redeem` 换取可信身份。**原计划的 state 跳转桥接与 `/api/site/*` 不需要，未实现**；管理员登录沿用 R3-A 的应用自身会话（比 hah-client 更严，未改）。与 hah-client 的差异保留：core 配置失效或主站失联时 fail-closed，不降级为免费游客。主站合同已核实：spend 的 userId≥1、amount≥1、source `^[a-z0-9_]+$`、ref ≤64、dedupe ≤80，账本 `UNIQUE(dedupe,user_id)`，重复返回 `duplicate:true`，余额不足 409 带 `data.balance`，账号停用 403，账本默认留存 30 天（可配至 3650）。

后端：新增 `src/site.ts`（`SiteClient`：identify／balance／spend／probe；身份缓存 60 秒、失败 15 秒；5xx／网络／超时／畸形应答一律视为结果未知）与 `src/ledger.ts`（`RoundLedger` 状态机：begin→setCharge→finish／interrupt；dedupe＝`rsr:`＋sha256(实例:拥有者:roundId) 前 48 位，ref＝`search:<roundId>`，source＝`search_round`）。`src/settings.ts` 访问范围增 `core`，新设置组 `site{serviceUrl,loginUrl,pricePerRound}`（0～100000，0 为免费）与只写秘密 `siteServiceKey`；能力开关来自部署环境（`SITE_INTEGRATION_ENABLED=1`、`SITE_SESSION_COOKIE`，默认 `aiya_session`），关闭时后台不显示主站选项、不能选 core，库里若存着 core 则按"仅管理员"运行。SQLite schema v3 新增 `rounds` 表与 `meta.instance_id`（不存原文，保留 400 天），启动时把遗留 running 行标为 interrupted。`src/rounds.ts` 在意图提取之后、SearXNG 批次之前调用 `billing.beforeSearch`（阶段 `charging`），拒绝／未知时不查来源。`src/server.ts`：core 下 bootstrap 返回 `site{configured,available,loginUrl,pricePerRound,identity,balance,disabled}`；轮次先核身份（匿名 401 `site_signin_required`、封禁 403 `site_account_disabled`、失联 503 `site_unavailable`）→ 幂等登记 → SSE → 扣费；新增 `POST /api/admin/settings/site-check`（假票据 redeem 探测，不扣积分）。修复了实施中发现的一处真实缺陷：被拒／未知结果曾进入重放缓存导致同轮无法重试。

前端：后台"管理"页访问范围增"主站关联"（仅能力开启时可选），新增"主站"标签页（服务地址、登录页、每轮积分、服务令牌只写不回显、"检查主站连接"，有未保存修改时按钮禁用），就绪状态在 core 下增"主站"。用户页先取 bootstrap：显示"主站用户 · 余额"、输入框旁每轮价格；未登录显示登录主站入口，账号停用、主站不可用、配置不完整各有明确提示且不能发送；结果卡显示扣费说明（已扣／duplicate／免费／未扣费原因）。本地历史按身份分库（`resource-search-agent-history-site-<userId>`）。扣费未知与被拒（未扣费）的轮次都提供"重试本轮"，沿用同一 roundId 与 dedupe。

验证证据（分别记录）：
- 离线：`npm run check` 通过——tsc 两套配置 0 错误；`node --test` 134/134（新增 `tests/site.test.ts` 5 项：cookie 读取、身份缓存／封禁、失联与错密钥 fail-closed、spend 形状与分类、probe；`tests/server-site.test.ts` 2 项端到端：普通模式零主站请求、切换校验、匿名／封禁／失联、bootstrap 形状、余额不足不检索、扣费与账本行、重放、`round_id_reused`、unknown 同 key 重试、duplicate、no_search 免费、管理员免费、崩溃后不重跑、重启后幂等、开关关闭时隐藏并按 admin 运行）。
- 浏览器：无头 Chrome 对真实前端＋真实运行时（临时夹具，假主站／假模型／假 SearXNG，不入库）验证——匿名提示与发送禁用；登录后头部身份余额、每轮价格、首轮扣费 3 余额 97；刷新恢复且历史在 `…-site-7` 库；余额不足显示"本轮未扣费，也没有搜索"与"重试本轮"，充值后重试沿用同一 dedupe 扣费成功；主站失联显示扣费未知并只允许同轮重试，恢复后重试成功且不重复扣费；封禁账号显示"该主站账号已停用"；后台"主站"页字段、检查按钮（密钥被接受／被拒两种结果）、保存后版本递增、就绪状态随访问范围变化。0 条 CSP 违规、0 未捕获异常。
- 在线：**本批未取得**——真实主站 cookie 的子域到达与真实扣费未验收，需用户提供主站测试地址与服务令牌后单独执行。

未做／下一步：`/api/chat/rounds/{id}` 轮次状态／取消端点、访客排队（每访客 1 轮、实例 2 轮、队列 4）未实现；主站身份失效只能靠 60 秒缓存到期重验，没有撤销通道；模型／搜索连接检查按钮仍未做；R3-E 容器发布包与 R3-F 验收未开始。

### R3-E 实施记录（2026-12-02，基础已交付）

交付文件：`Dockerfile`（多阶段：build 阶段 `npm ci`＋Vite 构建＋`sources:build` 确定性生成 manifest；runtime 阶段 `node:24-slim` **零运行时 npm 依赖**、非 root、`/app/data` 卷、内置 `HEALTHCHECK /health/live`）、`compose.yaml`（app＋searxng：端口只绑宿主回环 8798、searxng 仅内网、`master_key`／`admin_password` secrets 文件挂载、`PUBLIC_ORIGIN` 必填守卫、数据卷持久、内存上限）、`.dockerignore`（`.env`、`data/`、含 secret 的 `docker/searxng/settings.yml`、测试与文档不进构建上下文）、`docs/18-deployment.md`（首启、secrets、探活、Caddy/nginx 反代示例、升级／回滚／备份恢复、管理员重置、维护边界）。

- 探活：`/health/live` 恒 200；`/health/ready` 就绪 200／未配置 503 `needs_config`（本批补两条断言，138/138 测试）。
- compose 离线校验通过（`docker compose config`，含 `PUBLIC_ORIGIN` 必填守卫的报错路径）。
- 关键设计：镜像不含任何密钥（settings.yml／.env／data 被 .dockerignore 排除）；manifest 在构建期由配方包确定性生成、不读 secret；运行阶段无 `npm install`，攻击面与镜像体积最小。
- **容器内实跑验收未取得**（本机 Docker Desktop 未运行）：空数据卷首启可配置、有数据升级保留、备份后恢复可解密三项需 `docker compose up` 后补证；文档已写明步骤。
- 未做／下一步：容器实跑三项验收（空卷首启已补证 2026-12-02；升级保留、恢复解密待用户测）、镜像仓库与正式标签、R3-F 整体验收。

### R3-G 计划与实施（2026-12-02，基础已交付）

应用户四点要求形成计划并当日实施，计划与依据见 [docs/19 下一批计划](docs/19-next-batch-plan.md)。实施要点：G1 模型通用化——`provider` 枚举删除，`preset`＋`endpoint`＋`tokenLimitParam`（max_tokens／max_completion_tokens）取代；内置 9 个 OpenAI 兼容平台模板（NVIDIA NIM／OpenRouter／DeepSeek／SiliconFlow／Moonshot 等，除 Cloudflare `@cf/qwen/qwen3.8-27b` 外**均未实测**）；后台"检查模型连接"按钮（`POST /api/admin/settings/model-check`）；**不做旧配置兼容**（旧 provider 行的模型段读为未配置）。G2 开关关闭＝彻底隐身——后台不渲染 core 选项与主站标签、`site-check` 404、`view().secrets` 不含 siteServiceKey、bootstrap 省略 site 键。G3 settings.yml 应用持有（用户决定）——`SEARXNG_CONFIG_FILE` 指向挂载进 app 与 searxng 两容器的目录；后台"来源"页写入受管块（保留部署侧 secret，首次自动生成随机 secret 存 meta），部署者 `docker compose restart searxng` 应用；线上 compose 增 searxng 注释端口块（默认不映射端口）。G4 来源备注列——schema v4（`note` 列，旧库自动迁移）、后台编辑＋审计＋导出导入、用户结果卡片标签提示（经 bootstrap sources 下发）。测试 138→141。

### R3-H 判定链合并（2026-12-03，基础已交付）

应用户决定把任务/资源种类/交付形式三层判定合并为单一"资源形态"标签层，计划见 [docs/20](docs/20-form-tags-plan.md)。实施要点：`src/contracts.ts` 新增 FORMS 11 词枚举（info/official/full_work/subtitle/patch/mod/collection/play/**magnet 磁力下载含种子**/**netdisk 网盘下载**/store，download 聚合项按用户修订拆为两项）；Intent 删除 `task`/`resourceKind`/`excludedDeliveries` 增 `forms[]`（≤4、需用户证据），理解提示词升 `intent-r3.0`；`selectSources`/`eligibleSources` 硬过滤改为"勾选次要标签时来源须提供所选形态"；`assessHit` 改 `hit.forms`（未知形态不惩罚）；原 role 的两个功能职责（无类型轮次门禁、排序加分）改由来源布尔 `general 通用发现源` 承接（`RANKING_VERSION` 升 source-order-r2）；registry 升 v3（mwmbl general=true、其余按原 deliveries/tasks 换算）；catalog 目录种入默认 `general=1, forms=['info']`；**schema v5 直接重建 sources 表**（用户确认无历史数据保留，DROP 后按新列重建并重种，不做列兼容）。前台：移除目标下拉，类型＋输入＋次要标签多选 chips（≤4，取启用来源 forms 并集），结果卡片徽章展示来源形态；后台：任务/资源种类/交付形式/角色四组并为一个"资源形态"CheckGroup＋通用发现源开关。测试 141 全绿；无头实测前台与后台（旧目标下拉消失、新表单就位、0 CSP 违规）；dev 本地 v4 库已实测 DROP 重建重种路径。待：模型理解 forms 的真实调用验收、容器内回归。

## R2d 来源评分与排序（历史记录，2026-11-30）

本批仅修改 resource-search-agent。五个启用源与 Docker 配置保持当前状态；新增模型调用为 0，未部署。

- 建立五维访问体验规则：广告、跳转、门槛、标题、链接落地，各 20%。未评按中性、部分评分显示覆盖率、30 天过期；155 个站点仍全部未评，旧 demo 评分只留档。
- 来源先硬过滤，再按用户 prefer、专项／通用角色、有效体验分和原 priority 排序；结果先按标题字面关系，再按模型提名、用户 prefer、体验分和稳定位置排序。页面可展开依据，API／私有报告留存规则和截断数量。
- 修复补查结果抢先占位与首批模型提名被清空的问题。回归已先复现提名丢失，再验证修复；不同版本、同名、续作和原声带继续并列，最多显示 8 张。
- 五源各一次关键词实查：5／5 首源正确且非空，范围和排序记录检查通过，耗时 677～2486 毫秒，0 次推理。Hades 本体先于续作／原声带；MWMBL 和果核结果仍含无关项。样本均未触发补查，不推断智能排序、体验或文件有效性。
- 浏览器额外查 7-Zip，四张版本卡片和“未评分／排序依据”显示正常。新入口 npm run sources:rank 与 npm run eval:app:ranking；说明见 [14 来源评分与排序](docs/14-source-ranking.md)，脱敏记录见 [R2d 实测](research/r2d-live-summary.json)。
- 最终 npm run verify：94／94 项离线测试，0 失败／跳过／取消；36 个语法文件、19 份 JSON、89 个本地文档链接，0 外部调用。未运行 tsc，不将离线结果等同于模型效果或整场景验收。

后续先按统一标准抽查当前五源，再按目录的媒体／任务覆盖选下一组专项站；健康统计与线上身份／共享限额另批。AI Search 与本机发帖继续延后。

## R2c 源站清单合并（历史记录，2026-11-30）

本批只修改 resource-search-agent，旧 demo 清单只读；不改运行时五源、评分规则或 Docker 配置。

- 三份主清单 178 条，两份补充收藏 157 条，加当前五源，共 340 条记录，归并为 207 个条目：155 个站点与 52 个工具项目／介绍页／接口／配置。
- 各输入保留文件指纹、原 ID、JSON pointer 和描述。显式域名别名合并；同名不同站、不同仓库及接口路径保留差异。pansou 的站点与项目 ID 冲突已分别登记。
- 历史档位、trust／weight、16 条 probe 质量记录和收藏评分保留原口径，当前不参与选源或卡片排序。新条目均不自动启用。
- 生成命令 npm run sources:merge；总表见 [源站目录](sources/CATALOG.md)，详情见 [13 源站合并](docs/13-source-catalog.md)。最终 npm run verify 通过：83／83 项离线测试、32 个语法文件、17 份 JSON、74 个本地文档链接；重复生成两份清单内容完全一致，没有联网复测或模型调用。

后续先用这份目录确定媒体／任务覆盖和接入顺序，再单列评分与结果排序方案。AI Search、公开部署与本机发帖保持原边界。

## R2b 小站扩展与并列候选（历史记录，2026-11-30）

本批改动限于 resource-search-agent，以及本项目独立 SearXNG 的受管引擎配置。用户已明确：同名作品、续作、原声带和版本直接并列列出，自动消歧不作为当前完成条件。

| 交付 | 当前证据 | 仍有限制 |
| --- | --- | --- |
| 并列候选 | 原标题与各自 URL 保留；模型相关 ID 只用于排序／补查；浏览器实见 7-Zip 的 4 张独立卡片 | 最多 8 张卡片；仍是搜索摘要，不核实版本或文件 |
| 五源路由 | 在 Nyaa／Steam／MWMBL 上新增 423Down、果核剥壳；真实关键词样本 4/4 首源正确且非空 | 仅试用五源；其他媒体专项来源仍需扩展 |
| 小站配方 | SearXNG xpath 配方、唯一引擎名／shortcut、主机校验、私有配置受管区、启动注册检查 | 依赖源站搜索页结构；未启用一次请求超时的 ACG.RIP |
| 智能条件 | 3 个新题覆盖中文指定来源、排除项、多轮改目标和撤销旧范围；预设字段与首源均符合 | 样本小；官方任务的来源选择正确不等于结果为官方入口 |
| 可选复查 | 不足 30 秒跳过，最多 25 秒；离线验证跳过时只理解意图一次且保留卡片 | 三条真实样本在时间修正前执行，一条曾耗尽 60 秒；尚无修正后的线上延迟证据 |
| 验证 | 78 项离线测试通过；语法／数据／链接／配方检查通过，详见 R2b 机器记录 | 无 tsc，28 整场景未执行，原 48 次模型金标仍不完整 |

R2b 的三题共 6 次真实推理，已报告 1250.745392 Neurons；另一次超时未报用量，本机保守预留 815 Neurons。不是账户总量或剩余，不把预留称为实际消费。

当前说明见 [12 小站扩展](docs/12-source-expansion.md) 与 [11 本地应用](docs/11-local-app.md)，脱敏汇总见 [R2b 记录](research/r2b-live-summary.json)。下一步为少量媒体专项来源、来源级故障诊断与公开服务准备。AI Search、部署、本机发帖仍分别延后；同名和版本消歧不再列为前置任务。

## R2 本地搜索应用（历史记录，2026-11-30）

本批只修改 resource-search-agent；使用本项目的独立 SearXNG 和本机端口 8798，不修改 WordPress、发帖器或其他容器。AI Search 已按用户最新指示延后，历史评估不构成当前依赖。

| 交付 | 当前证据 | 仍有限制 |
| --- | --- | --- |
| 本机 HTTP／SSE 与聊天页 | 已真实浏览器执行关键词与智能搜索，候选卡保留实际来源链接 | 仅绑定 127.0.0.1，未部署、未做公共身份与共享原子限额 |
| 三源路由与补查 | Nyaa／Steam／MWMBL；先一个来源，最多一次有界补查；only／排除项保留 | 仅三源试用，旧站表尚未迁入，未覆盖全部媒体 |
| 小模型闭环 | Cloudflare Qwen 27B 三轮应用调用完成；最后一次记录 reviewStatus=accepted | 只有两道智能样本，不能算完整模型准确率；早期两轮复查接受状态未记录 |
| 真实关键词样本 | 6 题×2；12 次有候选、选源正确、前 3 条至少一条标题相关 | calibre 同名、游戏续作／原声带、动漫季数未核实；不算精确匹配通过 |
| 排序与停止 | Hades 本体优先已定点复查；浏览器取消与模拟失败恢复已检验 | 只按规范化标题相等优先，不提供实体消歧；取消界面检查采用无外部调用夹具 |
| 预算与用量 | 本轮应用总 deadline 60 秒／单次模型 45 秒；私有报告记录实际量或失败保守预留 | Neurons 账本只是本机保护，不代表账户剩余；未知用量会停用本进程后续推理 |
| 离线验证 | 67 项测试，包含本地 HTTP、取消传递、两批编排、证据与引用边界 | 无 tsc；28 个整场景未执行，原 48 次模型题评估仍不完整 |

本轮应用模型用量约 850.70 Neurons（6 次推理）；另有 M02 一次成功诊断约 191.94 Neurons 和一次 20 秒超时。45 秒配置下那次 M02 实际只用了 12.6 秒，不能把成功归因于延长超时。Bing 的异常与代理下直接上游结果相似，原因仍未知；当前试用来源避开该基线，不宣称已经修复 Bing。

当前使用说明见 [11 本地应用](docs/11-local-app.md)，脱敏实测汇总见 [R2 记录](research/r2-live-summary.json)。`npm run verify` 只执行语法／数据／离线测试，最后结果以命令实际输出为准。

R2 完成时曾把身份与版本判别列为下一步；用户后续改为直接并列候选，现以顶部 R2b 范围为准。公开部署与第二批发帖技能继续单列。

## R1 首轮实测（历史记录，存在未通过项）

执行日期：2026-11-30，Asia/Shanghai。用户“开工”后进入 R1；只修改本项目。

| 交付 | 当前证据 | 限制 |
| --- | --- | --- |
| 意图合同与来源选择 | 严格字段／枚举、用户原句引用、资源种类、only/prefer、排除项、覆盖缺口 | 原句存在不证明语义正确；尚无完整对话状态合并器 |
| 匹配与结果边界 | 标题／显式别名和版本保守匹配、观察去重、引用 ID 校验、故障与空结果区分 | 仅规则基线；别名与结构字段由夹具提供，未实现真实页面提取 |
| 预算与取消 | 每引擎计数、禁止重复任务、调用硬上限、响应体限长、实际 HTTP 取消 | 单请求内预算；公共服务共享额度尚未实现 |
| 两个模型渠道探针 | 固定端点、JSON 验证、一次可选修复、本地 echo 工具往返、用量／耗时日志 | 首个意图与工具往返实测通过；完整批次因超时和 HTTP429 停止 |
| SearXNG 探针 | 配置引擎注册校验、控制语法限制、结果引擎检查、故障与空结果区分 | 独立 SearXNG 的 Bing 基线完成24次请求；相关性未达标，尚未接入专项资源小站 |
| 评估入口 | 43 项离线测试；24 道模型金标题；28 个整场景均保留 not_run | 离线组件覆盖 24 个场景的部分边界，不是 24 个场景验收通过 |
| 配置检测 | Cloudflare 与独立本机 SearXNG 已配置，doctor 两项 ready | 仅使用本目录 .env；用户已反馈用量318.76／10k，日额度未耗尽；429原因仍未确认 |

验证入口：`npm run verify`。Node v24.20.0，无第三方依赖；语法与运行测试通过不等于 TypeScript 编译器类型检查，本批未跑 tsc。详细操作见 docs/07-probes.md。

R1 验证记录：`npm run verify` 通过源码语法、6 份 JSON、18 个本地文档链接及 40 项测试；原生类型擦除不做 tsc 检查。`doctor`、`probe:model` 与 `probe:search` 在当前缺配置环境均按预期退出 2，没有发起真实模型／搜索调用。`.env` 与运行报告的 Git 忽略规则已核对。

R1 **尚未达到整批通过条件**：已有真实调用记录，但48次模型金标评估未完成；当前Bing候选质量未达标。在当时尚无 R2 聊天 UI 与补查编排；当前已实现项见上方 R2。详情执行器仍未实现；C04/C22/C23/C26 标明后续阶段，不能提前记通过。没有部署、没有接入发帖器。

## R1 首轮实测记录（2026-11-30）

用户已填写 Cloudflare 凭据并授权本机 Docker 建立 SearXNG。模型目录列出 `@cf/qwen/qwen3.8-27b`，显式使用 reasoning_effort=low；根据官方文档及目录能力改用 max_completion_tokens。独立 compose 项目 resource-search-agent，只绑定127.0.0.1:8797，固定使用本机已有官方镜像摘要；没有调整工作区其他服务。

模型首题与一次完整工具往返通过；正式批次的第一个意图请求20秒超时。调整本项目的代理出口后，首题再次通过，随后工具请求HTTP429，按停止规则不继续推理。服务返回的已知用量合计318.76 Neurons；超时保守预留850，不把预留当成实际账单。现有令牌读取AI用量统计被拒绝；用户随后确认控制台用量为318.76／10,000 Neurons，与已返回用量的四舍五入一致，所述观察时点日额度未耗尽。不能据此确定429原因，也不把该快照当成持续可读的账户余额。

搜索端经本机代理可以联网，Google返回403、Brave返回405、DuckDuckGo无响应，固定Bing作为单引擎基线完成12题两遍。24次请求中23次非空、1次正常空；人工查看每次前3条的标题／裁剪摘要，只有Q11 Blender两次明显相关，其余21次前3条无关。另外三条短标题对照也未得到相关前3条，未混入原样本成绩。没有核实下载文件或完整版本字段，也没有把24次链路完成写成检索成功。

新增本机启动脚本、两套批次入口和本地Neurons预算。43项离线测试通过。完整结果在docs/09-live-results.md，去密钥汇总在research/r1-live-summary.json；原始报告位于忽略的eval/runs/。

## R1 首轮样本选定（2026-11-30）

用户授权由本项目选题。已将模型金标题扩至 24 道，覆盖全部 9 个媒体标签、5 个主任务，以及字幕／补丁／模组／合集、原句证据、站点范围、否定、多轮继承与更正。首轮每题重复 2 遍，另做 3 组本地工具往返。真实搜索固定 12 题，动漫／影视 6、游戏 2、图书 2、软件 2，每题重复 2 遍。

调用计划与执行门槛在 eval/sample-plan.json，检索词在 eval/search-cases.json，操作说明在 docs/08-first-samples.md。先用 3 次模型请求＋1 条搜索验证链路；通过后再跑全量。含独立冒烟阶段，名义模型调用 57 次，若所有意图都需要一次结构修复则最多 105 次；搜索 25 次 HTTP 请求，最多 75 个引擎任务。这里只是上限计数，不是免费额度保证。

选样时尚未执行在线请求，定义文件统一保留 not_run；后续实测报告见各批记录。选样时需要本目录的模型渠道凭据／准确可用模型 ID，以及 SearXNG 地址；实例引擎可读取后由本项目挑选。先接一个模型渠道即可。样本、期望和执行计数的离线一致性纳入 verify；原 28 道整场景状态不变。新增 `probe:tools` 独立命令，批次可用现有命令串行执行。更新后的 verify 检查 8 份 JSON、25 个本地文档链接，40 项离线测试通过。

## R0 调研与设计（历史交付完成）

开始日期：2026-11-29。用户要求在工作区新建项目目录开展上一轮约定的调研；本批范围延续为独立线上搜索 Agent，发帖技能延后。

交付日期：2026-11-30。完成的是调研材料与验证设计；Groq 文档访问受限、账号级模型能力和真实检索效果仍列为待核实，没有把它们算作通过。

| 项目 | 状态 | 产物与证据 |
| --- | --- | --- |
| 新建独立项目 | 完成 | resource-search-agent，独立 Git main，未提交、未配置远程 |
| 复核旧方案 | 完成（静态） | docs/01-findings.md；原文件指纹在 research/legacy-inventory.json |
| 明确产品与结果类型 | 初步方案 | docs/02-product.md |
| Agent 开发路线比较 | 初步方案 | docs/03-architecture.md |
| 标签、选源与停止条件 | 初步方案 | docs/04-routing.md |
| 免费模型渠道调研 | 部分核实 | docs/05-providers.md；Groq 文档访问 403，具体能力待账号核对 |
| 构建验收题库 | 完成 28 题，未执行 | eval/cases.json；判据在 docs/06-evaluation.md |
| 交付文件检查 | 完成 | UTF-8／JSON、题目 ID 与必填项、文档链接、来源引用和旧清单指纹均检查通过；不代表模型或站点效果 |

本批未运行旧探针、未发起模型推理、未请求资源下载、未启动容器、未写入站点或发帖器。没有变更原项目和工作区根 AGENTS.md。

## R0 检查记录

- 共 13 个交付文件，其中 Markdown 9 份、JSON 3 份，另有 .gitignore。
- 28 个题目 ID 唯一且全标 `not_run`；setup 是待实现夹具说明，不是可执行测试。
- 14 个 Markdown 本地链接可解析；1 个内嵌 JSON 示例可解析；文档来源编号全部存在于 10 条来源记录中。
- 三份旧站表分别有 57、95、26 个条目，27 个主机名在多份清单出现；不等于启用了这些站，也不等于独立站点数量。
- 核对旧清单涉及的 28 个原文件 SHA-256，与盘点时一致。
- 未运行模型评测或站点可用性探针。未提交 Git commit，未配置远程仓库。

## 已确定的方向

1. 线上搜索服务独立；本机发帖技能属于第二批。
2. 旧实现按 demo 看待，不要求兼容或保留代码。
3. 优先 Groq、Cloudflare Workers AI 等免费额度；保留更换模型渠道的能力。
4. 选源根据意图分批执行，避免默认全量查询。
5. 小模型是否可用要通过具体模型、具体服务、具体任务实测，不仅看参数规模。

## 设计建议，尚未冻结

- 轻量 TypeScript 应用后端＋单独 SearXNG，模型接口可替换。
- 首个实现闭环选动漫／影视的指定作品检索，再加入一种游戏或书籍来源验证标签能否复用；这只是验证顺序，不是最终覆盖范围。
- 规则保留用户明确约束，模型完成语义理解和有限补查；R2 正常调用模型 2 次，补查后直接用模板卡片输出、不隐含第 3 次生成；模型硬上限 4 次，包含至多一次意图结构修复。
- 初期后台维护站点文件，无需先做管理面板；公共服务的访问身份、日限额和费用硬上限在开放前落地。

## 后续执行顺序

### R1：模型与搜索能力探针

输入：一个用户提供的可用模型渠道、可访问的 SearXNG 实例或独立测试实例、拟接入的少量站点。

交付：记录模型准确 ID 和服务端点能力、JSON／工具调用返回形状、中文意图与多轮参数正确率、延迟、实际用量；同题比较模型决策和规则基线。探针只写本项目的 eval/runs/。

通过条件：docs/06-evaluation.md 的离线边界题通过，并完成至少一组真实调用记录；没有凭据时停留在离线结果，不能标记渠道验证完成。

### R2：最小搜索应用（本地原型已实现，精度验收继续）

实现：意图输入→选源→首批检索→必要补查→证据卡片→SSE 状态；先一类资源端到端，后第二类验证扩展。记录取消、超时、空结果、未找到与来源故障。

通过条件：题库有结果证据，匹配与引用判据达标，单轮预算有效；聊天页面真实可用。

### R3：容器发布与后台（2026-11-30 重写）

以顶部六个子批次及 [15 R3 计划](docs/15-r3-plan.md) 为准：持久配置／单管理员、人工来源后台、浏览器 chat、默认隐藏的主站关联、容器交付、分层验收。两侧维护见 [16 源站维护](docs/16-source-maintenance.md)。这是计划，尚未实施或部署。

### 第二批：本机写帖与调研技能

根据搜索结果和详情证据定义本地消费格式，再建设帖子模板、隐藏参考和发帖器调用。评论采集如需扩展，单列来源覆盖和评估，不将搜索摘要作为已读取评论。

## 待核对事项

| 事项 | 当前处理 | 何时需要 |
| --- | --- | --- |
| Groq 具体模型、免费限制、工具支持 | 官方页本次 403，保留候选，不填写推测值 | R1 前 |
| Workers AI 延迟与稳定性 | Qwen 27B 已真实调用，仍有超时／429历史；等待更多代表性样本 | 持续 |
| 首批重点资源类型 | 已用动漫、游戏和软件网页发现试用，其他类型待补来源 | 后续 R2 |
| SearXNG 部署与出口 | 不接管工作区已有实例，不假定本机出口代表线上 | R1／R3 |
| 日活量与可接受等待时间 | 先采样再定上限，不承诺免费服务人数 | R3 前 |

## AI Search评估历史（2026-11-30，已由用户延后）

用户要求把Cloudflare AI Search纳入考量。已核对S14—S25官方资料，列为可选检索候选：精选公开资料库，以及站方已开启的Search for Agents接口。SearXNG／站点API继续承担开放网络发现；整站托管爬取只接受同一Cloudflare账号的域名。

费用按2026-12-01起规则评估，AI Search月度用量与Workers AI日Neurons分开。现有令牌只读GET实例列表返回403／code10000，不能确认账户访问能力；本批零云写入、零新推理。用户的318.76／10k反馈已补入首轮记录，日额度未耗尽但429原因未明。

交付：[10 AI Search评估](docs/10-ai-search.md)、[候选与48次对照计划](research/ai-search-evaluation.json)。暂未实现适配器或执行云端对照；用户已明确将其移至后期方向，40份资料／48次对照计划均延后，本批不再执行。创建实例、上传和计费不包含在本次评估动作中。
