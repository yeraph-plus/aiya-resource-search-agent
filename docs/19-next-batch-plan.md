# 19 · 下一批计划：模型服务商通用化、访问三档收尾、SearXNG 维护流程、来源备注

状态：2026-12-02，Asia/Shanghai。应用户四点要求形成的 R3-G 批次实施计划；**同日已按本计划实施完毕**（用户随后决定：settings.yml 由应用持有并随镜像版本发布、线上 compose 增 searxng 注释端口块、不做旧配置兼容）。实施证据见 [PLAN](../PLAN.md) R3-G 节。

## G1 模型服务商通用化（链接填写＋预设模板）

### 现状与问题

`settings.model.provider` 是硬编码枚举 `'groq'|'cloudflare'`，`src/model.ts` 按枚举分支拼 URL（groq 固定 `https://api.groq.com/openai/v1/chat/completions`，cloudflare 需要 account id 拼 `.../accounts/<id>/ai/v1/chat/completions`）。请求体已是 OpenAI chat-completions 形状，但 token 上限字段两家不同（cloudflare 用 `max_completion_tokens`，其余 `max_tokens`）。接 NVIDIA NIM 等新平台需要改代码。

### 调研结论（外部，2026-12-02 核对）

- NVIDIA NIM 托管端：`https://integrate.api.nvidia.com/v1/chat/completions`，Bearer `NVIDIA_API_KEY`，**OpenAI 兼容**，`max_tokens`、可选 `reasoning_effort`（部分模型映射到 chat_template_kwargs）。NIM 自托管容器同样暴露 `http://<host>:8000/v1/chat/completions`。
- 也就是说除 Cloudflare Workers AI（自有网关路径＋account id）外，主流平台均为 OpenAI 兼容：OpenRouter（`https://openrouter.ai/api/v1`）、DeepSeek（`https://api.deepseek.com/v1`）、SiliconFlow（`https://api.siliconflow.cn/v1`）、Moonshot（`https://api.moonshot.cn/v1`）、Groq、Ollama/vLLM 本地（`http://host.docker.internal:11434/v1` 等）。上述平台**均未实测**，计划按模板给出默认值，验收以真实调用为准。

### 设计

1. `Settings.model` 增改字段：`endpoint`（必填，允许两种填法：base URL 自动补 `/chat/completions`，或完整 URL；仅 https，回环允许 http）、`tokenLimitParam: 'max_tokens'|'max_completion_tokens'`（新增，默认 `max_tokens`）、`preset`（模板 id，仅前端展示与默认值填充用，服务端不依赖）；删除 `provider` 枚举。
2. `src/model.ts`：URL 由 `endpoint` 直接构造，去掉 provider 分支；请求体按 `tokenLimitParam` 选字段；cloudflare 的 account id 拼路径与 neuron 预留量特判保留（`preset==='cloudflare'` 时要求 `cloudflareAccount` secret，校验 32 hex，与现状一致）。
3. 内置预设常量（前端下拉选择后自动填默认值，可覆盖）：`groq`、`cloudflare`、`nvidia-nim`、`openrouter`、`deepseek`、`siliconflow`、`moonshot`、`local-openai`（Ollama/vLLM/NIM 自托管）、`custom`。模板字段：默认 endpoint、常见模型名示例（占位提示，不写死校验）、jsonMode 默认、tokenLimitParam、说明文案。
4. 迁移与兼容：**不做旧配置兼容**（用户决定 2026-12-02）：加载到旧形状（含 `provider` 无 `endpoint`）的设置行时，模型段重置为未配置默认值（endpoint 空），其余段保留；用户重新在后台填写即可。env 初始化用新变量 `MODEL_API_KEY`／`MODEL_ENDPOINT`／`MODEL_NAME`／`MODEL_ACCOUNT_ID`（cloudflare 模板用），旧 `GROQ_*`／`CLOUDFLARE_*` 不再读取。
5. 连带交付此前遗留的**"检查模型连接"按钮**：后台发一次最小 chat 请求（或 400 探测）区分"密钥被接受／被拒／连不上"。
6. 预算侧：`qwen27UpperBound` 按模型 id 特判保留；token 统计逻辑不依赖 provider，无需改。

## G2 访问三档＋开关关闭时彻底隐身

### 现状（已核对）

三档访问模式（`admin`/`public`/`core`）与部署开关 `SITE_INTEGRATION_ENABLED` 已实现：开关关闭时 `effectiveAccess` 收敛为 admin、`/api/bootstrap` 的 `site` 为 null、后台 core 选项禁用。仓库 compose 默认 `${SITE_INTEGRATION_ENABLED:-0}`，rsa-deploy compose 为注释行。

