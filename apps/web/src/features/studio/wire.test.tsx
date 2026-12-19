import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deleteCustomScene,
  estimateLook,
  generateLook,
  type LookInput,
  listScenePresets,
  parseGarmentImages,
  saveCustomScene,
} from "../../api";
import { createTranslator, I18nProvider } from "../../lib/i18n";
import { formatEstimateBadgeText } from "../../lib/preview";
import { fromGarmentImages, GarmentImport, importRoute } from "../apparel/GarmentImport";
import { lookRoute, resolvedLookAnchor, singleStage } from "./look";
import { readBackdrop } from "./StudioBottomDock";
import { StudioScenes } from "./StudioScenes";
import { DEFAULT_POSE, DEFAULT_STUDIO_SCENE_PRESETS, POSE_PRESETS } from "./types";

afterEach(() => {
  vi.unstubAllGlobals();
});
function responses(...values: unknown[]) {
  const requests: { url: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json(values.shift());
  });
  return requests;
}

describe("双试衣间接线", () => {
  it("默认使用海岸，兼容原影棚偏好，并安全回退不可用的背景", () => {
    const getItem = vi.fn();
    vi.stubGlobal("localStorage", { getItem });
    expect(readBackdrop()).toBe("coast");
    expect(getItem).toHaveBeenCalledWith("studio.vell.backdrop");
    for (const id of ["coast", "alpine", "paris", "tokyo", "jiangnan", "loft", "ink", "suite"]) {
      getItem.mockReturnValue(id);
      expect(readBackdrop()).toBe(id);
    }
    getItem.mockReturnValue("missing");
    expect(readBackdrop()).toBe("coast");
    getItem.mockImplementation(() => {
      throw new Error("unavailable");
    });
    expect(readBackdrop()).toBe("coast");
  });

  it("自然抓拍默认，六个内置场景与可删自定义、只读文件场景并列", () => {
    expect(DEFAULT_POSE).toBe("natural_candid");
    expect(POSE_PRESETS[0]?.id).toBe(DEFAULT_POSE);
    expect(POSE_PRESETS).toHaveLength(6);
    expect(DEFAULT_STUDIO_SCENE_PRESETS).toHaveLength(6);
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="zh-CN">
        <StudioScenes
          controls={{
            mode: "auto_pipeline",
            freestyle: false,
            setFreestyle: vi.fn(),
            busy: false,
            chaining: true,
            canGenerate: true,
            setMode: vi.fn(),
            selected: "custom_a",
            select: vi.fn(),
            replace: vi.fn(),
            presets: [
              ...DEFAULT_STUDIO_SCENE_PRESETS,
              {
                source: "folder",
                id: "x",
                name: "书房",
                nameEn: "Study",
                tags: ["系列:日常空间/Everyday", "室内"],
              },
              { source: "custom", id: "custom_a", name: "花园" },
            ],
          }}
        />
      </I18nProvider>,
    );
    expect(html).toContain("带上当前单品（自动串联）");
    expect(html).toContain("仅拍原图");
    expect(html).toContain("删除 花园");
    expect(html).not.toContain("删除 书房");
    expect(html.indexOf("花园")).toBeLessThan(html.indexOf("书房"));
    expect(html).toContain("+ 自定义");
    expect(html).toContain("日常空间");
    expect(html).toContain("搜索地点或氛围");
    expect(html).toContain("全部 (8)");
    expect(html).toContain("AI 自由发挥");
  });
  it("自定义场景使用 promptText，保存、刷新、删除使用后端字段", async () => {
    const scene = { name: "泳池", promptText: "屋顶泳池" };
    const saved = { ...scene, id: "custom_pool", source: "custom" };
    const requests = responses(saved, { presets: [saved] }, { deleted: true });
    const result = await saveCustomScene(scene);
    expect((await listScenePresets()).presets).toContainEqual(saved);
    await deleteCustomScene(result.id);
    expect(requests).toEqual([
      { url: "/api/capabilities/preview.saveCustomScene", body: scene },
      { url: "/api/capabilities/preview.listScenePresets", body: {} },
      { url: "/api/capabilities/preview.deleteCustomScene", body: { id: saved.id } },
    ]);
  });
  it("新单品先串联，二阶段切景复用，变更尺码或仅拍原图时不复用", () => {
    expect(lookRoute("auto_pipeline", undefined, "M", true)).toBe("chain_stage1_then_stage2");
    const input: LookInput = {
      mode: "auto_pipeline",
      stage1: singleStage({
        scene: "apparel",
        subjectAssetId: "s",
        referenceAssetIds: ["g"],
        candidateCount: 2,
        abMode: "compare_spec",
        visualGuideMode: "client_composite",
        visualGuideAssetId: "guide",
      }),
    };
    expect(input.stage1).toMatchObject({ candidateCount: 1, visualGuideAssetId: "guide" });
    expect(input.stage1).not.toHaveProperty("abMode");
    const candidate = {
      assetId: "a",
      url: "/a",
      variantIndex: 0,
      label: "A",
      mime: "image/png",
      cached: false,
    } as const;
    const anchor = resolvedLookAnchor(input, candidate, "M");
    expect(lookRoute("auto_pipeline", anchor, "M", true)).toBe("reuse_anchor_stage2_only");
    expect(lookRoute("auto_pipeline", anchor, "L", true)).toBe("chain_stage1_then_stage2");
    expect(lookRoute("subject_only", anchor, "M", true)).toBe("subject_only_stage2");
    expect(resolvedLookAnchor({ ...input, mode: "subject_only" }, candidate, "M")).toBeUndefined();
  });
  it("合并预估不依赖 resolution，确认只签发一次 generateLook", async () => {
    const requests = responses(
      { configured: true, cacheHit: false, estimatedCostUsd: { min: 0.1, max: 0.2 } },
      { token: "once" },
      {
        status: "succeeded",
        resolvedAnchor: { assetId: "a" },
        result: { status: "succeeded", assetId: "pose" },
      },
    );
    const input: LookInput = {
      originalSubjectAssetId: "s",
      mode: "auto_pipeline",
      stage1: { scene: "apparel" },
      posePreset: DEFAULT_POSE,
    };
    const estimate = await estimateLook(input);
    const confirmMessage = formatEstimateBadgeText(estimate);
    expect(confirmMessage).toContain("0.200");
    vi.stubGlobal("window", { confirm: () => false });
    await expect(generateLook(input, { confirmMessage })).rejects.toThrow("已取消衍生");
    expect(requests).toHaveLength(1);
    vi.stubGlobal("window", { confirm: () => true });
    const output = await generateLook(input, { confirmMessage });
    expect(output.resolvedAnchor?.assetId).toBe("a");
    expect(requests).toEqual([
      { url: "/api/capabilities/preview.estimateLook", body: input },
      { url: "/api/confirmations", body: { capabilityId: "preview.generateLook" } },
      { url: "/api/capabilities/preview.generateLook", body: { ...input, confirmToken: "once" } },
    ]);
  });
});

