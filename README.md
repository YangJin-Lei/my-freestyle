# my-freestyle

> 本地优先的「线上镜子」与个人尺码 / 发型 / 风格适配助手（TypeScript + pnpm Monorepo）。

`my-freestyle` 坚持**本地优先、数据可控、确定性规则优先与出网审计透明**：个人体型/足部/头脸档案、衣橱单品、试穿反馈与生成缓存默认全部保存在本地 SQLite 与本地资产目录，任何外网请求（AI 生图、LLM 解析、商品网页抓取）均经过统一的 `createAuditingFetch` 网关落盘审计；所有带有成本或副作用的操作（如 `preview.generate`）受浏览器同源一次性 `confirmToken` 保护。

---

## 核心能力

- **个人档案与历史闭环**（`module-profile` / `module-history`）：管理 `body`（身高、体重、胸腰臀肩宽）、`foot`（脚长/宽/脚背）、`head_face`（6 种脸型、发量、发质、发际线、颅顶高度、头围）及购买/穿著反馈。
- **确定性品类适配引擎**（`module-fit-advisor` + `pack-apparel` / `pack-footwear` / `pack-hair`）：
  - 服饰与鞋靴基于尺码表余量与历史反馈偏差收缩给出可解释推荐；
  - 发型包结合脸型矩阵、发量/发质/发际线风险与同类发型反馈降权给出修改微调建议。
- **衣橱与线上镜子**（`module-wardrobe` + `module-item-parser` + `fit-kit`）：
  - 支持商品链接解析（含 SSRF 防护与防爬降级）、尺码表截图多模态提取、LLM 合身点评与真实衣橱持久化；
  - 通过 `calibrateGarmentProportion` 基于人体关键锚点计算真实比例校准参数，优先将真实衣橱单品接入 `module-recommend` 排序与成套搭配（衣橱为空时自动回退内置示例目录）。
- **多模型 AI 试穿预览与缓存**（`module-preview`）：支持 Tier 1/2 预览费用估算、内容寻址持久化缓存（`preview_cache`）及统一接口暴露（REST HTTP / CLI / MCP Server / React Web UI）。

---

## 5 分钟本地启动

### 环境要求

- Node.js `>= 22`
- `pnpm`（仓库使用 `pnpm@11.x`）

### 安装与启动

```bash
# 1. 安装工作区依赖
pnpm install

# 2. 同时启动后端服务（默认 http://127.0.0.1:3456）与前端 Vite 开发服务器
pnpm dev
```

也可分别启动或打包运行：

```bash
pnpm dev:server   # 仅启动服务端（apps/server/src/main.ts）
pnpm dev:web      # 仅启动前端（apps/web）
```

> 数据默认存储于 `~/.my-freestyle/`（可通过环境变量 `FREESTYLE_HOME` 覆盖）：包含 `freestyle.db`（SQLite）、`assets/`（本地图片）、`secrets.json`（本地密钥，0600 权限）与可选 `config.toml`。

> 本地代理支持（无需开启 VPN TUN 模式）：启动前设置 `HTTPS_PROXY=http://127.0.0.1:7897`（或 `HTTP_PROXY` / `ALL_PROXY`，或在 `config.toml` 配置 `[network]` `proxy = "http://127.0.0.1:7897"`）即可直连 OpenRouter / OpenAI / Gemini，本地 `127.0.0.1` / `localhost` 流量自动绕过。

---

## 模型配置说明（设置页免重启热更新）

打开 Web 前端「设置」页面配置即可**实时生效，无需重启服务**（`ProviderRuntime` 会在每次生图 / LLM 调用时比对签名并按需重建实例）：

### 1. 生图模型（Nano Banana / GPT-Image / Cloudflare）

- **Google Gemini 原生（Nano Banana）**：
  - `flavor`: `gemini`
  - 默认端点：`https://generativelanguage.googleapis.com/v1beta`
  - 默认模型：`gemini-2.5-flash-image`（支持切换 `gemini-3.1-flash-image-preview` 等）
  - 支持 `aspectRatio`（`9:16` / `3:4` / `1:1`）及环境变量 `GEMINI_API_KEY`
- **OpenAI GPT Image**：
  - `flavor`: `openai`
  - 默认模型：`gpt-image-1`（支持 `edits` 参考图编辑模式）
  - 支持 `size`（如 `1024x1536` / `1024x1024`）与 `quality`（`low` / `medium` / `high`），环境变量 `OPENAI_API_KEY`
- **其他兼容服务**：内置 Cloudflare Workers AI（`CLOUDFLARE_API_TOKEN` + Account ID）、字节豆包 Seedream、阿里通义万相、腾讯混元预设。

### 2. 文本与多模态 LLM（商品解析 / 合身点评）

- 支持 **OpenAI**（`gpt-4.1-mini`）、**DeepSeek**（`deepseek-chat`）、**阿里通义千问**、**字节豆包**、**智谱 GLM** 及 **Cloudflare Workers AI**；
- 也可在任意多模态生图服务上勾选「可复用为文本 API」作为回退文本通道；
- 在设置页切换模型或修改 API Key 后，下一次 `item.parse_url` / `item.parse_image` / `item.advise_fit` 即自动切换至新 `LLMProvider`。

---

## 开源插件与扩展指南

项目通过 `.dependency-cruiser.cjs` 严格守护架构边界（`core` 独立、`module-*` 与 `pack-*` 互不依赖、由 `apps/server` 组合根统一装配）：

### 1. 新增品类包（Category Pack）

1. 在 `packages/pack-<category>/` 创建包目录，仅依赖 `@freestyle/sdk`（及可选 `@freestyle/fit-kit`）。
2. 在 `manifest.json` 声明 `kind: "pack"`、`id` 与 `requires.domains`（如 `["head_face"]`）。
3. 通过 `definePack({ manifest, pack })` 实现 `attributeSchema`、`fit`（确定性规则 + 可解释 `reasons`）、`feedback` 词汇与 `usage` 模型。
4. 在 `apps/server/src/main.ts` 的 `loadModules({ packs: [...] })` 中注册即可自动接入 `fit.recommend`。

### 2. 新增功能模块（Feature Module）

1. 在 `packages/module-<name>/` 创建包目录，仅依赖 `@freestyle/sdk`（禁止直接导入其他 `module-*` 或 `pack-*`）。
2. 在 `manifest.json` 声明 `requires.ports`、`requires.capabilities` 与 `storage.tablePrefix`（若使用 SQLite 迁移）。
3. 通过 `defineModule({ manifest, migrations, register })` 注册 Capability（写/出网副作用操作标记 `risk: "side_effect"`）。
4. 跨模块协作通过 `ctx.call(...)` 与 `ctx.emit(...)` 完成，并在 `apps/server/src/main.ts` 装配。

### 3. 接入 Python FitModel 侧车（可选本地 Worker）

`packages/adapter-fit-python` 已实现 `FitModel` Port 契约，支持以受控本地子进程或 `127.0.0.1` HTTP Sidecar 方式接入自定义机器学习尺码/版型预测模型（默认端点 `http://127.0.0.1:8765`，严格校验请求/响应 Schema 与超时保护，不污染 `core` 与 `modules` 纯 TS 主线）。

---

## 常用校验命令

```bash
pnpm biome check .      # 代码规范与格式检查
pnpm typecheck          # 全工作区 TypeScript 严格类型检查
pnpm test               # 全量 Vitest 单元与端到端测试
pnpm --filter @freestyle/web build  # 前端生产构建
pnpm check:boundaries   # dependency-cruiser 模块依赖边界检查
```
