# my-freestyle 架构设计

> 状态：草案 v0.4　·　最后更新：2026-12-05
> 本文描述宏观架构与约定，不涉及具体实现细节。实现中的重大偏离请以 ADR 形式记录在 `docs/adr/`。

## 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v0.4 | 2026-12-05 | 保留长期扩展目标并补充分阶段实现约束；明确 Capability 与接口适配边界、静态装配优先、事件失败语义、数据域所有权、卸载与评分可信度约定 |
| v0.3 | 2026-12-05 | 范围由"衣服"扩展为服饰、鞋、包、生活用品、发型/理发/烫发等；引入**品类包**与 `Offer = Product \| Service`；生图提升为核心，新增**预览管道**与三档分级；模块改名（`size_advisor`→`fit_advisor`，`wardrobe`→`history`，`visual`→`preview`），移除 `hairstyle` 模块（发型改为品类包）；重排路线图 |
| v0.2 | 2026-12-05 | 后端主线由 Python 改为 TypeScript（pnpm monorepo）；Python 仅作为可选本地 worker 经 Port 接入 |
| v0.1 | 2026-12-05 | 初稿（Python 主线） |

## 1. 项目定位

my-freestyle 是一个**本地优先**的个人风格与选型助手。覆盖的不只是衣服，还包括鞋、包、生活用品，以及发型、理发、烫发等服务：根据你的身体数据、历史记录和偏好，回答"买哪个、选哪个尺码、哪款更适合我、哪个更划算"，并在你选好之后，用你的数据生成预览图，让你一眼看出是否合适。

核心卖点：

- **选型**：适配度推荐（尺码、款式、风格），越用越准。
- **性价比**：可解释、可调权重的价值评估。
- **预览**：选好之后根据个人数据生成示意图，直观判断是否合适。

### 目标

- 数据默认只存本机，任何出网行为对用户可见、可控。
- 品类与功能都可以独立增删：加一个品类不改引擎，加一个功能不改品类。
- 外部服务（电商、生图、LLM、本地模型）可替换，核心逻辑不绑定任何平台或语言。
- 对 Agent 友好：能力可以通过 MCP 暴露，也能接入第三方 Agent 生态。

### 非目标（v0.x 阶段）

- 不做云端多用户 SaaS 与账号体系。
- 不做爬虫式数据采集，只使用官方开放接口或用户主动提供的数据。
- 不做静默下单或预约；任何带副作用的电商操作都必须经过人工确认。
- Tier 2（使用用户照片的预览）之前，不处理用户照片。
- 不承诺生成图等同于真实合身：预览是示意，适配结论以数据为准。

## 2. 设计原则

1. **依赖倒置**：核心层只定义接口，外部世界通过适配器实现。
2. **模块自治**：模块之间禁止互相依赖，协作只能通过事件或能力调用。
3. **能力即契约**：对外能力使用带 schema 的 Capability 描述；REST、CLI、MCP 是独立适配层，可复用契约但不要求由同一份定义自动生成全部交互。只有重复成本被实际验证后，才增加代码生成。
4. **规则优先，LLM 辅助**：推荐结果由确定性算法产生，LLM 只负责交互、解析和解释。
5. **可解释**：每个评分必须附带理由。
6. **出网可见**：所有对外请求统一经过出网网关，记录审计日志。
7. **先简后繁**：长期边界先定义，运行机制按阶段实现。v0.1 使用静态装配、单进程和最小持久化；动态插件、通用任务平台、跨接口生成和 worker 管理只有在路线图对应阶段才实现。
8. **语言边界清晰**：TypeScript 是唯一主线；Python 只能作为可选 worker，经 Port 进入，不进入 core、modules 与 packs。
9. **品类无关**：引擎通用，品类差异由品类包提供。通用流程中的品类分支应优先改为 pack 契约；只有稳定、真实的共性才进入 core，避免把所有差异强塞进过度通用的接口。
10. **图是数据的呈现，不是数据本身**：先由确定性引擎得出适配结论，再把结构化数据交给生成模型；预览图不能替代数据结论。

## 3. 总体架构

```
┌──────────────────────────────────────────────────────────────┐
│ interfaces   HTTP (Hono) │ CLI │ MCP Server │ Web (React)        │
└──────────────────────────────┬───────────────────────────────┘
                               │ 统一调用 Capability
┌──────────────────────────────▼───────────────────────────────┐
│ modules      通用功能引擎（独立 workspace 包，互不依赖）            │
│  profile │ history │ fit_advisor │ value_score │ preview          │
└───────────────┬──────────────────────────────┬───────────────┘
                │ 按品类 id 查找                 │
┌───────────────▼──────────────┐               │
│ packs   品类包（互不依赖）      │               │
│  apparel │ footwear │ hair │ bags …            │
│  声明：个人数据域 / 属性 schema / 适配规则 /      │
│       反馈词汇 / 使用模型 / 预览配方             │
└───────────────┬──────────────┘               │
                │ 只依赖 ↓                      │
┌───────────────▼──────────────────────────────▼───────────────┐
│ core         领域模型 + 纯逻辑 + Ports + 事件定义 + Pipeline 抽象    │
│  模型: Offer(Product|Service) │ ProfileDomain │ PreviewSpec        │
│  Ports: CommerceProvider │ CommerceActions │ ImageGenerator          │
│         LLMProvider │ VisionAnalyzer │ FitModel │ Repository         │
│  fit-kit: 尺寸型适配的通用算法（纯函数）                             │
└──────────────────────────────▲───────────────────────────────┘
                               │ 实现 ↑
┌──────────────────────────────┴───────────────────────────────┐
│ adapters     适配器（同样是独立 workspace 包）                     │
│  commerce: manual / csv / douyin / ...                              │
│  imagegen: fake / seedream / openai / comfyui                       │
│  llm:      fake / openai-compat / ollama                            │
│  worker:   vision-local / fitmodel-local ──┐                        │
└────────────────────────────────────────────┼─────────────────────┘
                                             │ 127.0.0.1 HTTP
                          ┌──────────────────▼─────────────────────┐
                          │ workers/*（可选，Python + uv，v0.5 起）  │
                          └────────────────────────────────────────┘

platform（横切运行时）：插件加载 · 依赖注入 · 配置 · SQLite · 任务队列 · 出网网关 · 审计 · WorkerSupervisor
apps/server（组合根）：唯一允许同时依赖所有具体包的地方
```

