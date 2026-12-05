# 21 · 配方系统收敛：主应用单一验证 + 剩余站点批量接入

状态：2026-12-05 计划形成，待用户修订后实施。用户方向已拍板：**"由主应用自己验证就足够了"**——三层验证收敛为应用内单一验证器＋受控探针门禁，配套计划把剩余 ~150 个 catalog_only 站点经 SearXNG 与应用后台低成本接入。本文件是 [16 来源维护](16-source-maintenance.md) 合同的修订草案。

## 1. 现状与问题

### 1.1 三层验证、各自维护

| 层         | 载体                                                                                                                     | 验证器                                                                                                                                                                    | 维护者                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| L1 开发者静态层 | 三套版本化文件：`sources/catalog.json`（207 条目）、`sources/recipes.json`+`searxng-engines.json`（配方包）、`sources/registry.json`（种子源） | `src/catalog.ts` merge（身份归并/URL 清洗/冲突保留）、`src/recipes.ts` buildBundle（配方↔XPath 定义一致＋伪源 engineSettings 复检＋digest recipeVersion）、`source-store.ts` registry v3 schema 校验 | 开发者，随镜像发版            |
| L2 应用一致性层 | SQLite 运行站表                                                                                                            | 启动校验 DB 绑定 vs 当前包 digest；`sources:check` 比对 manifest 与 SearXNG `/config` 注册                                                                                            | 应用（自动）＋管理员（检查按钮）     |
| L3 实例与探针层 | SearXNG 实例                                                                                                             | 受控探针（known-result 查询＋域名核对＋解析检查）→ `verification_pending`→`ready`                                                                                                        | 应用（自动）＋管理员（probe 按钮） |

### 1.2 问题

1. **同一件事在三处表达**。"某站点怎么搜"分散在 catalog 条目、registry 源、recipes 配方三处，每处有独立校验器和文档合同（doc 16 共 134 行合同）。runtime 真源其实早已是 SQLite（source-store.ts 第 1 行注释），三套文件只是种子，但它们的验证器仍全部活在代码路径上。
2. **接入成本失衡**。新站点接入 = 开发者改 3 个文件 → 发版 → 部署 → 重启 SearXNG → 后台绑定 → probe。后台无法创建源、无法写配方（`bind` 只接受配方包内 engineName）。结果：150 个站点停在 catalog_only，"配方随发行版发布"成了接入瓶颈。
3. **大部分静态验证是历史包袱**。catalog 的 legacy 出处保留、冲突保留、aliases、provenance——R3-H 之后 forms/general 语义已变，tagHints 只剩 mediaTypes 过滤后一个字段被消费；伪源 engineSettings 复检与 buildBundle 校验高度重叠。

## 2. 目标形态

**单一真源 = 应用 SQLite sources 表（扩展为完整源定义，含声明式配方）。验证收敛为"应用内单一验证器 + 受控探针门禁"。SearXNG settings.yml 受管块是唯一派生产物。**

```
管理员后台（唯一编辑面）
  └─ 写入 sources 表（资料 + 绑定 + 声明式配方）
       └─ 应用内单一验证器 validateSource(record)   ←—— 替代 L1 三处校验 + L2 绑定校验
            ├─ 通过 → 状态 verification_pending
            │     └─ 受控探针通过 → ready（L3 探针门禁保留，这是唯一不动的外部验证）
            └─ 派生：managedBlock(DB) → settings.yml 写入 → 部署者重启 searxng（R3-G 流程不变）
```

- L1 三套文件的三个验证器 → 一个 `src/source-validate.ts`；三套文件降级为**首次启动种子**（一次性导入，代码已有此语义）与**只读参考资料**。
- L2 启动校验简化为"DB 自洽"（配方 schema 正确、绑定指向自己表里的配方），不再与发版文件对 digest；`sources:check` 保留但只对 SearXNG `/config` 注册态比对。
- L3 探针门禁原样保留——它是唯一接触真实站点的验证，是"主应用自己验证"的核心。

## 3. 设计

### K1 验证器合一 + DB 配方列（后端核心）

|   |   |
| - | - |

1. schema v6：sources 表加 `recipe` JSON 列（NULL = catalog_only/未配方）。内容：`{kind:'builtin'|'xpath', engineName, definition?}`；xpath definition 为声明式白名单字段 `{searchUrl, resultsXpath, urlXpath, titleXpath, contentXpath, paging?, timeout?, shortcut}`——与现 searxng-engines.json 字段一致，**不含任何可执行代码**。`recipeVersion` 改为对 recipe 内容 digest（沿用 `recipes.ts` 的 canonical+digest），DB 内自算，不再来自发版包。
2. 新 `src/source-validate.ts`：单入口 `validateSource(record)`，合并现有三处校验——schema（id/name/mediaTypes/forms/general/access/hosts）、host 规则（searchUrl host ⊆ allowedHosts；结果域核对留探针）、builtin 引擎名核对（对照 SearXNG 内置引擎白名单常量）、xpath 字段白名单。`recipes.ts` 保留 canonical/digest/manifestOf/managedBlock，删 buildBundle 的校验职责。
3. `source-store.ts`：seed 逻辑简化（种子一次性导入，失败即跳过并告警，不再抛死启动）；`bind`/新增 `setRecipe` 写入走 validateSource；启动校验改为 DB 自洽检查。
4. 后台 API：`PUT /api/admin/sources/{id}/recipe`（保存后状态 → verification_pending）；审计记录含 recipe before/after digest。