### 缺口（"彻底隐身"尚未完全）

开关关闭时仍有痕迹：后台"主站"标签页渲染（显示"部署已关闭此能力"）、core 选项以禁用态出现、`POST /api/admin/settings/site-check` 无条件挂载、管理员 secrets 面板出现 `siteServiceKey` 字段。

### 设计

1. capability 关闭时：后台不渲染 core 选项、不渲染主站标签页；`view().secrets` 不返回 `siteServiceKey`；`site-check` 返回 404；`/api/bootstrap` 不含 `site` 键（现状已是 null，改为省略键更干净，前端已兼容 null）。
2. 重新启用路径写入文档：compose 设 `SITE_INTEGRATION_ENABLED=1` + 重启容器——身份与扣费配置仍在库中，恢复开关后原样生效。
3. 测试：开关关闭下 bootstrap/admin 视图/路由 404 的断言更新。

## G3 来源站表与 SearXNG 的维护方案

### 调研结论

- **SearXNG 不支持 settings.yml 热重载**：任何引擎配置修改都需要重启容器（官方文档与社区一致）。Docker 挂载路径 `/etc/searxng/settings.yml`，环境变量可能覆盖引擎启用态（部署模板需检查）。
- 官方扩展引擎的方式就是 `use_default_settings` 的 engines 按名合并／`keep_only`／`remove`——本项目"配方包→受管块→构建期生成 settings.yml"与此机制一致，方向正确，**不需要推翻**。
- 应用侧"直接编辑 SearXNG"的可行边界：应用容器写共享 bind mount 的 settings.yml 没有技术障碍，但**让应用重启 searxng 容器**需要挂 docker.sock 或 watcher sidecar——安全面大、复杂度高于收益，不采用。

### 设计（应用持有 settings.yml，随镜像版本发布）

用户决定（2026-12-02）：**settings.yml 由应用持有**——内容与版本由应用镜像里的配方包决定，不做部署者手工维护的平级文件。

1. compose 把 searxng 配置目录同时挂给 app（可写 `settings.yml`）。后台"来源"页新增 **"SearXNG 配置"卡片**：显示磁盘文件与当前配方包受管块的漂移状态（配方版本、是否一致）；**"写入 settings.yml"** 由服务端生成完整文件落盘——读取现有文件保留 `server.secret_key` 等部署内容（无文件时生成随机 secret 存入 DB meta，跨重启稳定），受管块与文件头版本注释（配方包 recipeVersion＋应用版本）由应用决定。
2. 写入后页面提示部署者执行 `docker compose restart searxng`（SearXNG 无热重载，应用不碰 docker.sock）。恢复部署、升级镜像后重复同一操作即可。
3. 不让应用重启 searxng 容器（挂 docker.sock／watcher sidecar 均不采用）。
4. **线上 compose.yaml 的 searxng 服务加注释端口块**：默认不发布端口（仅 compose 内网），需要外网可达时取消注释 `ports: - "127.0.0.1:8797:8080"`（本机）或 `8080:8080`（公网，需自行加反代与限流）。
5. 一致性防线沿用现状：绑定与实例不匹配时 `engine_missing` 状态＋探针不可用。
6. `docs/18-deployment.md` 增"引擎变更流程"小节。

## G4 来源站备注列（用户可见提示）

### 设计

1. SQLite schema v4：`ALTER TABLE sources ADD COLUMN note TEXT NOT NULL DEFAULT ''`（`user_version` 3→4，旧库自动迁移；>4 仍拒启）。
2. `SourceRecord`/`ExportedSource` 增 `note`（纯文本，≤120 字符，部署者维护；导入导出与审计 before/after 包含 note；种子 registry.json 支持可选 note）。
3. 后台"来源"页：编辑对话框加"备注"输入框，列表加列。
4. 用户侧 `ResultView` 卡片：来源带 note 时显示标签式提示（如"注册登录后可免费下载"），空则不显示；文案来自部署者而非模型输出，React 渲染天然转义，无注入面。
5. 测试：迁移、编辑审计、导出导入往返、前端展示各一条。

## 批次边界与验收

- 全部交付物在普通模式下离线于主站可用；G1 模板中只有经真实调用验收的平台才在文档标"已实测"，其余标"模板未实测"。
- 证据分层：离线（tsc＋`npm run check`）→ 浏览器（假运行时）→ 在线（用户提供的真实 Key，逐平台）。
- 不做：模型多实例并存/自动切换（单配置）；SearXNG 容器自动重启；note 的模型自动生成。
