# 20 · 资源形态标签：判定链合并计划（R3-H）

状态：**基础已实施 2026-12-03**（全测试 141 通过、无头实测 0 CSP 违规）。实施相对本计划的最终修订：
- `download` 不作聚合项：按用户决定拆为 `magnet 磁力下载`（含种子）与 `netdisk 网盘下载` 两项，不做文本细分；FORMS 共 11 词。
- sources 表**直接重构**（用户确认无历史数据需保留）：v5 迁移 `DROP TABLE sources` 后按新列重建并重新种入，不做 ALTER 兼容，旧列不存在。
- 卡片徽章展示来源档案的 forms（搜索摘要阶段 hit 本身无形态数据）；`hit.forms` 判定逻辑已就位，供后续详情层使用。
前置：R3-G 已交付（4aaec93）。

## 1. 现状评估

当前判定链有三层互相耦合的标签，外加一个身份不明的角色字段：

| 层 | 存储位置 | 实际作用 | 问题 |
|---|---|---|---|
| 任务 tasks | 来源档案 + Intent.task | 来源选择硬过滤（core.ts:10） | 前台默认 `resource`，绝大多数轮次只走这一个值；identity/profile/discussion 三个枚举实际没有独立过滤价值 |
| 资源种类 resourceKinds | 来源档案 + Intent.resourceKind | 仅 task=resource 且非 unspecified 时过滤（core.ts:11） | 与 task 强耦合，前台不暴露，模型需额外提取 + claims 证据 |
| 交付形式 deliveries | 来源档案 + hit.delivery + Intent.excludedDeliveries | 只做反向排除（core.ts:12/26），前台无入口 | 命名叫"交付"但结果卡片根本没渲染它，语义悬空 |
| 角色 role | 来源档案（自由小写串） | ① agent.ts:82 无类型轮次的 web_discovery 门禁；② ranking.ts:38 排序加分 | 用户想要的是"官网/DB站"式展示徽章，它却是功能开关；从未在前台展示 |

结论：task/resourceKinds/deliveries 三层在"来源怎么选、结果怎么标"上是同一件事的三个投影，合并为一层即可；role 的功能职责应显式化为一个布尔字段，展示职责交给新标签层。

## 2. 新判定链设计

### 2.1 统一词汇表 FORMS（单层资源形态标签）

```
info        信息页        （原 identity/profile/discussion 任务、page 交付的归属）
official    官方入口      （原 official 任务；商店/购买页归 store，不归 official）
full_work   完整作品
subtitle    字幕
patch       补丁
mod         模组
collection  合集
play        在线播放
download    下载          （聚合原 magnet/torrent/netdisk/official_download）
store       商店页面      （原 purchase/store）
```

- 同一份枚举同时用于：来源档案 `forms`、命中结果 `hit.forms`、前台次要标签、Intent.forms。
- 细分交付渠道（磁力/种子/网盘）不再作为判定枚举，可在结果卡片的说明文字中体现（模型/引擎可写）。
- 展示标签：`FORM_LABELS`（web/src/lib/types.ts 一份，后台 Sources.tsx 复用）。

### 2.2 Intent / 请求体变更（contracts.ts）

- 移除字段：`task`、`resourceKind`、`constraints.excludedDeliveries`，及 claims 对应三个 field。
- 新增字段：`forms: string[]`——用户勾选的次要标签，`maxItems: 4`、uniqueItems、enum=FORMS；有值时需 claims 证据（field 名 `forms`）。
- RoundBody：移除 `task`，新增 `forms?: string[]`。媒体类型与 siteScope/season/year/platform/language 约束不变。

### 2.3 来源选择（core.ts selectSources 新过滤链）

1. `enabled && access==='searchable'`（不变）
2. siteScope/siteIds/excludedSiteIds（不变）
3. mediaTypes 交集（不变）
4. **forms 收窄**：`intent.forms` 非空时，来源须满足 `s.forms.some(f => intent.forms.includes(f))`；未选则不过滤。
5. 排序键不变（compareSources 仅删 role 项，见 2.4）。

### 2.4 role → 通用发现源布尔（general）

- sources 表新增 `general INTEGER DEFAULT 0`（内部功能字段，不进任何下拉"角色组"）。
- agent.ts:82：无媒体类型且 siteScope=any 时，eligible 过滤改为 `s.general===1`。
- ranking.ts:38：`role==='web_discovery'` 加分改为 `general===1` 加分，`RANKING_VERSION` 升级。
- 种子换算：registry 旧 `role:'web_discovery'` → `general:1`，其余 0；catalog 目录种入默认 `general:1`、`forms:['info']`（目录来源本质是网页线索，形态未知；管理员后续可确认修正）。

### 2.5 命中判定（core.ts assessHit）

- `hit.delivery` 与 `fields.resourceKind` 判定移除，改为：
  - `intent.forms` 非空且 `hit.forms` 已知且与选择无交集 → `missing.push('form')`（降为 candidate）。
  - `hit.forms` 未知（空数组）→ 不惩罚，避免误杀。
- identity/mediaType/season/year/platform/language 判定不变；source 约束判定不变。
- deduplicate 的去重键中 `hit.delivery` 换为 `forms 排序串`。

### 2.6 模型理解阶段（agent.ts）

- 理解提示词要求模型从对话提取 `forms`（替代 task/resourceKind/排除交付），claims 证据规则同步。
- `keywordIntent`：`forms: request.forms ?? []`。
- `validateRequest` 校验 forms ∈ FORMS。

## 3. 数据与迁移（已按最终修订实施）

