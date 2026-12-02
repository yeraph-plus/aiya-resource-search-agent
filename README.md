# Resource Search Agent

面向访客的独立资源搜索 Agent。用户描述目标，应用按意图选择少量来源，必要时补查，再返回带原始链接的候选和限制说明。优先使用 Cloudflare／Groq 等渠道的小模型，本机发帖技能属于第二批。

当前交付为 **R3-A／R3-B／R3-C 基础版**（2026-12-02）：Node 后端、SQLite 持久设置、单管理员后台（`/admin/`：设置＋来源）、React＋shadcn 用户聊天页。搜索按**轮次**进行：每轮按人工评分查少量未查过的来源，说"继续"再推进下一批；会话历史只保存在浏览器 IndexedDB。来源的启停、引擎绑定、人工评分与核验记录存入 SQLite 并由后台维护。同名作品、续作、原声带和不同版本直接并列展示；保留各自标题与链接，不要求先完成自动消歧。Cloudflare `@cf/qwen/qwen3.8-27b` 已用于真实应用请求；Groq 仍是未经账号实测的可替换接口。服务尚未部署，完整效果验收仍未完成。

## 下一阶段：R3 计划

[15 R3 实施计划](docs/15-r3-plan.md)：容器自部署、单管理员后台配置 API、简洁聊天和浏览器持久历史、按人工评分分轮选站，以及默认隐藏的主站子域／令牌关联。R3-A～C 基础已交付，下一步是 R3-D 主站关联（先核对桥接与扣费合同）；前端选型与依赖见 [17 前端选型](docs/17-frontend-stack.md)，进度见 [PLAN.md](PLAN.md)。

## 启动本地预览

需要 Node ≥24.12。首次先安装开发依赖并构建前端（服务端运行时零第三方依赖）：

~~~powershell
Set-Location D:\WordPress_Dev\resource-search-agent
npm install
npm run build
npm run search:up   # 需 Docker 已启动
npm run dev
~~~

访问 `http://127.0.0.1:8798/`，管理后台在 `http://127.0.0.1:8798/admin/`。首次启动若未设置 `ADMIN_INITIAL_PASSWORD`，初始密码写入被忽略的 `data/bootstrap-admin.txt`；模型与搜索配置在后台填写并加密存入 `data/app.sqlite`，`.env` 中的同名变量只在首次启动作为种子。默认**仅管理员可搜索**，在后台"管理"里改为公开。SearXNG 独立运行在 `127.0.0.1:8797`，启动脚本只管理本项目的容器。前端开发用 `npm run dev:web`（5173 端口，代理 API），改完要 `npm run build`。

- **分轮搜索**：描述目标后，模型提取意图，程序先按能力过滤来源，再**只按人工评分**从高到低，每轮查询 N 个还没查过的来源（后台可设 1～5，默认 3，最多同时 2 个请求）。每张卡片保留原始链接；可选的一次模型复查只用于排序。
- **继续与追问**：同一目标说"继续"查下一批来源，不再做意图提取；想重查失败的来源说"重试"；只是追问已有卡片不会触发新搜索；换了目标或条件会按新任务从头开始，并在结果里说明。所有合格来源查完会明确提示。
- **标签**：输入框旁的"类型／目标"是可选的明确条件，优先于模型判断；没有启用来源覆盖的类型会提示覆盖不足。
- **历史**：会话、结果与进度只保存在本浏览器（IndexedDB），不上传服务器；服务器每轮只记录元数据（状态、所查来源、用量），不保存查询原文。
- **关键词搜索**：R3 用户页没有该模式；旧的单次关键词编排只供 CLI 探针与样本脚本在进程内使用，零模型调用，HTTP 接口已移除。
- 当前启用 **Nyaa、Steam、MWMBL、423Down、果核剥壳**，五源都还没有人工评分，按中性分排序。两个软件小站是第三方资源源，不充当官方站。
- 每轮总等待上限 60 秒，停止会取消后端工作。每轮最多 8 张卡片；复查 ID 用于排序，不据此删除其他观察。

