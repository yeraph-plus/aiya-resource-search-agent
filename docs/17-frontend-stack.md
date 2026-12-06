# R3 前端选型与依赖清单

状态：2026-12-01，Asia/Shanghai。**已拍板并实施（R3-A 基础）**。本文前半保留调研过程，实际采用的栈见本节；来源编号见 [来源登记](../research/source-register.json)。

## 拍板结果（2026-12-01，用户决定）

用户要求"引一个 shadcn 和 ts 类型检查"，旧 `web/` 页面为测试产物不保留。核对后调整第四节的建议：

- shadcn/ui 官方只支持 React（Next、Vite、TanStack Start、Laravel、React Router、Astro；S47），Preact 移植均为非官方社区项目。因此**放弃 Preact＋htm**，前端改为 **React 19.3 + Vite 8 + Tailwind CSS 4 + shadcn/ui（radix-nova 预设，Lucide 图标）**，真实 TSX 由 Vite 构建，不再需要 import map、vendoring 或 JSDoc 方案。
- **TS 类型检查工具链**：`typescript@7`、`@types/node@24`、`@types/react`、`@types/react-dom`，两套 tsconfig（`tsconfig.json` 服务端 NodeNext＋`allowImportingTsExtensions`＋`erasableSyntaxOnly`；`tsconfig.web.json` 前端 bundler 解析＋`react-jsx`），`npm run typecheck`，`npm run verify` 已安装时也运行 tsc。
- 依赖分层：`react`、`react-dom`、`radix-ui`、`lucide-react`、`class-variance-authority`、`cn`、`tw-animate-css`、`@fontsource-variable/geist` 只被打包进 `web/dist/`；Vite、Tailwind、TypeScript、shadcn CLI 全部是 devDependencies。**服务端运行时仍零第三方依赖**。
- 构建与 CSP：Vite 产物为外链 JS／CSS，`script-src 'self'; style-src 'self'` 不变、不加 nonce；**禁止运行时注入 `<style>`／内联脚本**，sonner 与 next-themes 因注入样式被 CSP 拦截而移除（无头 Chrome 实测）。
- **2026-12-02 补充（R3-C）**：shadcn 的 Radix Select 同样违反该约定——打开时会注入两段 `<style>`（popper 视口滚动条样式、随滚动条宽度变化的滚动锁样式），无头 Chrome 实测 2 条 `style-src` 违规；后一段内容不固定，哈希白名单不可行，放宽为 `unsafe-inline` 或加 nonce 又与"不放宽 CSP"冲突。因此 `components/ui/select.tsx` 改为**原生 `<select>` 封装**（外观沿用触发器样式，选项列表由浏览器绘制），`radix-ui` 的 Select 相关依赖不再进入产物，主 chunk 由 352 kB 降到 264 kB。以后引入任何 Radix 浮层组件（Dialog、DropdownMenu、Popover、Tooltip 等）前必须先用无头 Chrome 实测，它们同样依赖 react-remove-scroll 或 popper 注入样式。IndexedDB 用原生封装（`web/src/lib/db.ts`），未引 idb。
- 沿用第二、三节对其余候选（Vue／Alpine／Solid／Svelte／Tailwind 单独使用）的排除结论；Tailwind 因随 shadcn 一并进入而重新纳入。

实施细节、验证证据与未做项见 [CHANGELOG](CHANGELOG.md) 的 R3-A 记录。

## 一、调研记录（拍板前，2026-12-01）

用户已明确的界面方向：用户侧只有**左侧会话历史列表＋右侧聊天框**，不含来源／模式等配置控件；全部可配置项放在**管理员后台**。

## 一、本地代码事实（决定选型的硬约束）