### K2 SearXNG 生成管线改 DB 真源

1. `sources:build` / settings.yml 写入（R3-G 已交付的后台卡片）输入源从配方包改为 DB：`managedBlock` 按 DB 中 kind=xpath 的 recipe 生成 definitions。
2. `sources:check` 简化：只比对 DB 配方 → manifest → 实例 `/config` 注册态，报告 `engine_missing` / `recipe_changed`；删除与发版包的比对。
3. `recipes.json`/`searxng-engines.json` 的运行时读取全部移除（`loadBundle` 删除或仅剩种子导入用）。

### K3 后台配方编辑 + 前端

1. Sources 编辑器新增"执行配方"段：builtin（引擎下拉＋允许域）或 xpath（结构化表单：搜索 URL、四个 XPath、分页/超时/shortcut），保存即写 recipe。**这是策略变化**：原合同"配方开发者维护、后台不可编辑"——收敛依据见 §5。
2. 状态显示：`recipe_pending` 语义变为"未填配方"，`verification_pending` 为"已填未探针"，不变。
3. 候选目录降级：后台"来源"页的目录候选区改为只读建议列表（来自 catalog.json 静态数据），点击"建源"预填 id/name/hosts；删除 `sources:merge`（`scripts/merge-source-catalogs.ts` 归档，catalog.json 不再重新生成）。

### K4 剩余站点批量接入

1. 对 150 个 catalog_only 站点分组：SearXNG builtin 可覆盖的（预计少数，逐个核对内置引擎清单）／WordPress 类搜索页（复用 aiya423down 模板）／Booru/论坛类（复用 ghxi 模板）／需单独评审的。
2. 提供批量 seed 导入脚本（`sources:import` 已有按 sourceId 合并语义，扩展接受 recipe 字段）：模板＋域名批量生成 verification_pending 源。
3. 每站闭环：后台 probe（known-result 查询）→ 人工抽查结果域 → 启用。**承诺边界不变**：probe 失败即停在 verification_pending，不承诺"输入域名便支持任意站"。
4. 首批实接 5–10 站作为验收样本，记录到 CATALOG.md 状态列。

## 4. 文档改写

- doc 16：§"三份资料各管什么"改为"单一运行真源（DB）＋种子/参考资料"；新站点接入流程改为后台自服务流程；删除与发版包对 digest 的合同项。
- doc 13（source-catalog）：标注 catalog.json 转只读参考。
- doc 18（deployment）：SearXNG 引擎变更流程改为"后台改配方 → 写 settings.yml → 重启 searxng → probe"。

## 5. 安全边界分析（后台可写配方）

原设计禁止后台编辑配方的理由是"不让后台输入变成执行目标"。收敛后风险与缓解：

| 风险        | 缓解                                                                 |
| --------- | ------------------------------------------------------------------ |
| 配方注入可执行代码 | definition 为纯声明式字段白名单，无 Python/shell；SearXNG xpath 引擎本身只执行 XPath   |
| 逃逸允许域     | searchUrl host 硬校验 ⊆ allowedHosts；结果域由探针核对；运行时 scope rejected 继续拦截 |
| 误配置静默上线   | probe 门禁强制（verification_pending 不面向访客）；审计含 before/after digest     |
| 权限面       | 仍单管理员会话；无新权限等级                                                     |

结论：声明式配方 + 单管理员 + probe 门禁下，后台自服务风险可控；省掉的是"开发者发版"这个最大接入瓶颈。

## 6. 非目标

- 不做 SearXNG 容器自动重启（沿用 R3-G 决定）。
- 不做配方版本回滚 UI（审计 digest 足够定位）。
- 不承诺 150 站全部接通；catalog 中工具页/软件项目/订阅接口继续不接入。
- 不改五维人工评分与 ranking。

## 7. 验收

1. K1 后：全量测试迁移（source-store/recipes/server tests），DB 自洽启动、`PUT recipe` 400/200 边界、审计 digest 断言。
2. K2 后：`sources:build` 从 DB 生成与现配方包产物等价（对现有 2 个 xpath 源做 golden 比对）；`sources:check` 对真实实例报告一致。
3. K3 后：无头 Chrome 后台编辑配方→probe→ready 闭环（假运行时）＋ 0 CSP。
4. K4 后：首批 5–10 站真实 probe verified 记录；`npm run check` 全绿。