describe("截图接管", () => {
  it("登录墙和部分解析均展开双图粘贴入口", () => {
    const blocked = importRoute({
      status: "fallback_required",
      url: "https://item.taobao.com",
      sourceMode: "fallback",
      parseStatus: "blocked_needs_fallback",
      blockReason: "login_wall",
      missingFields: [],
    });
    expect(blocked.tab).toBe("image");
    expect(createTranslator("en-US")(blocked.hint)).toContain("Sign-in");
    const partial = importRoute({
      status: "partial",
      url: "https://jd.com",
      sourceMode: "html_rules",
      parseStatus: "partial",
      blockReason: "no_size_chart",
      missingFields: [],
      item: { category: "apparel", imageUrl: "https://jd.com/x.jpg", sizeChart: [] },
    });
    expect(partial).toMatchObject({ tab: "image", target: "chart" });
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="zh-CN">
        <GarmentImport
          target={partial.target}
          change={vi.fn()}
          select={vi.fn()}
          onError={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(html).toContain("Ctrl+V");
    expect(html).toContain("商品图");
    expect(html).toContain("尺码表");
    expect(html.match(/type="file"/g)).toHaveLength(2);
  });
  it("手动回填保持上传标识，肩宽映射至编辑器字段", async () => {
    const requests = responses({ ocrStatus: "vlm_unconfigured", fallbackAction: "manual_fill" });
    const input = { garmentAssetId: "g", sizeChartAssetId: "c" };
    expect((await parseGarmentImages(input)).ocrStatus).toBe("vlm_unconfigured");
    expect(requests[0]).toEqual({ url: "/api/capabilities/item.parseGarmentImages", body: input });
    expect(
      fromGarmentImages({ ocrStatus: "parsed", sizeRows: [{ size: "L", shoulderCm: 48 }] })
        .sizeChart,
    ).toEqual([{ label: "L", measurements: { shoulderWidthCm: 48 } }]);
  });
});