| 事实 | 位置 | 对选型的含义 |
| --- | --- | --- |
| 响应头 CSP：`script-src 'self'; style-src 'self'; connect-src 'self'`，无 nonce／hash／unsafe | `src/server.ts:16` | 禁止内联脚本、`eval`／`new Function`、CDN。框架必须自托管且不含运行时模板编译 |
| 无第三方运行依赖、无 node_modules、无 package-lock，Node ≥24.12 原生 TS 类型擦除 | `package.json`、`AGENTS.md` | 不引入构建链；后端 TS 直接运行，浏览器不能跑 TS（S45） |
| `web/` 仅三个静态文件，由 `node:http` 直接读取返回 | `src/server.ts:23-26` | 没有 bundler 介入点；第三方库须以**文件形式放 进 `web/`** |
| 当前 `web/app.js` 是压缩风格的单行 vanilla 代码，含模式／来源下拉框与 demo 控件 | `web/app.js`、`web/index.html` | R3 要求整体重做；后台还要承载 155 行源表、筛选、评分单选与多区域设置表单（[16](16-source-maintenance.md)），继续手写 DOM 同步成本高 |
| 结果只有模板卡片与纯文本，没有模型自由生成的 Markdown | `docs/11-local-app.md`、`src/agent.ts` | 不需要 Markdown 渲染库，也不需要 `innerHTML`；默认文本转义即可 |
| `src/storage.ts`、`src/settings.ts` 已写入 `node:sqlite`、scrypt、AES-256-GCM、会话／CSRF／登录限流与设置版本 | 文件时间 11-30 20:54，晚于 AGENTS／PLAN 最后更新 | 属于 R3-A 后端底稿：**未接入 `server.ts`，`tests/` 无对应测试**，文档仍写“代码仍是 R2d”，需在开工时纠正 |
| Git 仓库 `main` 尚无任何提交，全部文件未跟踪 | `git status` | 开工前先做一次基线提交，再引入依赖 |
| 本机 `C:\Program Files\nodejs` 为 v24.20.0，`node:sqlite` 可用；WorkBuddy shell 默认 PATH 指向自带 Node 22.23.4 | `node --version` | 低于项目要求的 24.12；在本 shell 跑 `npm` 脚本须先切到 Node 24 |

## 二、外部事实（当前官方资料与登记来源）

| 事实 | 来源 |
| --- | --- |
| 浏览器不能直接运行 TypeScript；TC39 type-annotations 提案仍为 Stage 1 | S45 |
| Node 类型擦除在 v24.12 标记 Stable；Node 26 已移除 `--experimental-transform-types`，enum／namespace／参数属性／装饰器不可用 | S43 |
| `node:sqlite` 自 v24.15.0 起为 Stability 1.2 Release candidate，不再打印 ExperimentalWarning；无 `.transaction()` 助手，需自写 | S44 |
| Preact 11 于 2026-09-29 发布，11.2.0 为当前版本；仅分发 `.mjs` ESM；支持 Chrome ≥71／Safari ≥12.1／Firefox ≥69；`useRef` 必须给初值；`useEffect` 清理延后到绘制后 | S37、S38、S40 |
| `preact/hooks` 11.2.0 **不导出** `useSyncExternalStore`（只在 `preact/compat`） | S40（读取 `hooks/src/index.d.ts`） |
| Preact 官方提供“无构建工作流”：用 import map 把裸说明符映射到本地或 CDN 的 ESM 文件 | S39 |
| 实测 `preact/dist/preact.mjs` 无外部 import；`hooks/dist/hooks.mjs` 仅一行 `from"preact"`；`htm/preact/index.mjs` import `preact` 与 `htm` | S40（`npm pack` 解包检查） |
| `<script type="importmap">` 是内联脚本，会被无 unsafe-inline 的 `script-src` 拦截；解法是给该标签加 nonce 或 CSP `'sha256-…'` 哈希 | S46 |
| Vue 完整构建用 `new Function` 编译模板，违反 CSP；运行时构建必须预编译 → 需要构建步骤 | S42 |
| Alpine 默认构建用 `new Function`；`@alpinejs/csp` 可用但禁箭头函数、模板字符串、嵌套赋值、全局对象，且必须 `Alpine.data` | S41 |
| Solid／Svelte 需要编译器；React 需构建或 compat；Tailwind 需要 CLI 构建 | S40（npm 元数据）及各项目通用知识，未逐一取证 |