两个独立的扩展维度：**加功能 = 加 module，加品类 = 加 pack**。这是依赖方向和领域边界，不要求首版就支持运行时安装第三方包。v0.1 由组合根静态导入并注册已启用的模块、品类包和适配器；后续如出现外部扩展需求，再评估动态加载与兼容策略。

## 4. 依赖规则

| 包 | 可以依赖 | 禁止依赖 |
|---|---|---|
| `@freestyle/core` | zod | 其余所有包 |
| `@freestyle/sdk` | core | 其余所有包 |
| `@freestyle/fit-kit` | core | 其余所有包 |
| `@freestyle/pack-*` | core、sdk、fit-kit | 其他 pack、module、adapter、interface、platform |
| `@freestyle/module-*` | core、sdk | 其他 module、pack、adapter、interface、platform |
| `@freestyle/adapter-*` | core、sdk | module、pack、interface |
| `@freestyle/platform` | core | module、pack、adapter 的具体实现 |
| `@freestyle/interface-*` | core、platform | module、pack、adapter 的具体实现 |
| `apps/server` | 全部 | — |
| `apps/web` | core 与各 module / pack 的 `contracts` 子路径（仅 schema 与类型） | 实现代码 |

module 与 pack 之间没有静态依赖：module 在运行时通过 core 的品类注册表按 id 查找 pack。

三道防线共同保证边界：

1. **包依赖**：pnpm 的严格 `node_modules` 隔离，未在 `package.json` 声明的包无法被解析。
2. **静态检查**：CI 中运行 `dependency-cruiser`，规则示意：

```js
// .dependency-cruiser.cjs（示意，以工具文档为准）
module.exports = {
  forbidden: [
    {
      name: "core-independent",
      severity: "error",
      from: { path: "^packages/core/" },
      to: { path: "^packages/", pathNot: "^packages/core/" },
    },
    {
      name: "modules-independent",
      severity: "error",
      from: { path: "^packages/module-([^/]+)/" },
      to: { path: "^packages/module-", pathNot: "^packages/module-$1/" },
    },
    {
      name: "packs-independent",
      severity: "error",
      from: { path: "^packages/pack-([^/]+)/" },
      to: { path: "^packages/pack-", pathNot: "^packages/pack-$1/" },
    },
    {
      name: "modules-and-packs-isolated",
      severity: "error",
      from: { path: "^packages/(module|pack)-" },
      to: { path: "^packages/(adapter|interface)-" },
    },
    {
      name: "module-pack-no-cross",
      severity: "error",
      from: { path: "^packages/module-" },
      to: { path: "^packages/pack-" },
    },
  ],
};
```

3. **Lint 规则**：`adapter-*` 包内禁止直接使用全局 `fetch`，只能使用平台注入的 `ctx.http`（见第 12 节）。

## 5. 仓库结构

```
my-freestyle/
├─ package.json / pnpm-workspace.yaml / tsconfig.base.json
├─ packages/
│  ├─ core/                 # 模型(Zod)、Ports、事件、Pipeline 与 CategoryPack 抽象
│  ├─ sdk/                  # 面向插件作者的稳定公开 API
│  ├─ fit-kit/              # 尺寸型适配的通用算法（余量、品牌偏差修正），纯函数
│  ├─ platform/             # loader、container、config、db、jobs、egress、audit、worker-supervisor
│  ├─ interface-http/
│  ├─ interface-cli/
│  ├─ interface-mcp/
│  ├─ module-profile/       # 个人数据，按域分段
│  ├─ module-history/       # 购买、使用与反馈记录
│  ├─ module-fit-advisor/
│  │   ├─ manifest.json
│  │   ├─ migrations/
│  │   ├─ test/
│  │   └─ src/
│  │      ├─ index.ts       # defineModule(...)
│  │      ├─ contracts.ts   # 对外 schema 与类型（web 可引用）
│  │      ├─ capabilities.ts
│  │      ├─ service.ts     # 业务逻辑
│  │      ├─ handlers.ts    # 事件处理
│  │      └─ tables.ts      # 本模块的表
│  ├─ module-value-score/
│  ├─ module-preview/       # 预览管道（见第 10 节）
│  ├─ pack-apparel/
│  ├─ pack-footwear/
│  │   ├─ manifest.json
│  │   ├─ test/
│  │   └─ src/
│  │      ├─ index.ts       # definePack(...)
│  │      ├─ contracts.ts   # 属性 schema、个人数据域
│  │      ├─ fit.ts         # FitRuleSet
│  │      ├─ feedback.ts    # 反馈词汇
│  │      ├─ usage.ts       # UsageModel
│  │      └─ preview.ts     # PreviewRecipe
│  ├─ pack-hair/            # v0.4
│  ├─ adapter-commerce-manual/
│  ├─ adapter-commerce-csv/
│  ├─ adapter-imagegen-fake/
│  ├─ adapter-imagegen-*/   # seedream / openai / comfyui ...（v0.3 起）
│  ├─ adapter-llm-fake/
│  ├─ adapter-llm-openai-compat/
│  └─ adapter-worker-vision/   # Python worker 的 HTTP 客户端（v0.5 起）
├─ apps/
│  ├─ server/               # 组合根；发布为 `my-freestyle`（npx 入口）
│  └─ web/                  # React + Vite；src/features/<module>/
├─ workers/                 # 可选 Python worker（v0.5 起）
│  └─ vision/               # pyproject.toml（uv）、src/、tests/
├─ contracts/               # 由 Zod 导出的 JSON Schema（生成物，不手改）
├─ tests/
│  ├─ contract/             # Port 与 CategoryPack 契约测试
│  └─ e2e/
└─ docs/
   ├─ ARCHITECTURE.md
   └─ adr/
```

