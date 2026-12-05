# 前端信息架构改版方案（前端优先）

## Context

当前前端是顶部 hash 导航（个人数据 / 尺码建议 / 购买与反馈），与目标产品形态不符。需要改成左侧功能导航 + 独立个人中心，并把功能拆成五个入口：衣服评估、鞋子评估、发型评估、综合搭配、保存配置。

本轮遵循已确认的「前端优先」模式：只做前端 UI 与交互，照片、生成结果与搭配配置存浏览器 IndexedDB；AI 图片先用 canvas 本地合成「占位示意图」，不发外部请求。后端能力（照片解析、提示词构建、真实生图、配置持久化）下一阶段补齐，前端调用点集中在 `api` 与本地适配层，避免重写页面。

## 目标信息架构

左侧固定导航（移动端变为顶部横向滚动）：

1. 衣服评估 — 尺码照片 + 本人照片，可选用结构化尺码表；生成占位示意图，尺码表可用时展示真实 `fit.recommend` 结论。
2. 鞋子评估 — 无图片，仅商品信息 + 尺码表 + 真实 `fit.recommend`。
3. 发型评估 — 本人照片 + 发型参考照片；脸型/头围来自个人中心；生成占位示意图，评估结果标注待后端接入。
4. 综合搭配 — 全身照片为画布；左侧物品面板按分类维护候选物品，拖拽或点按添加到照片上形成图层；canvas 合成占位图。
5. 保存配置 — 列出已保存搭配，支持查看与删除。

底部独立「个人中心」：身体、足部、头部脸型、默认照片（本人/全身）、购买与反馈只读列表。

## 页面与组件

新增：

- `apps/web/src/components/SideNav.tsx` — 侧栏与路由配置。
- `apps/web/src/components/PhotoUpload.tsx` — 选择图片、降采样、存 IndexedDB、预览、替换/移除。
- `apps/web/src/components/SizeChartEditor.tsx` — 从现有 `FitSection` 抽出的尺码表编辑器。
- `apps/web/src/components/FitAdviceView.tsx` — 从现有 `FitSection` 抽出的结果展示（尺码、分数、置信度、理由）。
- `apps/web/src/features/apparel/ApparelPage.tsx`
- `apps/web/src/features/footwear/FootwearPage.tsx`
- `apps/web/src/features/hair/HairPage.tsx`
- `apps/web/src/features/outfit/OutfitPage.tsx`
- `apps/web/src/features/saved/SavedPage.tsx`
- `apps/web/src/lib/db.ts` — IndexedDB 打开与升级。
- `apps/web/src/lib/photoStore.ts` — 照片 Blob 存取、设置项、搭配物品、已保存配置。
- `apps/web/src/lib/useObjectUrl.ts` — Blob → objectURL，卸载/切换时 revoke。
- `apps/web/src/lib/composeImage.ts` — canvas 占位图合成（衣服、发型、搭配三种模式）。
- `apps/web/src/lib/image.ts` — 上传图片降采样（最长边 ≤1600px）。

改造：

- `apps/web/src/App.tsx` — AppShell + 左侧导航 + 页面切换；默认路由 `apparel`。
- `apps/web/src/features/profile/ProfileSection.tsx` — 改为个人中心：增加头部脸型表单、默认照片、历史只读列表。
- `apps/web/src/api.ts` — 补 `head_face` 类型与脸型标签。
- `apps/web/src/styles.css` — 侧栏布局、照片框、画布、物品面板、保存列表；保留白底极简、无卡片。

删除：

- `apps/web/src/features/fit/FitSection.tsx`（能力拆入共享组件与衣服/鞋子页）。
- `apps/web/src/features/history/HistorySection.tsx`（列表迁入个人中心）。

## 数据与本地存储

IndexedDB 数据库 `my-freestyle` v1：

- `photos`: `{ id, role, blob, mime, createdAt }`；role = `upload` | `generated`。
- `settings`: `{ key, value }`；存默认本人照片、全身照片的 photoId。
- `items`: `{ id, category, name, photoId?, createdAt }`；综合搭配的候选物品。
- `outfits`: `{ id, name, backgroundPhotoId, layers: { itemId, x, y }[], itemsSnapshot, imageId, createdAt }`；保存配置。

约束：

- 只存 Blob，不存 objectURL；预览统一用 `useObjectUrl`，卸载时 revoke。
- 上传图片先降采样，降低配额压力；写入捕获 `QuotaExceededError` 并提示。
- 本轮删除搭配时只删除生成图，不删除原始上传照片（可能被个人中心复用）。

## 关键交互

- 路由：沿用 hash（`#/apparel`、`#/footwear`、`#/hair`、`#/outfit`、`#/saved`、`#/profile`），不引入路由库。
- 衣服页：照片必填；尺码表折叠为「精确尺码数据（可选）」；生成时先本地合成占位图，若填了尺码表则同时调用 `fit.recommend` 展示真实结论；未填则提示「照片解析与评估待后端接入」。
- 鞋子页：复用尺码表编辑器与结果组件，商品名称留空时使用「本地商品」。
- 发型页：本人照片与发型参考图必填；展示个人中心的脸型/头围；生成占位图并标注「示意图，发型评估待后端接入」。
- 综合搭配：物品面板含分类选择、名称、可选照片；桌面端 HTML5 拖拽到画布，移动端点按「添加到画布」；图层按分类固定层级，可删除；canvas 固定 1080×1440，按 cover 绘制底图与图层；生成后可保存配置。
- 保存配置：列表显示生成图缩略图、日期、物品摘要；点击查看详情，支持删除。
- 个人中心：默认照片用于衣服/发型（本人）与综合（全身）页面预填；历史列表只读。

## 实施步骤（每步 `pnpm check` 通过后单独提交）

1. Shell + 侧栏 + 五个空页面 + 个人中心迁移；验证桌面/移动导航与路由。
2. 抽取共享组件；完成鞋子页真实 `fit.recommend` 与衣服页表单/尺码结论（暂不含图片）。
3. IndexedDB 存储层、照片上传、默认照片、头部脸型表单；验证刷新后数据保留。
4. 衣服页与发型页接入 canvas 占位合成。
5. 综合搭配：物品面板、拖拽/点按图层、canvas 合成、保存配置。
6. 保存配置页列表/详情/删除；删除旧 `FitSection`、`HistorySection`；样式收尾。

## 验证

- `pnpm check`（Biome、全部类型检查、Vitest、依赖边界）。
- `pnpm --filter @freestyle/web build`。
- 手动：`pnpm dev` 后检查六个入口、照片上传刷新保留、鞋子尺码结论、衣服占位图、发型占位图、搭配拖拽与保存、保存页查看/删除、移动端布局。
- 不自动打开浏览器，由用户自行体验。

## 本轮不包含

- 后端照片上传/静态资源服务、提示词构建、真实 `ImageGenerator` 适配器。
- 发型规则引擎、照片解析（脸型/尺码表 OCR）。
- 图层旋转/缩放/撤销栈、搭配模板、历史录入表单。