体积（gzip，11.2.0／3.1.1 本地解压实测）：preact 4,997 B、hooks 1,589 B、htm 654 B，合计约 7.2 KB。

## 三、候选对比

| 方案 | 需要构建 | 严格 CSP 可用 | 体积 | 结论 |
| --- | --- | --- | --- | --- |
| 继续手写 vanilla | 否 | 是 | 0 | 放弃：后台多区域表单＋155 行可编辑表格的 DOM 同步不可维护 |
| **Preact 11 + htm** | 否 | 是，无 eval | ~7.2 KB | **推荐** |
| @preact/signals 2.11 | 否 | 是 | +~2 KB | 可选：侧栏与聊天框共享状态时再引 |
| Lit 3.3 | 否 | 是 | ~8 KB | 备选；Web Components 风格，表单与列表写法更绕 |
| Alpine 3.17（CSP 构建） | 否 | 是，但表达式受限 | ~15 KB | 放弃：CSP 构建禁模板字符串／箭头函数，后台表单写法受限 |
| Vue 3.5 | 运行时构建需预编译 | 完整构建需 unsafe-eval | ~35 KB | 放弃 |
| Solid 2／Svelte／React 19／Tailwind | 是 | — | — | 放弃：违背无构建链约定 |
| idb 8 | 否 | 是 | ~1.5 KB | 可选；原生 IndexedDB 封装约 60 行即可 |

## 四、建议方案

### 技术栈

- **用户页与后台共用 Preact 11.2.0 + htm 3.1.1**，无构建、无 JSX、无 bundler；`htm` 模板是字符串标签，不用 `new Function`，满足现有 CSP。
- **前端代码用 JavaScript + JSDoc 类型**（文件顶部 `// @ts-check`）。浏览器跑不了 TS，后端 TS 不受影响。htm 模板内容本身不做类型检查，只有 JSDoc 的 props／数据结构受检。
- **不引入**：路由库（用户页单页；后台用 hash 切换区域）、Markdown 库、UI 组件库、Tailwind、状态管理库（首期用 hooks＋一个约 20 行的订阅式 store）。
- CSS 继续**原生单文件＋自定义属性**；样式只走 class，不写内联 `style` 属性（`style-src 'self'` 会拦截内联属性）。

### 第三方库的引入方式：vendoring 而非运行时安装

1. `package.json` 增加 `devDependencies`：`preact@11.2.0`、`htm@3.1.1`（精确版本，无 `^`）。它们只作为**拷贝源**，不是运行依赖；`dependencies` 保持为空。
2. 新增脚本 `scripts/vendor-web.ts`：从 node_modules 复制 `preact/dist/preact.mjs`、`preact/hooks/dist/hooks.mjs`、`htm/dist/htm.mjs`、`htm/preact/index.mjs` 及两份 LICENSE 到 `web/vendor/`，并生成 `web/vendor/manifest.json`（名称、版本、来源路径、sha256）。文件与 npm 发布物**逐字节一致**，不做改写。
3. `web/vendor/` 随代码入库；容器镜像只带 `web/`，**不需要 node_modules**。`npm run verify` 增加“manifest 哈希与文件一致”的检查。
4. 后续升级：改版本号 → 重跑脚本 → 核对 manifest diff。

### import map 与 CSP 的处理

`hooks.mjs` 与 `htm/preact` 使用裸说明符 `preact`／`htm`，需要 import map；而 import map 是内联脚本，会被现有 CSP 拦截（S46）。两种处理：

| 方式 | 做法 | 取舍 |
| --- | --- | --- |
| **A（推荐）** | 两个 HTML 各放一段 `<script type="importmap">`，映射到 `/vendor/*.mjs`；服务端启动时对 map 文本算 sha256，把 `'sha256-…'` 加进该页面的 `script-src` | 第三方文件保持原样；哈希由服务端从实际文件计算，不会失配 |
| B | 不用 import map，脚本里改相对路径；vendor 脚本改写 `hooks.mjs` 那一行并自写 3 行 `html.js` 绑定 | 不碰 CSP，但 vendor 文件不再等于发布物，升级时多一处补丁 |