命名约定：包名用 kebab-case（`module-fit-advisor`、`pack-footwear`），模块 id 与表前缀用 snake_case（`fit_advisor`）。

用户数据目录默认为 `~/.my-freestyle/`，与代码仓库分离。

## 6. 模块与插件机制

module 与 pack 共用同一套加载机制，通过 manifest 的 `kind` 区分。

### 6.1 模块清单

长期设计中，每个可扩展包可带 `manifest.json`，使平台无需执行代码就能读取需求。v0.1 manifest 仅用于校验和配置，不据此发现或执行任意外部代码；模块和 pack 由 `apps/server` 静态导入，依赖在启动时校验。

```json
{
  "kind": "module",
  "id": "fit_advisor",
  "version": "0.1.0",
  "apiVersion": "1",
  "description": "适配度推荐",
  "requires": {
    "ports": ["Repository"],
    "optionalPorts": ["LLMProvider"],
    "capabilities": ["profile.get"]
  },
  "events": {
    "subscribes": ["PurchaseRecorded", "FitFeedbackSubmitted"],
    "publishes": ["FitAdviceGenerated"]
  },
  "storage": { "tablePrefix": "fit_advisor_" }
}
```

模块入口只做声明与注册：

```ts
export default defineModule({
  manifest,
  register(reg) {
    reg.capability(recommendFit);
    reg.on(FitFeedbackSubmitted, updateBias);
    reg.scorer(fitScorer);
  },
});
```

### 6.2 生命周期

长期生命周期：`发现 → 校验清单（Zod）→ 解析依赖 → 执行迁移 → 加载 → register → 启动`。v0.1 将“发现 / 加载”实现为组合根中的静态注册，避免把动态插件安全、版本兼容和故障隔离带入首版。

- 后续动态加载阶段，单个可选包加载失败可隔离并给出明确提示；v0.1 的必需包启动失败应明确报错并停止启动，不能静默进入功能不完整状态。
- 必需的 Port 或 Capability 缺失时，包进入"未满足依赖"状态而不是崩溃；`optionalPorts` 缺失时降级运行。

### 6.3 新增与删除

| 操作 | 做法 |
|---|---|
| 新增功能 | 新建 `packages/module-<id>/`，写 manifest 与 `defineModule`；加入配置的 `enabledModules`；前端在 `features/<id>/` 加页面（Vite 的 `import.meta.glob` 自动收集） |
| 新增品类 | 新建 `packages/pack-<category>/`，写 manifest 与 `definePack`；加入配置的 `enabledPacks`，引擎无需改动 |
| 临时关闭 | 从 `enabledModules` / `enabledPacks` 中移除 |
| 彻底删除 | 删除包目录与前端 feature 目录；`freestyle module purge <id>` 可选择清除该模块的数据 |
| 第三方扩展 | v0.x 仅支持仓库内的包；第三方分发方式见第 18 节 |

### 6.4 Capability：一次定义，多处暴露

```ts
export const recommendFit = defineCapability({
  id: "fit.recommend",
  risk: "read",                 // read | write | side_effect
  input: FitQuery,              // Zod schema
  output: FitAdvice,
  handler: async (q, ctx) => { /* ... */ },
});
```

- 各接口适配层可读取 Capability 的 id、schema 与风险级别，按自身交互和安全约定注册路由、命令或工具。首版可手动声明适配映射；避免让领域契约承担界面、传输和授权细节。
- 前端从包的 `contracts` 子路径直接导入 schema 与类型，无需代码生成，前后端不会漂移。
- `risk` 分三级：`read`、`write`、`side_effect`。MCP 默认只开放 `read`；会产生费用或出网的能力（如 `preview.generate`）默认不对 MCP 开放。
- 模块之间需要实时能力时，通过 `ctx.call("profile.get", ...)` 按能力名调用，依赖契约而不是实现。必需依赖在启动时校验；可选依赖必须声明降级行为。模块不能把“调用失败后降级”当作未声明依赖的替代。

### 6.5 事件总线

- 进程内事件总线，事件用 `defineEvent(name, schema, version)` 定义，命名用过去式（`PurchaseRecorded`）。事件载荷带 `category`，处理器据此分流。
- v0.1 事件总线是进程内、尽力而为的通知机制：处理器异常单独记录，不回滚已经完成的发布方操作；调用方不得依赖事件实现强一致更新。需要可靠重试或跨进程投递时，再引入持久化 outbox / Job，并明确幂等键与重复投递语义。
- 典型协作：`history` 发布 `FitFeedbackSubmitted`，`fit_advisor` 订阅并更新"某品牌 / 某店 × 品类"的偏差，前者完全不知道后者存在。

## 7. 品类包

### 7.1 为什么需要

如果按"功能 × 品类"拆模块，会出现 `size_advisor_shoes`、`value_score_hair` 这样的组合爆炸。做法是**引擎通用，品类差异放进品类包**：引擎（`fit_advisor`、`value_score`、`preview`、`history`）不含任何品类知识，需要时按品类 id 向注册表取对应的 pack。

### 7.2 品类树

品类组织成树，pack 通过 `parent` 挂在树上，子品类可继承父品类的默认规则。示例（v0.1 只实现 apparel 与 footwear）：

```
apparel（服饰）── tops / bottoms / outerwear
footwear（鞋）
bags（包）
hair（发型）── cut / perm / color
accessories（配饰：眼镜、手表、戒指 …）
```

### 7.3 CategoryPack 扩展点