- **schema v5**（`PRAGMA user_version=5`）：按用户决定**不做 ALTER 兼容**——`DROP TABLE sources` 连同 `source_ratings`／`source_audit`／`source_health` 一并删除（避免已移除 id 的残留评分/审计行存活），随后按新列重建并由 seed 重新种入；旧列 `tasks`/`resource_kinds`/`deliveries`/`role` 不存在。
- **registry.json v3**：五个种子来源直接改写（如 nyaa → `forms:[full_work,subtitle,collection,magnet], general:0`），`version:3`；加载校验检查版本号（空数组也拦截）、id/name、mediaTypes⊆MEDIA、forms⊆FORMS、general 布尔、priority 范围与 access。
- **目录候选语义**：catalog 站点种为 `general=1, forms:['info']`（形态未知待管理员确认）。与旧 `role='resource_candidates'`（被无类型轮次排除）相比，**绑定+探针核验+启用后目录候选可参与"未选类型"轮次**；调度前仍须过 assess()==ready 闸门，风险有界，属有意决定。
- SourceRecord/COLUMNS/parse/insert/update/export/import/audit 全链：forms + general 进出，tasks 等旧字段移除出 API（后台不再收发）。

## 4. 前台（web/src/user）

- 移除"目标"下拉；标签结构改为 `{mediaType: string|null, forms: string[]}`。
- 新增次要标签多选 chips：FORMS 中文标签；可选项 = 启用来源 forms 并集（bootstrap `labels.forms`）∪ 当前已选；上限 4 个；保留"清除标签"。
- 输入区文案更新（"可选次要标签用于缩小范围，如：字幕、在线播放"）。
- ResultView 卡片：Badge 渲染 `hit.forms`（FORM_LABELS），与来源备注徽章并列；空则不显示。

## 5. 后台（web/src/admin）

- 来源编辑对话框：媒体类型 CheckGroup 保留；**任务/资源种类/交付形式/角色 四组合并为一个"资源形态"CheckGroup（FORMS）**；新增"通用发现源"开关（Checkbox）；备注/优先级/引擎不变。
- Sources.tsx 顶部删掉 ROLES 常量与角色下拉。
- bootstrap：`labels:{mediaTypes, forms}`（forms 同样取启用来源并集）。

## 6. 测试与验收

- 更新：contracts（schema/validate）、core（selectSources/assessHit/dedup）、agent（request/intent/门禁）、ranking（general 加分）、source-store（v5/重放/导出导入/审计）、server-site（bootstrap labels/隐身不回归）、runtime-round。
- 新增：forms 收窄过滤、general 门禁（无类型轮次）、hit.forms 未知不惩罚、registry v3 校验、存量 v4 库迁移+种子重放断言。
- 验收标准：全测试绿；无头 Chrome 实测前台（次要标签 chips、结果徽章、0 CSP 违规）；rsa-deploy 容器重建后 v4 库无损升 v5 且种子来源 forms 正确（用户启动 Docker 后做）。

## 7. 待用户确认的决策点

1. **download 聚合**：磁力/种子/网盘合并为一个"下载"标签（推荐），细分渠道只出现在卡片说明文字。
2. **catalog 目录来源默认值**：`general:1 + forms:['info']`（推荐），标注"形态未知待管理员确认"。
3. **次要标签上限**：4 个（推荐）。
4. **旧列不删**：tasks/resource_kinds/deliveries/role 留在表里停用（推荐，SQLite 删列成本高）。

## 8. 涉及文件清单

`src/contracts.ts`、`src/core.ts`、`src/agent.ts`、`src/ranking.ts`、`src/source-store.ts`、`src/storage.ts`、`src/server.ts`、`sources/registry.json`、`web/src/lib/types.ts`、`web/src/lib/api.ts`、`web/src/user/App.tsx`、`web/src/user/ResultView.tsx`、`web/src/admin/Sources.tsx`、`tests/*`（约 8 个文件）、`docs/02-product.md`、`docs/04-routing.md`、README 索引。

## 9. R3-I：前台 sidebar-03 改版 + 类型多选（2026-12-03 交付）

后台 `RoundRequest`／`AgentRequest` 的 `mediaType`（单值）改为 `mediaTypes`（数组，逐项 ∈ MEDIA、去重、空数组视为未选），标签覆盖语义不变（显式标签整体替换 intent.mediaTypes）。

前台按 shadcn sidebar-03 重写：
- 左侧 Sidebar：仅 logo（Compass 图标）+ 站点标题 + 副标题"资源搜索助手"，下方为会话列表（新建对话为组操作 +）；底部保留 IndexedDB 说明与清空入口。
- 顶部导航：SidebarTrigger（折叠/展开）+ 分隔线 + 当前对话标题（摘要）；右侧登录主站图标（core 模式）与管理后台图标，均带 Tooltip。
- 主区：新对话时输入框居中，类型选择为**多选 tab 标签**（ToggleGroup multiple，可选项 = bootstrap labels.mediaTypes）置于输入框上方；已有消息时输入框固定底部。次要标签行沿用（上限 4）。
- 本地会话 labels 形状改为 `{mediaTypes: string[], forms: string[]}`，读取时兼容旧单值 mediaType；RoundBody 改发 `mediaTypes`。
- 新增 shadcn 零件：sidebar、sheet、toggle-group、toggle（shadcn CLI，radix-nova）；TooltipProvider 需在应用层显式包（新版 sidebar 不内置）。
- 验收：`npm run check` 全绿；无头 Chrome 实测（桌面折叠/恢复、移动抽屉、类型双选 data-state=on×2、0 CSP 违规）。rsa-deploy 容器 v4→v5 重建验证仍待 Docker。