## 合并源站清单

旧 demo 的三份主清单、两份补充收藏及当前五源已合并为 **207 个条目，其中站点 155 个**。完整可读列表见 [源站总表](sources/CATALOG.md)，机器数据见 [catalog.json](sources/catalog.json)，合并范围和旧评分留档方式见 [13 源站合并](docs/13-source-catalog.md)。新清单用于整理候选与后续接入；当前实际查询来源仍是五个。

## 来源评分与排序

已接入五维访问体验评分（广告、跳转、门槛、标题、链接落地）。未评维度按中性处理，默认 30 天后过期（后台可改 7～365 天）；全部 155 个目录站点仍未评，五源不虚填分数。选源先保留用户范围和能力限制，再比较偏好、专项／通用角色、体验分和原优先级。卡片先按标题字面层级排序，可展开查看依据；同名、续作、原声带和版本继续保留。规则、维护命令和限制见 [14 来源评分与排序](docs/14-source-ranking.md)。

## 来源后台（R3-B）

后台"来源"页是运行站表的唯一真源：首次启动把目录中的 155 个站点导入为候选，五个现用来源按现状保留。每行有状态（仅目录／待适配／实例缺引擎／待核验／可用／冷却中／已关闭）、有效分和启用开关；只有"可用"进入调度，关闭立即生效，不需要重启 SearXNG。

- **启停**：未接通（没有配方、实例未注册或未核验）的来源打不开开关。
- **引擎绑定**：只能绑定配方包 `sources/recipes.json` 里的引擎，已核对域名必须包含配方声明域名；绑定一变，旧核验作废。
- **探针核验**：对一个来源发一次真实请求，只有结果全部来自已核对域名才记为核验通过；正常空结果不算。
- **人工评分**：五维各自选"未观察／0／1／2"并附证据链接，评审人、日期和总分由服务端给出，每次修改留审计记录。
- **漂移检查**：比对库内绑定、配方版本、生成的 manifest 与实例注册情况，有问题逐条列出。

~~~powershell
npm run sources:list                 # 站表与状态；--json、--media=、--state=、--live
npm run sources:build                # 从配方包生成 manifest（确定性；--apply 同时更新受管区）
npm run sources:check                # 漂移检查（--offline 跳过读实例）
npm run sources:probe nyaa --query="naruto"   # 点名探针，通过即记核验
npm run sources:export               # 导出到 data/sources-export.json（不含密钥）
npm run sources:import data/sources-export.json --dry-run   # 预演后再去掉 --dry-run 落库
~~~

设计合同与各项的实现证据见 [16 源站维护](docs/16-source-maintenance.md)。

## 当前证据与限制

R2d 五个来源各一次关键词实查：首源、非空、范围与排序记录检查均通过，共 5 次检索，0 次模型调用。Hades 本体先于续作／原声带；Blender 和果核结果仍含无关项。浏览器另查 7-Zip 的四张卡片并展开排序依据。详见 [R2d 记录](research/r2d-live-summary.json)。

R2b 新增 4 条关键词样本：首源正确且非空 4/4，前 3 条有标题相关候选 4/4，零模型调用。浏览器实查 7-Zip，分别显示新版、测试版、SFX 工具和旧版 4 张卡片。该观察不证明详情或文件有效。

新增 3 条智能样本覆盖中文指定来源、排除 Steam、多轮更换目标并撤销旧范围。预设意图字段与首选来源 3/3 符合；共发出 6 次推理，已报告用量 1250.745392 Neurons，另有 1 次复查超时未报告用量，本机保守预留 815 Neurons。保守预留不等于实际账单。来源与意图正确也不代表查到了官方入口。

针对其中一次复查耗尽总时限，已把可选复查限制为最多 25 秒，并在剩余不足 30 秒时跳过，保留候选。此调整有离线测试支持；上述智能样本在调整前执行，不能据此宣称线上延迟已改善。