```ts
export interface CategoryPack {
  readonly id: string;                         // "footwear"
  readonly parent?: string;
  readonly requiredDomains: ProfileDomainId[]; // 需要的个人数据域
  readonly attributeSchema: ZodType;           // 商品 / 服务的品类属性
  readonly fit: FitRuleSet;                    // 适配规则
  readonly feedback: FeedbackVocabulary;       // 反馈词汇与映射
  readonly usage: UsageModel;                  // 性价比的使用模型
  readonly preview?: PreviewRecipe;            // 预览配方（可选）
}

export interface FitRuleSet {
  evaluate(ctx: Ctx, subject: ProfileView, offer: Offer): FitResult;
  // FitResult = { score: 0..1, pick?: Pick, confidence: 0..1, reasons: Reason[] }
}

export interface UsageModel {
  estimateUses(ctx: Ctx, offer: Offer, history: HistoryView): UsageEstimate;
  // 穿着次数 / 维持周期 / 预期寿命
}

export interface PreviewRecipe {
  readonly tiers: ReadonlySet<PreviewTier>;                      // 0 | 1 | 2
  buildSpec(ctx: Ctx, sel: Selection): PreviewSpec;              // 纯数据，确定性
  renderLocal?(spec: PreviewSpec): SvgDocument;                  // Tier 0：本地纯函数渲染
  buildGenerationRequest?(spec: PreviewSpec, tier: 1 | 2): ImageRequest;   // Tier 1/2：生成条件
}
```

### 7.4 各品类的声明示例

| 品类包声明 | 服饰 | 鞋 | 发型 / 烫发 |
|---|---|---|---|
| 需要的个人数据 | 身高体重、腰围等 | 脚长、脚宽、脚背 | 脸型、头围、发质发量 |
| 商品 / 服务属性 | 版型、面料、尺码表 | 楦型、码制、材质 | 长度、层次、卷度、维护周期 |
| 适配规则 | 尺寸余量 | 脚长与宽度余量 | 脸型发质匹配 + 打理成本 |
| 反馈词汇 | 偏小 / 合适 / 偏大 | 磨脚 / 偏松 / 刚好 | 满意度、打理难度、维持时长 |
| 使用模型 | 预估穿着次数 | 穿着次数与磨损 | 服务价 ÷ 维持周期 |
| 预览配方 | 服装叠加 / 模特图 | 脚部 / 鞋图 | 换发型 |

尺寸型品类（服饰、鞋）共用 `fit-kit` 中的余量计算与品牌偏差修正，各自只提供品类参数；非尺寸型品类（发型）自行实现 `FitRuleSet`。

### 7.5 个人数据按域分段

个人数据拆成多个域（`body`、`foot`、`head_face`、`hand_wrist` 等），由 `profile` 模块存储。

- `profile` 模块拥有个人数据的存储、版本迁移、授权和访问 API。Pack 声明所需的数据域及字段约束，不直接拥有 profile 数据表；稳定且跨多个 pack 复用的基础域 schema 才提升为共享契约。新增域先作为 pack 契约或 profile 扩展定义，避免 core 收纳尚未验证的品类字段。
- **渐进式录入**：用户选择某个品类时，引擎读取该 pack 的 `requiredDomains`，缺失才引导录入，不要求一次性填写全部数据。

### 7.6 Offer 模型

```ts
type Offer = Product | Service;
```

- `Product`：SKU、尺码表、价格、商品图等。
- `Service`：服务项目、门店与发型师、价格、时长、维持周期（理发、烫发等）。
- 两者都带 `category`、`attributes`（由对应 pack 的 `attributeSchema` 校验）和 `raw`（平台原始数据）。

### 7.7 验证抽象的策略

抽象靠差异大的品类来验证：v0.1 先做服饰和鞋（同属尺寸匹配），v0.4 再用发型（非尺寸型、服务型、最依赖预览）压力测试。如果 `CategoryPack` 接口能同时容下这三种，说明抽象成立；容不下就在 v0.4 之前调整接口，代价可控。

## 8. 数据与存储

- **SQLite 单文件**（WAL 模式），驱动 better-sqlite3，ORM 用 Drizzle。
- **迁移按模块管理**：每个模块包含自己的 `migrations/` 目录，平台的 `MigrationRunner` 依次执行，并在 `module_migrations(module_id, version)` 表中记录进度。Drizzle 本身不提供多分支迁移，这一层由平台提供，逻辑很小。pack 默认不建表，品类相关数据存放在引擎的表中，以 `category` 字段区分，属性用 JSON 列并由 pack 的 schema 校验。
- 表归属：模块只访问自己的表（统一前缀）；平台自有表为 `modules`、`module_migrations`、`jobs`、`audit_log`、`settings`。
- 跨模块引用使用稳定 ID，数据库外键只在同一模块所有权边界内使用。没有跨模块外键不能单独保证可卸载：每个模块还需声明它创建的数据、引用关系和卸载策略（保留并标记、导出后删除，或级联删除）；默认不静默删除用户数据。`purge` 必须预览影响并由用户确认。
- 图片存文件系统，按内容哈希命名，数据库只存路径与元数据；预览结果与其来源数据（PreviewSpec、模型、参数、时间）一并存档。该目录同时是 worker 的共享输入目录（见 11.5）。
- 配置用 TOML，经 Zod 校验；API Key 优先存系统 keyring，不进配置文件、不进仓库（实现方案见第 18 节）。
- 数据主权：提供 `freestyle export`（JSON + 图片打包）与 `freestyle wipe`（一键清除）。
- 身体与面部相关数据的加密存储作为可选项，见第 18 节。

## 9. 选型与性价比引擎

### 9.1 管道

```
意图/查询 → 候选源（Offer）→ Filters（硬条件）→ Scorers（打分）→ Ranker（加权）→ Explainer（解释）
```

