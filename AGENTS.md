# Resource Search Agent 工作约定

本项目是独立的线上资源搜索应用。2026-12-01 起进入 R3 实施：R3-A 基础（SQLite 持久设置、单管理员会话、后台设置页、React 用户页壳）与 R3-B 基础（SQLite 运行站表、配方包与 manifest、来源后台、漂移诊断）已落地；分轮搜索（R3-C）、主站关联（D）、容器（E）与整体验收（F）仍未实现；状态见 PLAN.md、docs/15-r3-plan.md、docs/16-source-maintenance.md 与 docs/17-frontend-stack.md。同名、续作、原声带和版本按用户要求并列展示。

- 工作范围为本目录。旧参考目录仅用于按需读取：`../search-agent-probe`、`../resource-chat-for-worker`、`../publisher/skills`、`../SKILLS_ME`。不修改、运行或导入它们的实现。
- 站长指定的方向：面向他人的线上搜索服务；优先 Groq、Cloudflare Workers AI 等免费额度渠道和小模型；本机发帖技能属于第二批。
- README.md 描述当前交付；PLAN.md 记录批次、进度、待确认和执行结果。docs 下是带状态声明的设计材料，未实现的内容须写为方案，不写成现有能力。
- 调研结论区分本地代码事实、旧实验、当前官方文档、设计建议、待实测。来源登记在 research/source-register.json；不把旧探测结果写成当前可用性。
- 凭据从运行环境取得，不读取其他项目的凭据，不写进文档、数据集或日志。
- 进入实现批次前读取 docs/03-architecture.md 和 docs/04-routing.md。模型型号、工具调用和结构化输出以具体服务的能力实测为准。
- 验证遵循工作区 aiya-verification 技能的证据规则。文档／JSON 检查、离线夹具通过、在线检索成功、模型效果达标分别报告。
- 不创建空目录占位。新增代码时才建立对应目录；未经请求不部署、不建立自动化任务。


- 运行依赖：Node ≥24.12，原生 TypeScript 类型擦除，**服务端零第三方运行依赖**。前端由 React 19 + Vite 8 + Tailwind 4 + shadcn/ui 构建成 `web/dist/`（已忽略），`package.json` 的 dependencies／devDependencies 都不进入 Node 运行时。`npm run check` = `typecheck`（tsc 两套 tsconfig：`tsconfig.json` 服务端、`tsconfig.web.json` 前端）+ `test` + `verify`；`npm run verify` 在已 `npm install` 时也会跑 tsc。
- `eval/fixtures/` 全是合成来源，不能当成启用的真实站表；`eval/cases.json` 的 28 个整场景状态与组件测试分别维护。
- 线上探针只在显式执行 `probe:model`、`eval:model`、`probe:search` 时使用本项目环境变量。不要读取其他目录的 .env 或 .secrets。

- 本机 SearXNG 使用本项目 compose.searxng.yml，127.0.0.1:8797；生成的 docker/searxng/settings.yml 含随机密钥且被 Git 忽略。不要修改或重启其他 SearXNG／WordPress 容器。
- 2026-11-30 Cloudflare 实测收到 HTTP429，未完成48次模型题评估。用户随后确认控制台用量318.76／10k，所述观察时点日额度未耗尽；429原因仍未知，不盲目重跑整批。结果见 research/r1-live-summary.json 与 docs/09-live-results.md。
- `eval:model:samples` 的 Neurons 预算只是本机串行探针记账，不能当成 Cloudflare 账户剩余额度或公共服务原子限额。

- Cloudflare AI Search 已由用户明确延后，当前批次不继续调研、接入或执行对照；docs/10-ai-search.md 与 research/ai-search-evaluation.json 仅保留历史评估。
- `npm run dev` 启动本机 127.0.0.1:8798 并提供 `web/dist/`；前端开发用 `npm run dev:web`（Vite 5173，`/api`、`/health` 代理到 8798），改完必须 `npm run build` 才会进入 Node 服务。`/admin/` 是独立入口（顶部"设置／来源"导航）；用户页只有左侧会话列表＋右侧聊天，可配置项全部在后台。
- 本地应用总 deadline 60 秒、意图单次 45 秒、可选复查 25 秒且剩余不足 30 秒跳过；CLI 探针保持原有默认 30 秒／20 秒。正常结果只有候选摘要，不声称详情、文件、版本或评论已核实。
- 应用私有运行报告含查询与裁剪结果，写入被忽略的 eval/runs/；不要作为公开遥测。Neurons 记账只有本机单进程保护，不能替代公开服务的共享原子限额。

- 用户于2026-11-30明确要求：同名作品、续作、原声带和不同版本直接并列列出，不把自动消歧或版本精确匹配当作搜索前置门槛；模型相关ID只用于排序／补查，不能据此隐藏候选。
- 小站 XPath 定义在 sources/searxng-engines.json，配方包是 sources/recipes.json（内置引擎＋XPath 引用，每条有内容摘要）；search:up 从配方包生成受管区、保留私有密钥／代理，并写 docker/searxng/manifest.json（已忽略）。只管理本项目的独立容器。

