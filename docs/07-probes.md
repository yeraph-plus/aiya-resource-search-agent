# R1 探针使用与结果说明

当前交付是命令行验证工具，尚无聊天网页或线上搜索应用。所有命令在 `D:\WordPress_Dev\resource-search-agent` 内执行。Node ≥24.12，无需安装第三方依赖；原生类型擦除依据 S11，不执行 tsc。

## 先跑无需账号的检查

```powershell
Set-Location D:\WordPress_Dev\resource-search-agent
npm run verify
npm run doctor
```

`verify` 验证源码语法、JSON／文档引用、金标字段和离线边界，并在 `eval/runs/` 写报告。测试会启动临时随机端口的本机 HTTP 服务验证超时／取消，服务随测试关闭；不访问真实网站、SearXNG 或模型账号。`doctor` 不发请求，只显示配置是否存在与是否合法，不显示值。模型或搜索任一部分缺失时退出 2；某个探针只要求自己的配置完整。

## 配置本项目环境

在本目录将 `.env.example` 复制为 `.env`，填入你准备使用的渠道。`.env` 和 `eval/runs/` 已被 Git 忽略。不要把密钥发到聊天或复制进报告，不要从别的项目复制整份凭据文件。

Groq 必填：

```dotenv
MODEL_PROVIDER=groq
GROQ_API_KEY=填你的密钥
GROQ_MODEL=填账号控制台提供的准确模型ID
```

Cloudflare 必填：

```dotenv
MODEL_PROVIDER=cloudflare
CLOUDFLARE_ACCOUNT_ID=填32位账号ID
CLOUDFLARE_API_TOKEN=填具有WorkersAI调用权限的token
CLOUDFLARE_MODEL=填账号可访问的准确模型ID
```

不预设准确型号，也不凭文档目录推断免费账户能否调用。`MODEL_JSON_MODE` 默认为 `prompt`，通过提示词要求 JSON 后由程序验证。若想验证服务原生 JSON 模式，显式设为 `json_object` 再单独跑一次并比较。`MODEL_REASONING_EFFORT` 默认留空，只有渠道和型号支持时才填写；不自动降级或更换模型。

SearXNG 独立配置：

```dotenv
SEARXNG_BASE_URL=https://你的实例地址/
SEARXNG_ENGINES=实际注册引擎名1,实际注册引擎名2
SEARXNG_LANGUAGE=auto
```

引擎名必须与该实例 `/config` 注册名完全一致，最多 3 个，逗号分隔。实例必须允许 `/config` 读取及 `/search?format=json`。不可读时探针明确失败，不忽略校验后回退到默认全引擎；本项目不修改现有实例设置。

## 模型能力与中文意图

```powershell
npm run probe:model
npm run probe:tools
npm run eval:model
npm run eval:model -- M07
npm run eval:model -- --all
```

`probe:model` 在同一 30 秒预算下先测一个中文意图，再做一次本地 `probe_echo` 工具调用与返回后的答复，最多 3 次请求。它用于验证准确渠道／型号／参数组合，不调用搜索或真实外部工具。`probe:tools` 单独执行一次工具往返，最多 2 次模型请求，用于重复验证工具协议。前置步骤失败时尚未执行的工具测试字段为 null。

`eval:model` 默认只测 M01，避免无意耗尽免费配额；指定题号测单题，`--all` 才跑全部 24 题。每题独立预算，允许最多一次结构修复；结构合法但语义错误不会通过“修复”来迎合金标。单次全量最多 48 次请求，单次模型超时 20 秒，每题总计不超过 30 秒。串行测试可能花数分钟，Ctrl+C 取消实际请求。接口失败后停止继续题目，不自动换渠道或计费备选。

金标题混合虚构与真实作品名称，站点 ID 为合成测试数据，不代表已启用真实来源。结果字段含义：

| 字段 | 代表什么 | 不能代表什么 |
| --- | --- | --- |
| transportOk | 收到成功 HTTP 响应 | 不证明返回 JSON 或答案正确 |
| responseShapeOk | 响应有可识别的兼容消息结构 | 不证明意图符合 schema |
| structureOk | 意图通过字段、枚举、原句引用和站点ID校验 | 不证明否定、继承或指代理解正确 |
| semanticOk | 与该题人工固定的关键字段一致 | 不证明真实网页搜索效果或总体准确率 |
| repaired | 使用了一次结构修复 | 不能算首轮直接成功 |
| toolCallOk / toolRoundtripOk | 工具提案合法／工具返回后答复正确 | 不证明模型会选择真实检索工具 |