```ts
export interface Filter {
  readonly id: string;
  apply(ctx: Ctx, items: Candidate[]): Candidate[] | Promise<Candidate[]>;
}

export interface Scorer {
  readonly id: string;
  readonly defaultWeight: number;
  score(ctx: Ctx, item: Candidate): Score | Promise<Score>;   // Score = { value: 0..1, reasons: Reason[] }
}
```

Filter 与 Scorer 通过 `reg.filter(...)`、`reg.scorer(...)` 注册。引擎只调用 `pack.fit` 与 `pack.usage`，新增一个筛选或评分维度只需要新增一个对象。权重由用户在设置中调整，Ranker 只做加权合成。缺失分项不按零分处理：结果需记录实际参与评分的维度、归一化方式和缺失项，并在证据不足时降低整体置信度，避免缺数据的候选被系统性压低或抬高。

### 9.2 适配度（fit）

引擎调用对应品类的 `FitRuleSet.evaluate`，得到 `FitResult`。

**尺寸型品类（服饰、鞋）的基础流程**，由 `fit-kit` 提供：

1. 将商品尺码表与用户个人数据逐项比较，得出各尺码的余量。
2. 用该品牌（或店铺）的历史反馈修正偏差（采用有界的先验收缩；样本数不足时降低影响并展示样本量）。
3. 输出推荐尺码、置信度和理由。

降级顺序：有可比尺码表 → 用尺码表；没有 → 参考同品牌历史且明确显示样本量；再没有 → 可提供通用换算参考并标为低置信度，不将其呈现为可靠的合身结论。反馈数据可能受退换货、穿着场景和用户主观评价影响，不能直接等同客观测量。

**非尺寸型品类（如发型）**：由 pack 自行实现，例如脸型、发质与款式的匹配度，加上打理成本和历史满意度，同样输出带理由的 `FitResult`。

### 9.3 性价比评分

| 维度 | 说明 | 数据来源 |
|---|---|---|
| 价格水平 | 当前价在历史价格中的分位 | 自建价格快照 |
| 单次使用成本 | 价格 ÷ 预估使用次数（服务类为价格 ÷ 维持周期） | pack 的 `UsageModel` + 用户历史 |
| 品质 | 材质、做工、评价摘要 | 商品详情、评价摘要 |
| 后悔风险 | 适配度置信度低、该品牌或店铺历史退换率与不满意率高 | 用户历史 + 适配度置信度 |

多数平台不提供价格历史，因此系统自建 `price_snapshots`，用定时任务记录关注商品的价格，这是性价比判断的数据基础。

### 9.4 计算放在哪里

- v0.x 阶段，适配与价格分位的计算量很小，全部在 TypeScript 内完成。
- 当数据量或模型复杂度超出这个范围（例如训练学习型合身模型），再通过 `FitModel` Port 下沉到 Python worker。规则引擎仍然是默认实现和降级路径。

### 9.5 LLM 的位置

LLM 只用于：自然语言入口、解析商品详情页的尺码表、把 Score 的理由润色成对话。**不参与打分**，保证结果可复现、可测试、成本低。

## 10. 预览管道

### 10.1 定位与原则

预览回答的是"选好之后，我穿上或做上去大概是什么样"。它建立在适配结论之上，而不是反过来：

- 先由 `fit_advisor` 得出结论，预览才基于它生成。
- 生成模型会"美化"，一张好看的图不等于合身；尺码、鞋宽这类问题图像本身也验证不了。因此预览必须标注"示意图"，并与关键数据（尺码、余量、置信度）并排展示。
- 每张预览都存档其来源数据，用户可以核对。

### 10.2 管道

```
选择（Selection）+ 个人数据 + 商品参考图
        │
        ▼
   PreviewSpec（结构化、确定性，由 pack.preview.buildSpec 产出）
        │
        ├─ Tier 0 ─▶ pack.preview.renderLocal ─────────────▶ SVG（本地）
        │
        └─ Tier 1/2 ▶ 授权检查 ▶ buildGenerationRequest ▶ ImageGenerator ▶ 后检 ▶ 存档
```

```ts
export type PreviewTier = 0 | 1 | 2;

export interface PreviewSpec {
  readonly category: string;
  readonly selection: SelectionRef;
  readonly subject: Record<string, unknown>;     // 来自个人数据的参数，不含照片
  readonly itemRefs: ImageRef[];                 // 商品或发型参考图
  readonly annotations: Annotation[];            // 要并排展示的关键数据（尺码、余量、置信度）
  readonly constraints: PreviewConstraints;
}
```

`preview` 模块负责编排：构建 spec、选择档位、授权检查、提交 Job、后检、存档、成本估算与缓存。品类相关的部分（构建 spec、本地渲染、生成条件）全部来自 pack 的 `PreviewRecipe`。

### 10.3 三档预览

| 档位 | 内容 | 出网情况 | 数据类别 |
|---|---|---|---|
| Tier 0 | 数据可视化：尺码对比、余量示意、脚型叠图等，本地渲染为 SVG | 零出网 | — |
| Tier 1 | 无肖像的生成式示意：只送参数和参考图，生成人偶或模特图 | 出网，不含用户照片 | `body_metrics` 等度量数据 |
| Tier 2 | 照片级试穿、试发：使用用户照片，含人脸 | 逐次明确授权，优先本地模型 | `photos`、`face_biometrics` |

- **没有生成模型，产品依然成立**：Tier 0 完全本地，是生成质量不达标时的降级路径。
- Tier 2 优先走本地模型（如 ComfyUI 适配器）；云端适配器需要在发送前展示"将要发送的内容和目的地"，并逐次确认。
- 本地换发型或试穿如果通过 ComfyUI 实现，只是一个 HTTP 适配器，不需要自己写 Python worker；worker 仅用于自定义 CV 预处理（如脸型提取、头发分割）。

### 10.4 成本、缓存与后检