- sources/catalog.json 与 sources/CATALOG.md 是旧清单合并产物（R2c）：207 个条目、155 个站点；首次启动导入 SQLite 作为候选，之后启动只补新候选。sources/registry.json 与 ratings.json 只是首次种子（五源现状、五维策略），**运行时来源、启停、绑定、评分、核验与审计的真源是 SQLite（src/source-store.ts）**。旧评分在 provenance[].legacy，未重验且不参与排序。npm run sources:merge 只重建目录文件，不覆盖库内业务设置；操作说明见 docs/13-source-catalog.md。

- R3-B 来源规则：状态机 catalog_only／recipe_pending／engine_missing／verification_pending／cooling_down／ready／disabled，只有 ready 进入调度；运行时每次实际请求前重过闸门，关站／冷却／缺引擎都记为失败类型而非空结果。启用开关对不可执行来源返回 409；绑定只能选配方包内引擎且域名须包含配方声明域名，绑定变化即作废核验；核验只由探针（结果全部在已核对域名）写入，正常空不算。评分只收五维 0／1／2／null＋证据，评审人、日期和总分由服务端给出；所有写操作进 source_audit。禁止从搜索非空或旧分数推测新分数。
- src/ranking.ts 为评分计算与结果排序真源（source-order-r1）；R3-B 起评分档案来自库，priority 仍参与排序，R3-C 改为只按人工分。sources:rank 离线预览读种子文件，不代表库内评分。
- 来源维护命令：`npm run sources:list|export|import|build|check|probe`（`scripts/sources.ts`）；build 与 search:up 的产物确定性，重复生成必须一致，manifest 不含密钥。容器内 config-init 属 R3-E，Web 进程不持有 Docker socket。

- 2026-11-30 R3 按用户要求重写，详细计划见 docs/15-r3-plan.md、docs/16-source-maintenance.md；后续按 R3-A～F 实施，不能把计划描述成已交付。
- Git：2026-12-01 建立基线提交；仓库本地身份为 `ckmsr <ckmsr@localhost>`（用户未提供全局身份，可按需更正）。
- 2026-12-01 用户拍板：前端用 shadcn/ui（官方只支持 React，Preact 移植为非官方，故弃用 Preact 方案）并引入 TS 类型检查。栈定为 React 19.3 + Vite 8 + Tailwind 4.3 + shadcn/ui（radix-nova，Lucide）+ TypeScript 7，详见 docs/17。shadcn CLI 访问 ui.shadcn.com 需走本机代理（`NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:10808`）。
- 前端约定：源码在 `web/src`（`user/` 用户页、`admin/` 后台、`lib/` API 与类型镜像、`components/ui/` 为 shadcn 拷贝进来的自有代码）。响应头 CSP 保持 `script-src 'self'; style-src 'self'`，**禁止运行时注入 `<style>`／内联脚本**（已因此移除 sonner、next-themes，不用 import map）。模型输出只有模板卡片与纯文本，不引入 Markdown 渲染。
- 后端 R3-A 已有：`src/storage.ts`（node:sqlite、scrypt、AES-256-GCM、会话／CSRF／登录限流）、`src/settings.ts`、`src/server.ts` 的 `/api/bootstrap`、`/api/admin/session|settings|account`、`/health/live|ready`、静态 `web/dist`。运行时配置来自 `store.snapshot()`，每轮搜索读取当前版本；`.env` 只在首次启动作为种子。`data/`（SQLite、master.key、bootstrap-admin.txt）被 Git 忽略；`npm run admin:reset -- --username X --password-stdin` 为容器内重置命令。
- R3 固定方向：Node 应用＋私有 SearXNG 容器；单实例 SQLite；单管理员后台维护日常 API 配置；普通自部署填部署者自己的 Key；默认隐藏的可选主站关联（子域＋后端服务令牌），关闭时零主站依赖。hah-client 仅按用户此次授权只读参考，不修改或运行。
- R3 用户端只留本地历史和一个 chat，类型／目标可选标签，无来源选择控件。实际来源先过能力／范围门禁，再按人工有效分降序，同分 sourceId；默认每轮 3 个新站、源并发 2，继续对话查下一批，不自动扫完。旧 priority 排序只属于 R2d。
- R3 来源业务设置／评分真源已在 SQLite（R3-B），registry.json／ratings.json 只作首次种子；SearXNG 配方随版本维护并生成配置。后台关站不依赖 Docker 重启；未接通站不能启用。Web 不持有 Docker socket，不上传执行脚本。
- R3 全文历史仅在浏览器 IndexedDB；后端安全、共享额度和扣费幂等元数据须持久化，不把“本地历史”误解为服务端不能存配置。主站 service token 永不进访客页面，子域部署不自动证明用户身份；正式票据桥接和扣费去重合同须核对后验收。