每次请求记录调用次数、模型 ID、参数、耗时和服务返回的数值 usage。无用量字段为 null，表示未知。兼容端点未返回 Neurons 时不会推算成本。报告不保存密钥、完整响应错误或模型思考过程。语义失败的规范名称差异需人工抽查。

## 搜索链路

```powershell
npm run probe:search -- "公开作品名称"
```

先校验实际注册的引擎，再发一条 JSON 查询，每个引擎分别计费于本轮检索任务预算。限制 `!engine`、`?category`、`:language` 等控制语法，校验返回引擎没有越过计划。搜索摘要最多保留 8 条，均为 `search_snippet` 和 candidate；不会当成已核实作品、可用下载或完整评论。

| 搜索 status | 含义 |
| --- | --- |
| observed | 正常观察到候选，还未验证身份 |
| empty | 正常返回空列表；只说明该次检索为空 |
| partial | 有候选且部分引擎故障 |
| unavailable | 无候选且存在引擎故障 |

校验失败或 HTTP 错误另记 failure，不改写成空结果。探针不做网站业务标签路由或分批补查；它是独立的执行边界测试。配置地址由本机操作者控制，可以指向本机服务，这不等于已为公共服务实现任意 URL 抓取。任意详情读取的地址限制和重定向防护须在 R2 实施。

## 报告与退出码

报告路径为本项目 `eval/runs/<UTC时间>-<类型>-<随机ID>.json`。报告文件名使用 UTC，时间字段含 Z；项目批次日期采用 Asia/Shanghai。离线报告含真实测试计数、24 个整场景的组件边界映射和 4 个延期场景；28 道整场景仍为 not_run。

退出码 0：当前命令通过。1：探针失败、模型语义不符、部分／全部引擎故障，或验证失败。2：缺少必要配置或不支持的命令。正常空搜索结果退出 0，仍不代表找到了作品。离线测试不联网，运行在线命令才会使用你配置的账户或实例。

分享前检查报告中的公开网页片段与链接。R2 需要进一步实现聊天 API、状态继承、真实来源注册与主机校验、证据提取、有限补查及页面；R3 再实施访客身份、共享额度与部署。

首轮样本、两遍执行顺序和总调用预算见 [08 首轮样本](08-first-samples.md)。`eval:model -- --all` 只跑一遍，两遍需分别执行并保留两份报告。

## 本机 SearXNG 与批次入口

```powershell
docker compose up -d searxng   # 需要宿主访问时取消 compose.yaml 中 127.0.0.1:8797 端口块注释
npm run doctor
npm run eval:search:samples
```

独立的 compose.searxng.yml 开发栈与 `search:up`／`search:down` 脚本已于 2026-12-06 删除：本机 SearXNG 一律来自 `compose.yaml` 的编排（默认只在 compose 内网，宿主调试取消回环端口块注释）。settings.yml 由应用持有（后台"来源"页写入；无文件时自动生成随机 secret），被 Git 忽略，不要将它当作可公开模板。

当前容器使用本机代理host.docker.internal:10808，配置仅在本项目生成的settings.yml中。本项目.env的Node代理变量用于Cloudflare请求，NO_PROXY保留本机直连；没有变更系统代理。复现时需要该本机代理仍在运行，或在本项目配置中替换为可用出口。模板保留直连默认，代理是本机环境差异，不是必须开启的公共依赖。

`eval:search:samples`串行执行固定12题各2遍，报告候选、故障和时间，相关性仍需独立审核。`eval:model:samples`执行24题两遍和3组工具往返，给选定Qwen型号设置本地UTC日8000 Neurons上限，每次按保守输入／输出上界预留、实际返回用量对账，未知用量立即停止当前批次。超时预留必须计入后续本机账本，不能按0处理。这个串行探针账本不负责账户其他应用或公共多用户额度。

2026-11-30已遇到Cloudflare HTTP429，当前不重复执行模型批次。先核对账号限流／剩余额度再继续；已有结果见 [09 实测结果](09-live-results.md)。