- **成本**：云端生图计费，适配器可提供 `estimateCost`，生成前向用户展示预估成本与剩余配额。
- **缓存**：按 `PreviewSpec` 哈希复用结果，相同输入不重复生成。
- **后检**：内容安全与基本质量检查（分辨率、失败重试），不合格则重试或回退到 Tier 0。

### 10.5 可行性验证

不同生成模型对"参考图试穿""换发型"的效果差异很大，选型之前需要一次小规模验证：用同一组数据测试若干候选模型，评估是否可用，再确定默认适配器。验证结果写入 ADR。

## 11. 外部集成（Ports）

### 11.1 电商与本地生活：CommerceProvider 与 CommerceActions

```ts
export const Cap = {
  Search: "search", Detail: "detail", SizeChart: "size_chart",
  Price: "price", Reviews: "reviews", Cart: "cart", Order: "order", Booking: "booking",
} as const;
export type Cap = (typeof Cap)[keyof typeof Cap];

export interface CommerceProvider {                    // 只读
  readonly id: string;
  readonly capabilities: ReadonlySet<Cap>;
  search(query: string, filters: SearchFilters): Promise<Offer[]>;
  getOffer(offerId: string): Promise<Offer>;
  getSizeChart(productId: string): Promise<SizeChart | null>;
  getPrice(skuId: string): Promise<PriceQuote>;
}

export interface CommerceActions {                     // 有副作用，单独成口
  addToCart(skuId: string, qty: number, confirm: ConfirmationToken): Promise<CartResult>;
  placeOrder(cart: CartRef, confirm: ConfirmationToken): Promise<OrderResult>;
  book(serviceId: string, slot: TimeSlot, confirm: ConfirmationToken): Promise<BookingResult>;
}
```

约定：

- 统一的 `Offer` 模型，保留 `raw` 字段存平台原始数据；平台差异只存在于适配器内部，核心不出现任何平台名。
- 适配器通过 `capabilities` 声明自己实现了哪些能力，上层先查询再调用。
- **读写分离**：搜索比价与加购、下单、预约是两个端口；所有副作用操作都需要 `ConfirmationToken`（品牌类型），该令牌只能由平台的人工确认界面签发，Agent 无法自行生成。
- 第一阶段用 `manual`（粘贴链接 / 手动录入）和 `csv` 适配器跑通完整流程，不依赖任何平台接入。

### 11.2 Agent 生态接入（含抖音）

- **对外**：MCP Server 暴露 `risk="read"` 的能力，让其他 Agent 调用选型与性价比分析。
- **对内**：第三方电商或 Agent 开放接口封装为 `CommerceProvider` 适配器，经 MCP client 或官方 SDK 接入。
- 抖音等平台的 Agent 接口细节尚未核实（准入条件、数据范围、限流、使用条款），见第 18 节。设计上保证平台变化只影响对应适配器。
- 只使用官方开放接口，不做页面抓取。

### 11.3 生图：ImageGenerator

```ts
export const ImageCap = {
  TextToImage: "text_to_image",
  ReferenceImages: "reference_images",
  MultiReference: "multi_reference",
  Edit: "edit",                 // 局部编辑 / 蒙版
} as const;
export type ImageCap = (typeof ImageCap)[keyof typeof ImageCap];

export interface ImageRequest {
  prompt: string;
  references?: ImageRef[];      // 用户照片 / 商品图 / 发型参考
  mask?: ImageRef;
  params?: ImageParams;
  tier: PreviewTier;            // 供出网网关做授权检查
}

export interface ImageGenerator {
  readonly id: string;
  readonly capabilities: ReadonlySet<ImageCap>;
  readonly dataLeavesDevice: boolean;
  readonly dataClasses: ReadonlySet<DataClass>;     // 会接收哪些类别的数据
  estimateCost?(req: ImageRequest): CostEstimate;
  submit(req: ImageRequest): Promise<JobRef>;       // 异步任务制
  poll(job: JobRef): Promise<JobResult>;
}
```

候选适配器：火山方舟 Seedream、通义万相、OpenAI 图像模型、本地 ComfyUI。适配器通过能力位声明自己支持什么，`preview` 模块据此选择可用的适配器与档位。

### 11.4 LLM：LLMProvider

一个 OpenAI 兼容适配器覆盖大部分服务（DeepSeek、通义、豆包等）；Ollama 作为纯本地选项。

### 11.5 本地 Python worker（可选，v0.5 起）

Python 只用于数值计算和自定义本地模型，例如脸型提取、头发分割等 CV 预处理，以及数据积累后的学习型合身模型。它是**可选组件**，通过 Port 接入：

```ts
export interface VisionAnalyzer {
  readonly id: string;
  readonly dataLeavesDevice: false;                 // 类型层面保证不出网
  analyzeFace(image: FileRef): Promise<FaceAnalysis>;
  segmentHair(image: FileRef): Promise<HairSegmentation>;
}

export interface FitModel {
  train(samples: FitSample[]): Promise<ModelRef>;
  predict(model: ModelRef, query: FitQuery): Promise<FitPrediction>;
}
```

规则：

1. **Python 只经 Port 进入**：core、modules 与 packs 只依赖接口，不知道背后是 Python。
2. **worker 可选**：未安装时相关功能显示"未安装视觉组件"，通过 manifest 的 `optionalPorts` 降级。
3. **worker 不碰主数据库**：不直接读写 SQLite，状态归 TypeScript 一侧，避免双写。
4. **大数据传引用，不传二进制**：图片通过共享数据目录中的路径或哈希传递。
5. **worker 无状态**（模型文件除外），便于重启与替换。
6. **默认不出网**：本地推理意味着照片不出本机。

运行方式：