当前 `npm run check` 通过：tsc 类型检查（服务端与前端两套 tsconfig）0 错误，`node --test` 127 项全部通过（含 R3-C 的分轮编排、签名 cursor 与真实运行时链路），`verify` 校验 JSON 与本地链接；详见 [批次记录](PLAN.md)。验证不包含线上效果：R3-C **没有发起真实模型或 SearXNG 调用**，浏览器验证用的是假运行时；R3-A 仅做 1 次真实模型调用，检索分支因本机 Docker 未运行未取得证据。原 24 题×2 模型评估仍未完成，28 道整场景仍为 `not_run`。不提供详情／文件有效性核实或评论提取。R2 的 12 次关键词请求与早期智能请求保留在 [历史实测](research/r2-live-summary.json)，不合并为新的准确率。

公开服务需要的身份、共享日限额、日志保留和线上出口将在后续落实。**AI Search 已按用户要求延后，本轮不继续调研或接入。**

## 验证与阅读入口

~~~powershell
npm run doctor
npm run check        # typecheck + test + verify
npm run build        # 前端构建到 web/dist（已忽略）
npm run dev:web      # 前端开发服务器（代理 API 到 8798）
npm run admin:reset -- --username admin --password-stdin
npm run sources:rank -- --media=software --task=resource
npm run eval:app:ranking
npm run eval:app:expanded
# 以下命令实际消耗模型额度，已有报告时无需重复运行
npm run eval:app:expanded:model
# 只补跑指定题
npm run eval:app:expanded:model -- --case=B07
~~~

`doctor` 只显示配置存在性，不发起外部调用。在线样本需先运行本地应用；原始报告在忽略的 `eval/runs/`。

| 文件 | 内容 |
| --- | --- |
| [17 前端选型与依赖](docs/17-frontend-stack.md) | React＋shadcn＋Vite＋TS 类型检查的选型依据与依赖清单 |
| [15 R3 实施计划](docs/15-r3-plan.md) | 六个子批次、容器、后台、chat 与可选主站积分合同（A～C 基础已交付） |
| [16 源站维护](docs/16-source-maintenance.md) | 后台业务表／版本化配方／SearXNG 生成配置的归属（R3-B 基础已实现，容器内应用属 R3-E） |
| [14 来源评分与排序](docs/14-source-ranking.md) | 五维标准、过期／未评处理、选源和卡片顺序 |
| [13 源站合并](docs/13-source-catalog.md) | 340 条输入的身份归并、来源追溯与历史评分 |
| [12 小站扩展与并列候选](docs/12-source-expansion.md) | R2b 用户要求、配方、实测、超时处理与限制 |
| [11 本地应用](docs/11-local-app.md) | 当前流程、运行配置、API、预算与 R2 历史证据 |
| [PLAN.md](PLAN.md) | 批次、进度和后续顺序 |
| [01 现状与缺口](docs/01-findings.md) | 旧参考的静态盘点，不继承 demo 实现 |
| [02 产品范围](docs/02-product.md) | 结果类型和首批边界 |
| [03 应用架构](docs/03-architecture.md) | 从 Dify 理解程序与模型的分工 |
| [04 标签与选源](docs/04-routing.md) | 意图标签、来源能力、补查和停止 |
| [05 模型与部署](docs/05-providers.md) | 免费渠道与部署考虑 |
| [06 验证方案](docs/06-evaluation.md) | 评估判据与未执行的完整验收 |
| [07 探针使用](docs/07-probes.md) | CLI 探针、配置、报告 |
| [08 首轮样本](docs/08-first-samples.md) | R1 固定选题与调用计划 |
| [09 首轮实测](docs/09-live-results.md) | R1 超时、429 与 Bing 质量问题的历史记录 |
| [来源登记](research/source-register.json) | 资料读取状态与限制 |
| [旧清单盘点](research/legacy-inventory.json) | 静态统计、重复域名和原文件指纹 |

项目开始于 2026-11-29，本批记录日期 2026-12-01，Asia/Shanghai。