浏览器基线因此为支持 import map 的版本（Chrome ≥89、Safari ≥16.4、Firefox ≥108，2023 年起），高于 Preact 自身基线；对 2026 年公网可接受。

### 页面与目录（拟建，实施时才创建）

```
web/
  index.html              用户页：import map + 挂载点
  admin/index.html        后台页：独立入口，独立 import map
  app.css / admin.css     各自样式，共享 tokens
  vendor/                 Preact/htm 发布物 + manifest.json
  shared/                 api.js（fetch/SSE 读取）、store.js、format.js、icons.js
  user/                   app.js、Sidebar、Chat、MessageList、ResultCard、Composer、TagChips、history.js（IndexedDB）
  admin/                  app.js、Login、Settings 各区、SourcesTable、ScoreForm
```

用户页布局：左侧 `Sidebar`（会话标题、时间、删除、新建），右侧 `Chat`（消息流、阶段进度、结果卡、`Composer`）。`Composer` 附近只放可取消的类型／目标标签（R3 允许项），无来源下拉、无模式切换。IndexedDB 存消息、卡片、标签与来源进度，刷新恢复；后端不存全文。

后台：`/admin/` 独立区域，登录后按 hash 切换“模型／搜索／预算与负载／来源／管理／主站关联”，主站关联仅在能力开关打开时出现。`SourcesTable` 按 16 的筛选维度渲染，评分为“未观察／0／1／2”单选，提交由后端计算有效分。

### 依赖清单

| 类别 | 项 | 说明 |
| --- | --- | --- |
| 运行时 npm 依赖 | **无** | 保持零运行依赖；vendored 文件随代码入库 |
| vendored | `preact@11.2.0`（MIT）、`htm@3.1.1`（Apache-2.0） | 约 7.2 KB gzip |
| devDependencies | `preact`、`htm`（精确版本） | 仅作 vendoring 拷贝源 |
| 可选 devDependencies | `typescript` | 只用于 `tsc --noEmit --allowJs --checkJs` 检查 JS／JSDoc；Preact 11 类型要求 TS ≥5.1。项目至今未跑 tsc，是否引入由用户决定 |
| 可选（后续） | `@preact/signals@2.11.4` | 侧栏与聊天框共享状态变复杂时再引；需额外 4 条 import map 映射 |
| 可选（后续） | `idb@8.0.4` | 原生封装不敷使用时 |
| 平台原生（零依赖） | `node:sqlite`、`node:crypto`（scrypt／AES-256-GCM／HMAC 游标签名）、`node:http` SSE、IndexedDB、fetch 流式读取、`Intl`、`crypto.randomUUID`、CSS 自定义属性 | 后端 R3-A 全部够用 |

## 五、待用户拍板

1. 前端采用 **Preact 11 + htm（无构建、vendoring、import map + CSP 哈希）** —— 是否同意。
2. 是否引入 `typescript` 作为**仅类型检查**的 devDependency（不影响运行依赖为零）。
3. `@preact/signals` 首期不引，按需再加 —— 是否同意。
4. 开工前先对当前工作区做一次 git 基线提交 —— 是否同意。

## 六、待实测（拍板后第一步，不先写成结论）

- 现有 CSP 下用哈希放行 import map，在 Chrome／Edge／Firefox 实测页面可加载、无 CSP 违规报告。
- Preact 默认文本转义 + `class` 样式在 `style-src 'self'` 下无违规；确认不使用 `dangerouslySetInnerHTML` 与内联 style 属性。
- Node 24.20.0 下 `npm install` 精确版本、`scripts/vendor-web.ts` 拷贝与 manifest 哈希校验通过；`node_modules/` 保持被忽略。
- IndexedDB 原生封装的刷新恢复与删除行为，用无外部调用夹具验证。
- `src/storage.ts`／`settings.ts` 补离线测试并接入 `server.ts` 后，`npm run verify` 通过；同步修正 AGENTS／PLAN 中“代码仍是 R2d”的描述。