- 通信：`127.0.0.1` 随机端口 + 启动令牌的 HTTP；耗时操作沿用 Job 语义（submit / poll）。
- 生命周期：平台层的 `WorkerSupervisor` 按需用 `uv run` 拉起子进程，负责健康检查（`/healthz`）、超时、崩溃重启与退出清理，只在一处实现。
- 契约单一来源：在 TypeScript 中用 Zod 定义 Port 的入参出参，导出为 JSON Schema 放入 `contracts/`，Python 侧据此生成 Pydantic 模型；CI 检查生成物是否与源 schema 一致。
- 契约测试：同一套 `tests/contract/` 对 fake worker（TypeScript 实现）与真实 worker 都运行，没有 Python 环境也能完成开发与测试。

### 11.6 适配器质量保证

- 每类 Port 有一套**契约测试**（`tests/contract/`），所有适配器必须通过。
- 每类 Port 都提供 `fake` 适配器：开发、测试和离线演示都不需要真实 API 或 Python 环境。

## 12. 隐私与安全

- **默认零出网**：没有配置任何外部适配器时，系统以纯规则 + 本地数据运行，Tier 0 预览可用。
- **出网网关**：适配器不能直接使用全局 `fetch`（由 lint 规则强制），只能使用平台注入的 `ctx.http`。适配器必须声明 `dataLeavesDevice` 与 `dataClasses`，用户按"适配器 × 数据类别"授权，所有出网请求写入审计日志。
- **数据类别**：`body_metrics`、`foot_metrics`、`head_face_metrics`、`photos`、`face_biometrics`、`purchase_history`、`product_images` 等。其中 `photos` 与 `face_biometrics` 需要逐次授权，授权不持久化。
- **发送前可见**：向云端适配器发送任何数据前，界面展示"将要发送的内容、目的地与用途"，用户确认后才发送。
- **照片处理**：上传前去除 EXIF 等元数据；临时文件在任务结束后清理；生成结果只保存在本地；人脸相关数据不写入普通日志，用户可一键删除。
- **worker 隔离**：只监听 `127.0.0.1`，要求启动令牌；不具备出网权限（容器部署时禁用外网）；只读访问共享输入目录。
- **MCP 安全**：默认绑定 `127.0.0.1` 并要求 token；工具按 `risk` 分级，`write` 与 `side_effect` 需要显式开启；会产生费用或出网的预览能力默认不开放。
- **日志脱敏**：身体数据、面部数据、真实姓名、地址不写入普通日志。
- **供应链**：依赖锁定版本（pnpm lockfile、uv lock），CI 中分别做依赖漏洞扫描。

## 13. 任务与调度

- 任务队列：仅当有耗时、可恢复任务时使用进程内循环 + SQLite `jobs` 表，不引入 Redis。v0.1 的同步录入与推荐不强制包装成 Job；生图、批量操作等异步工作在对应阶段再接入。
- 定时任务：croner，用于价格快照等周期性工作。
- 生图、批量比价、尺码表解析、worker 推理等耗时操作都以 Job 形式提交，调用方轮询或订阅完成事件。
- 生成类 Job 在提交前经过成本估算与授权检查，超出用户设定的配额时需要确认。

## 14. 技术栈

| 层 | 选型 |
|---|---|
| 运行时与工程 | Node.js 当前 LTS，pnpm workspaces，TypeScript（strict） |
| Web 框架 | Hono |
| Schema 与校验 | Zod（同时作为契约来源） |
| 存储 | SQLite（better-sqlite3）+ Drizzle ORM，平台提供按模块的 MigrationRunner |
| CLI | Commander 或 citty |
| Agent 接口 | 官方 `@modelcontextprotocol/sdk` |
| 配置与密钥 | TOML + Zod 校验；系统 keyring |
| 任务与调度 | 进程内队列 + croner |
| 前端 | React + Vite + TypeScript，按 `features/*` 自动收集 |
| 预览渲染（Tier 0） | pack 提供纯函数输出 SVG，前端直接展示，CLI 与 MCP 也可复用 |
| 边界检查 | pnpm 包隔离 + dependency-cruiser + ESLint 规则 |
| 质量工具 | Vitest、Biome 或 ESLint、tsc、GitHub Actions |
| Python worker（可选） | Python 3.12+，uv，FastAPI，Pydantic，ruff、pyright、pytest |
| 分发 | npm（`npx my-freestyle`）；Docker 镜像（含 worker 的完整版）；桌面端后期评估 |
| 文档 | VitePress（中英双语 README） |

## 15. 质量保障

- **测试分层**：`core` 与 `fit-kit` 纯函数单元测试 → Port 与 CategoryPack 契约测试 → 模块集成测试（使用 fake 适配器）→ 少量 e2e。
- **品类包契约测试**：所有 pack 必须通过同一套测试，覆盖属性 schema 有效性、适配规则的确定性、反馈词汇映射、预览 spec 可序列化。
- **预览测试**：Tier 0 的 SVG 输出做快照测试；Tier 1/2 用 fake 生图适配器验证管道与授权流程。
- **CI 分 job**：
  - TypeScript：Biome 或 ESLint、`tsc`、Vitest、dependency-cruiser。
  - worker（存在时）：ruff、pyright、pytest，并校验 `contracts/` 生成物。
  - 契约测试：对所有适配器、pack 与 worker 运行。
- **版本约定**：`sdk` 使用语义化版本，包通过 `apiVersion` 声明兼容范围；破坏性变更只在主版本发布。
- **文档**：重要决策写入 `docs/adr/`，每条一个文件，编号递增。

## 16. 演进路线

| 版本 | 范围 | 完成标准 |
|---|---|---|
| v0.1 | `profile` + `history` + `fit_advisor`；品类包 `apparel`、`footwear`；仅在两类规则确有复用时实现 `fit-kit`；CLI + 本地 Web；纯本地。建立稳定的 `Offer` / `CategoryPack` 最小契约；预览与外部模型 Port 可先作为设计契约，不要求实现所有 fake 适配器 | 录入个人数据、商品尺码表和穿着反馈后，能为服饰和鞋给出带理由、样本量与置信度的适配建议，并支持渐进式录入；无云服务仍可完成主流程 |
| v0.2 | `value_score`；`manual` / `csv` 商品来源；价格快照；`preview` 模块的 **Tier 0** | 对候选排序；选中后能看到本地示意（尺码对比、余量、脚型叠图） |
| v0.3 | LLM 适配器与解释层；MCP Server（只读）；生图可行性验证；首个云端 `ImageGenerator` 适配器与 **Tier 1** 管道 | 选中后能生成无肖像示意图，带"示意图"标注、关键数据并排展示与来源存档；有成本估算与出网确认 |
| v0.4 | 品类包 `hair`（压力测试抽象）与 `Service` 型 Offer；首个真实电商 / 本地生活适配器；确认闸门 | 发型能给出适配度与预览；能检索商品并在人工确认后加购或预约 |
| v0.5 | **Tier 2**（本地优先）；`WorkerSupervisor` 与首个 Python worker（按需）；更多品类包（如 `bags`） | 照片级预览逐次授权，本地视觉分析不出网；worker 缺失时优雅降级 |

首版只实现 v0.1 的范围。长期包边界可以先体现在目录、依赖约束和契约上，但运行时采用组合根静态注册；不建设第三方包发现与执行。v0.1 暂无可靠异步需求时不建通用任务框架；事件只用于非关键的进程内通知，关键写入由同一用例显式完成。数据迁移按模块目录组织，但只实现实际需要的迁移与备份策略。`fit-kit` 以服饰和鞋的真实共同算法为准，不为抽象而抽象。Tier 1/2、MCP、云端适配器和 Python worker 按路线图推进；若生成质量验证不达标，Tier 0 仍可独立成立。

## 17. 关键决策记录

| 决策 | 选择 | 理由 | 备选 |
|---|---|---|---|
| 主线语言 | TypeScript | 项目负载以 API 编排与 schema 驱动为主，计算量轻；前后端同语言，契约单一来源；分发与桌面端打包简单 | Python |
| Python 的角色 | 可选本地 worker，经 Port 接入，v0.5 起 | 仅在自定义 CV 与学习型模型有真实需求时引入，避免提前抬高安装门槛 | 全程双栈；纯 TS |
| 品类建模 | 引擎通用 + 品类包 | 避免"功能 × 品类"组合爆炸，加品类不改引擎 | 按品类拆模块；单一巨型 Garment 模型 |
| 商品模型 | `Offer = Product \| Service` | 理发、烫发等服务与商品共用同一套筛选、评分与预览管道 | 为服务单独建一套管道 |
| 预览策略 | 数据驱动、三档分级，图只做呈现 | 防止好看的图误导合身判断；隐私随档位分级；无生成模型时 Tier 0 仍可用 | 直接用用户照片生成；只做文生图 |
| 尺寸型算法 | 抽成 `fit-kit` 共享库 | 服饰与鞋共用余量与偏差修正，避免 pack 之间互相依赖或重复实现 | 每个 pack 自带一份 |
| 仓库形态 | pnpm monorepo，每个模块、品类包与适配器一个包 | 依赖边界由包系统强制，删包即删功能 | 单包 + 目录约定 |
| 部署形态 | 模块化单体，单进程（worker 除外） | 本地安装简单，边界靠依赖规则保证 | 微服务 |
| 存储 | SQLite + Drizzle，按模块迁移 | 零运维、单文件便于导出与备份 | PostgreSQL |
| 事件机制 | 进程内事件总线 | 本地单进程足够，实现简单 | 消息队列 |
| 推荐方式 | 规则与统计优先，LLM 辅助 | 可复现、可测试、可解释、成本低 | 纯 LLM 决策 |
| Agent 接口 | MCP | 与主流 Agent 生态对接成本低 | 自定义 REST 协议 |
| 电商接入 | Port + 适配器 + 能力位 | 隔离平台差异，支持渐进接入 | 在核心中直接对接平台 SDK |
| worker 通信 | 本机 HTTP + 启动令牌 | 契约清晰、易调试、Job 语义一致 | MCP stdio、gRPC |

## 18. 待定问题

- 哪些生成模型能满足"参考图试穿""换发型"的质量要求，以及各自的价格、限流与是否支持参考图和局部编辑（v0.3 的可行性验证）。
- 商品图作为参考图送入第三方生成服务，是否涉及版权或平台使用条款。
- Tier 1 中发型的"无肖像"呈现方式：参数化人偶、参考发型图，还是其他方式。
- 个人数据域 schema 的归属与扩展方式：哪些放在 core 的通用域，哪些由 pack 贡献。
- 品类树的粒度，以及子品类继承父品类规则的具体机制。
- 抖音及其他平台的 Agent / 开放接口：个人开发者能否准入、可用数据范围、限流、使用条款、是否提供价格历史，以及本地生活类服务（理发、烫发预约）的接入渠道。
- 身体与面部数据是否需要加密存储，以及对性能和易用性的影响。
- 生成成本与配额的呈现方式，以及默认的每月上限。
- 开源许可证：MIT 或 Apache-2.0。
- 尺码表数据来源：用户录入、商品页解析，还是社区共建；是否需要共享机制，以及共享时如何保护隐私。
- SQLite 驱动：better-sqlite3 的跨平台预编译问题，是否改用 Node 内置的 sqlite 模块。
- keyring 方案：原生模块的跨平台安装问题，是否需要回退到加密文件或环境变量。
- Python worker 的分发方式：uv 按需安装、Docker 完整镜像，还是独立下载包。
- 桌面端形态：Electron、Tauri，还是只提供 Web + Docker。
- 第三方插件的分发与发现方式：npm 包加配置声明，还是插件目录。
- Zod → JSON Schema → Pydantic 的具体工具链选择与生成物校验方式。
