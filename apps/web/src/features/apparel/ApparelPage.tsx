import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type AdviseFitOutput,
  adviseItemFit,
  callCapability,
  estimatePreview,
  type FitAdvice,
  type FitStyle,
  type GarmentSizeSource,
  type GarmentSpecPayload,
  generatePreview,
  getPreviewStatus,
  type HistoryView,
  type MirrorPreviewStatus,
  messageOf,
  type ParsedUpperItem,
  type PreviewEstimate,
  type PreviewProportionPayload,
  type ProfileView,
  type PurchaseRecord,
  parseItemImage,
  parseItemUrl,
  type ReferenceRoleEntry,
  upsertWardrobeItem,
} from "../../api";
import { FitAdviceView } from "../../components/FitAdviceView";
import { PhotoUpload } from "../../components/PhotoUpload";
import {
  type GarmentOverlayBox,
  type MirrorBodyMetrics,
  ProportionMirrorCanvas,
} from "../../components/ProportionMirrorCanvas";
import {
  APPAREL_CHART_FIELDS,
  emptySizeRow,
  parseSizeChartRows,
  SizeChartEditor,
  type SizeChartRowInput,
} from "../../components/SizeChartEditor";
import { composePairPreview } from "../../lib/composeImage";
import {
  DEFAULT_FULL_BODY_KEY,
  DEFAULT_PORTRAIT_KEY,
  getSetting,
  savePhoto,
} from "../../lib/photoStore";
import {
  formatConfirmEstimateMessage,
  formatEstimateBadgeText,
  formatPreviewFailureMessage,
  saveGeneratedImage,
  uploadPhotoAsset,
} from "../../lib/preview";
import type { GarmentMetricsInput, ProportionResult } from "../../lib/proportion";
import { usePhotoUrl } from "../../lib/useObjectUrl";

const FIELD_LABELS: Record<string, string> = {
  title: "商品名称",
  brand: "品牌",
  garmentLengthCm: "衣长",
  garmentChestCm: "胸围",
  garmentShoulderCm: "肩宽",
  sleeveLengthCm: "袖长",
  fitStyle: "版型",
  fabric: "面料",
  sizeChart: "尺码表",
};

const VERDICT_LABEL: Record<AdviseFitOutput["verdict"], string> = {
  recommended: "推荐入手",
  caution: "谨慎选择",
  not_recommended: "暂不建议",
};

function positiveOr(raw: string, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function validHttpUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function formatCacheTelemetryLabel(llmAdvice: AdviseFitOutput): string | undefined {
  const telemetry = llmAdvice.cacheTelemetry;
  const cachedTokens = telemetry?.cachedPromptTokens ?? 0;
  if (!telemetry || cachedTokens <= 0) {
    return undefined;
  }
  if (telemetry.cacheHitRate !== undefined && Number.isFinite(telemetry.cacheHitRate)) {
    const pct = telemetry.cacheHitRate <= 1 ? telemetry.cacheHitRate * 100 : telemetry.cacheHitRate;
    return `前缀缓存命中 ${Math.round(pct)}%`;
  }
  if (telemetry.promptTokens && telemetry.promptTokens > 0) {
    return `前缀缓存命中 ${Math.round((cachedTokens / telemetry.promptTokens) * 100)}%`;
  }
  return `前缀缓存命中 ${cachedTokens} tokens`;
}

interface NaturalSize {
  readonly width: number;
  readonly height: number;
}

interface GeneratedResultEntry {
  readonly id: string;
  readonly createdAt: string;
  readonly label: string;
  readonly portraitId?: string;
  readonly photoSize?: NaturalSize;
  readonly proportion?: PreviewProportionPayload;
  readonly isPlaceholder?: boolean;
}

interface ContainBoxPercent {
  readonly leftPct: number;
  readonly topPct: number;
  readonly widthPct: number;
  readonly heightPct: number;
}

function computeContainBox(
  container: NaturalSize | undefined,
  image: NaturalSize | undefined,
): ContainBoxPercent {
  if (
    !container ||
    !image ||
    container.width <= 0 ||
    container.height <= 0 ||
    image.width <= 0 ||
    image.height <= 0
  ) {
    return { leftPct: 0, topPct: 0, widthPct: 100, heightPct: 100 };
  }
  const containerAspect = container.width / container.height;
  const imageAspect = image.width / image.height;
  if (Math.abs(imageAspect - containerAspect) / containerAspect < 0.005) {
    return { leftPct: 0, topPct: 0, widthPct: 100, heightPct: 100 };
  }
  if (imageAspect < containerAspect) {
    const widthPct = (imageAspect / containerAspect) * 100;
    return { leftPct: (100 - widthPct) / 2, topPct: 0, widthPct, heightPct: 100 };
  }
  const heightPct = (containerAspect / imageAspect) * 100;
  return { leftPct: 0, topPct: (100 - heightPct) / 2, widthPct: 100, heightPct };
}

function ContainGuidedFrame(props: {
  readonly url?: string;
  readonly alt: string;
  readonly aspectStyle: { readonly aspectRatio: string };
  readonly proportion?: PreviewProportionPayload;
  readonly showGuides: boolean;
  readonly isPlaceholder?: boolean;
  readonly onNaturalSize?: (size: NaturalSize) => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [containerSize, setContainerSize] = useState<NaturalSize>();
  const [naturalInfo, setNaturalInfo] = useState<{
    readonly src: string;
    readonly size: NaturalSize;
  }>();
  const { onNaturalSize } = props;

  const naturalSize =
    naturalInfo && props.url && naturalInfo.src === props.url ? naturalInfo.size : undefined;

  useEffect(() => {
    const el = stageRef.current;
    if (!el) {
      return;
    }
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setContainerSize({ width: el.clientWidth, height: el.clientHeight });
      }
    };
    update();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const box = computeContainBox(containerSize, naturalSize);
  const prop = props.proportion;
  const canRenderGuides =
    props.showGuides &&
    !props.isPlaceholder &&
    Boolean(prop) &&
    Boolean(props.url) &&
    Boolean(naturalSize);
  const waistInFrame = prop ? prop.estimatedWaistY >= 0 && prop.estimatedWaistY <= 1 : false;
  const hemInFrame = prop ? prop.anchor.bottomY >= 0 && prop.anchor.bottomY <= 1 : false;

  return (
    <div ref={stageRef} className="preview-frame preview-frame-stage" style={props.aspectStyle}>
      {props.url ? (
        <img
          src={props.url}
          alt={props.alt}
          onLoad={(event) => {
            const target = event.currentTarget;
            if (target.naturalWidth > 0 && target.naturalHeight > 0 && props.url) {
              const size = { width: target.naturalWidth, height: target.naturalHeight };
              setNaturalInfo({ src: props.url, size });
              onNaturalSize?.(size);
            }
          }}
        />
      ) : (
        <span className="photo-placeholder">加载中…</span>
      )}
      {canRenderGuides && prop && (waistInFrame || hemInFrame) && (
        <div
          className="result-contain-overlay"
          style={{
            left: `${box.leftPct}%`,
            top: `${box.topPct}%`,
            width: `${box.widthPct}%`,
            height: `${box.heightPct}%`,
          }}
        >
          {waistInFrame && (
            <div
              className="result-guide-line waist"
              style={{ top: `${prop.estimatedWaistY * 100}%` }}
            >
              <span className="result-guide-tag">腰线</span>
            </div>
          )}
          {hemInFrame && (
            <div className="result-guide-line hem" style={{ top: `${prop.anchor.bottomY * 100}%` }}>
              <span className="result-guide-tag">目标衣摆</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ResultThumbnail(props: {
  readonly entry: GeneratedResultEntry;
  readonly active: boolean;
  readonly onSelect: () => void;
}) {
  const url = usePhotoUrl(props.entry.id);
  return (
    <button
      type="button"
      className={props.active ? "result-thumb-btn active" : "result-thumb-btn"}
      onClick={props.onSelect}
      title={`${props.entry.label}（${props.entry.createdAt}）`}
    >
      {url ? <img src={url} alt={props.entry.label} /> : <span>…</span>}
      <span>{props.entry.label}</span>
    </button>
  );
}

function GeneratedPreviewInspector(props: {
  readonly result: GeneratedResultEntry;
  readonly showGuides: boolean;
  readonly compareOriginal: boolean;
}) {
  const originalUrl = usePhotoUrl(props.result.portraitId);
  const generatedUrl = usePhotoUrl(props.result.id);
  const [originalNatural, setOriginalNatural] = useState<NaturalSize>();
  const [generatedNatural, setGeneratedNatural] = useState<NaturalSize>();

  const aspectStyle = {
    aspectRatio: props.result.photoSize
      ? `${props.result.photoSize.width} / ${props.result.photoSize.height}`
      : "3 / 4",
  };

  const aspectDrift = useMemo(() => {
    const base = originalNatural ?? props.result.photoSize;
    if (!base || !generatedNatural) {
      return undefined;
    }
    const baseRatio = base.width / base.height;
    const genRatio = generatedNatural.width / generatedNatural.height;
    if (Math.abs(baseRatio - genRatio) / baseRatio <= 0.04) {
      return undefined;
    }
    return { base, gen: generatedNatural };
  }, [originalNatural, generatedNatural, props.result.photoSize]);

  const outOfFrameHem =
    props.result.proportion !== undefined &&
    (props.result.proportion.anchor.bottomY > 1 || props.result.proportion.anchor.topY < 0);

  return (
    <>
      {props.compareOriginal && props.result.portraitId ? (
        <div className="preview-compare-grid">
          <figure className="preview-compare-col">
            <figcaption className="preview-compare-caption">本人原图</figcaption>
            <ContainGuidedFrame
              url={originalUrl}
              alt="本人原图"
              aspectStyle={aspectStyle}
              proportion={props.result.proportion}
              showGuides={props.showGuides}
              isPlaceholder={props.result.isPlaceholder}
              onNaturalSize={setOriginalNatural}
            />
          </figure>
          <figure className="preview-compare-col">
            <figcaption className="preview-compare-caption">试穿成图</figcaption>
            <ContainGuidedFrame
              url={generatedUrl}
              alt="衣服合身示意"
              aspectStyle={aspectStyle}
              proportion={props.result.proportion}
              showGuides={props.showGuides}
              isPlaceholder={props.result.isPlaceholder}
              onNaturalSize={setGeneratedNatural}
            />
          </figure>
        </div>
      ) : (
        <ContainGuidedFrame
          url={generatedUrl}
          alt="衣服合身示意"
          aspectStyle={aspectStyle}
          proportion={props.result.proportion}
          showGuides={props.showGuides}
          isPlaceholder={props.result.isPlaceholder}
          onNaturalSize={setGeneratedNatural}
        />
      )}
      {props.result.proportion && (
        <p className="hint result-snapshot-note">
          快照标定：
          {props.result.proportion.garmentLengthCm !== undefined
            ? `衣长 ${props.result.proportion.garmentLengthCm}cm · `
            : ""}
          {props.result.proportion.hemPlacementDescription}
        </p>
      )}
      {props.result.isPlaceholder && (
        <p className="hint result-snapshot-note">
          当前为本地占位示意图（未配置生图模型），不绘制物理落点参照线。
        </p>
      )}
      {props.showGuides && !props.result.isPlaceholder && outOfFrameHem && (
        <p className="hint result-snapshot-note">
          提示：目标衣摆落点超出当前画幅边界，已避免压边绘制。
        </p>
      )}
      {props.showGuides && !props.result.isPlaceholder && aspectDrift && (
        <p className="hint result-snapshot-note">
          画幅比例变化，落点线仅供参考（原图 {aspectDrift.base.width}×{aspectDrift.base.height} →
          成图 {aspectDrift.gen.width}×{aspectDrift.gen.height}）。
        </p>
      )}
    </>
  );
}

export function ApparelPage() {
  const [title, setTitle] = useState("");
  const [brand, setBrand] = useState("");
  const [fitStyle, setFitStyle] = useState<FitStyle | "">("");
  const [fabric, setFabric] = useState("");
  const [rows, setRows] = useState<SizeChartRowInput[]>([emptySizeRow()]);
  const [portraitId, setPortraitId] = useState<string>();
  const [sizePhotoId, setSizePhotoId] = useState<string>();
  const [garmentRefRole, setGarmentRefRole] = useState<"garment" | "size_chart">("garment");
  const [purchases, setPurchases] = useState<PurchaseRecord[]>([]);
  const [purchaseId, setPurchaseId] = useState("");
  const [selectedSizeLabel, setSelectedSizeLabel] = useState("");
  const [manualSizeEdited, setManualSizeEdited] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<MirrorPreviewStatus>();
  const [estimate, setEstimate] = useState<PreviewEstimate>();
  const [generatedResults, setGeneratedResults] = useState<GeneratedResultEntry[]>([]);
  const [activeGeneratedId, setActiveGeneratedId] = useState<string>();
  const [advice, setAdvice] = useState<FitAdvice | null>(null);
  const [llmAdvice, setLlmAdvice] = useState<AdviseFitOutput | null>(null);
  const [status, setStatus] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [estimating, setEstimating] = useState(false);
  const [advising, setAdvising] = useState(false);
  const [savingWardrobe, setSavingWardrobe] = useState(false);
  const [bodyMetrics, setBodyMetrics] = useState<MirrorBodyMetrics>();
  const [hasBody, setHasBody] = useState<boolean | null>(null);

  const [importTab, setImportTab] = useState<"url" | "image">("url");
  const [sourceUrl, setSourceUrl] = useState("");
  const [parseHints, setParseHints] = useState("");
  const [parsing, setParsing] = useState(false);
  const [importHint, setImportHint] = useState("");
  const [fallbackHighlight, setFallbackHighlight] = useState(false);
  const [missingFields, setMissingFields] = useState<readonly string[]>([]);
  const [chartOpen, setChartOpen] = useState(false);

  const [garmentLengthText, setGarmentLengthText] = useState("64");
  const [garmentShoulderText, setGarmentShoulderText] = useState("44");
  const [garmentChestText, setGarmentChestText] = useState("104");
  const [sleeveLengthText, setSleeveLengthText] = useState("");

  const [lockProportion, setLockProportion] = useState(true);
  const [forceRefresh, setForceRefresh] = useState(false);
  const [showResultGuides, setShowResultGuides] = useState(false);
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [proportion, setProportion] = useState<ProportionResult>();
  const [effectiveHeightCm, setEffectiveHeightCm] = useState<number>();
  const [photoSize, setPhotoSize] = useState<{ readonly width: number; readonly height: number }>();
  const [garmentOverlay, setGarmentOverlay] = useState<GarmentOverlayBox>({
    label: "目标上衣",
    centerX: 0.5,
    topY: 0.22,
    widthRatio: 0.36,
    heightRatio: 0.34,
  });

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      getSetting(DEFAULT_FULL_BODY_KEY).catch(() => undefined),
      getSetting(DEFAULT_PORTRAIT_KEY).catch(() => undefined),
    ]).then(([fullBody, portrait]) => {
      if (!cancelled) {
        const preferred = fullBody ?? portrait;
        if (preferred) {
          setPortraitId((current) => current ?? preferred);
        }
      }
    });
    callCapability<ProfileView>("profile.get", { domains: ["body"] })
      .then((profile) => {
        if (!cancelled) {
          setHasBody(Boolean(profile.body));
          setBodyMetrics(profile.body);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasBody(null);
        }
      });
    callCapability<HistoryView>("history.list", { category: "apparel" })
      .then((history) => {
        if (!cancelled) {
          setPurchases(history.purchases);
        }
      })
      .catch(() => undefined);
    getPreviewStatus()
      .then((value) => {
        if (!cancelled) {
          setPreviewStatus(value);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const parsedSizeRows = useMemo(() => parseSizeChartRows(rows, APPAREL_CHART_FIELDS), [rows]);

  const sizeResolution = useMemo<{
    readonly metrics: GarmentMetricsInput;
    readonly sizeSource: GarmentSizeSource;
    readonly selectedSize?: string;
  }>(() => {
    const targetLabel = selectedSizeLabel.trim().toLowerCase();
    const matchedChartRow = targetLabel
      ? parsedSizeRows.find((row) => row.label.trim().toLowerCase() === targetLabel)
      : undefined;
    const firstChartRow = parsedSizeRows[0];

    const manualSleeveRaw = Number(sleeveLengthText);
    const manualSleeve =
      Number.isFinite(manualSleeveRaw) && manualSleeveRaw > 0 ? manualSleeveRaw : undefined;
    const manualMetrics: GarmentMetricsInput = {
      garmentLengthCm: positiveOr(garmentLengthText, 64),
      garmentShoulderCm: positiveOr(garmentShoulderText, 44),
      garmentChestCm: positiveOr(garmentChestText, 104),
      sleeveLengthCm: manualSleeve,
    };

    const pickRowMetrics = (row: (typeof parsedSizeRows)[number]): GarmentMetricsInput => {
      const m = row.measurements;
      const len = m.lengthCm ?? m.garmentLengthCm;
      return {
        garmentLengthCm: len && len > 0 ? len : manualMetrics.garmentLengthCm,
        garmentShoulderCm:
          m.shoulderWidthCm && m.shoulderWidthCm > 0
            ? m.shoulderWidthCm
            : manualMetrics.garmentShoulderCm,
        garmentChestCm: m.chestCm && m.chestCm > 0 ? m.chestCm : manualMetrics.garmentChestCm,
        sleeveLengthCm:
          m.sleeveLengthCm && m.sleeveLengthCm > 0
            ? m.sleeveLengthCm
            : manualMetrics.sleeveLengthCm,
      };
    };

    // 统一优先级：用户手填显式数值 > 匹配选中尺码行 > 首行尺码兜底
    if (manualSizeEdited) {
      return {
        metrics: manualMetrics,
        sizeSource: "manual",
        selectedSize: selectedSizeLabel.trim() || undefined,
      };
    }
    if (matchedChartRow) {
      return {
        metrics: pickRowMetrics(matchedChartRow),
        sizeSource: "selected_row",
        selectedSize: matchedChartRow.label.trim() || undefined,
      };
    }
    if (firstChartRow) {
      return {
        metrics: pickRowMetrics(firstChartRow),
        sizeSource: "first_row",
        selectedSize: selectedSizeLabel.trim() || firstChartRow.label.trim() || undefined,
      };
    }
    return {
      metrics: manualMetrics,
      sizeSource: "manual",
      selectedSize: selectedSizeLabel.trim() || undefined,
    };
  }, [
    parsedSizeRows,
    selectedSizeLabel,
    manualSizeEdited,
    garmentLengthText,
    garmentShoulderText,
    garmentChestText,
    sleeveLengthText,
  ]);

  const garmentMetrics = sizeResolution.metrics;

  const activeOverlay = useMemo<GarmentOverlayBox>(() => {
    const label = title.trim() || "目标上衣";
    const overlayPhotoId = garmentRefRole === "garment" ? sizePhotoId : undefined;
    if (lockProportion && proportion) {
      return {
        ...garmentOverlay,
        photoId: overlayPhotoId,
        label,
        widthRatio: proportion.overlayWidthRatio,
        heightRatio: proportion.overlayHeightRatio,
      };
    }
    return {
      ...garmentOverlay,
      photoId: overlayPhotoId,
      label,
    };
  }, [garmentOverlay, lockProportion, proportion, sizePhotoId, garmentRefRole, title]);

  const handleProportionState = useCallback(
    (state: {
      readonly proportion?: ProportionResult;
      readonly photoSize?: { readonly width: number; readonly height: number };
      readonly effectiveHeightCm?: number;
    }) => {
      setProportion(state.proportion);
      setPhotoSize(state.photoSize);
      setEffectiveHeightCm(state.effectiveHeightCm);
      setEstimate(undefined);
      if (state.proportion) {
        const nextProportion = state.proportion;
        setGarmentOverlay((previous) => ({
          ...previous,
          centerX: previous.centerX === 0.5 ? nextProportion.anchor.centerX : previous.centerX,
          topY: previous.topY === 0.22 ? nextProportion.anchor.topY : previous.topY,
          widthRatio: nextProportion.overlayWidthRatio,
          heightRatio: nextProportion.overlayHeightRatio,
        }));
      }
    },
    [],
  );

  const applyParsedItem = (item: ParsedUpperItem) => {
    if (item.title) {
      setTitle(item.title);
    }
    if (item.brand) {
      setBrand(item.brand);
    }
    if (item.fitStyle) {
      setFitStyle(item.fitStyle);
    }
    if (item.fabric) {
      setFabric(item.fabric);
    }
    if (item.garmentLengthCm !== undefined) {
      setGarmentLengthText(String(item.garmentLengthCm));
    }
    if (item.garmentShoulderCm !== undefined) {
      setGarmentShoulderText(String(item.garmentShoulderCm));
    }
    if (item.garmentChestCm !== undefined) {
      setGarmentChestText(String(item.garmentChestCm));
    }
    if (item.sleeveLengthCm !== undefined) {
      setSleeveLengthText(String(item.sleeveLengthCm));
    }
    if (item.sizeChart.length > 0) {
      setRows(
        item.sizeChart.map((row) => {
          const values: Record<string, string> = {};
          for (const [key, value] of Object.entries(row.measurements)) {
            const targetKey = key === "garmentLengthCm" ? "lengthCm" : key;
            values[targetKey] = String(value);
          }
          return { id: crypto.randomUUID(), label: row.label, values };
        }),
      );
      setManualSizeEdited(false);
      setChartOpen(true);
      const firstRow = item.sizeChart[0];
      if (firstRow?.label && !selectedSizeLabel.trim()) {
        setSelectedSizeLabel(firstRow.label);
      }
      const firstMeasurements = firstRow?.measurements;
      if (firstMeasurements) {
        const len = firstMeasurements.lengthCm ?? firstMeasurements.garmentLengthCm;
        if (len && item.garmentLengthCm === undefined) {
          setGarmentLengthText(String(len));
        }
        if (firstMeasurements.shoulderWidthCm && item.garmentShoulderCm === undefined) {
          setGarmentShoulderText(String(firstMeasurements.shoulderWidthCm));
        }
        if (firstMeasurements.chestCm && item.garmentChestCm === undefined) {
          setGarmentChestText(String(firstMeasurements.chestCm));
        }
        if (firstMeasurements.sleeveLengthCm && item.sleeveLengthCm === undefined) {
          setSleeveLengthText(String(firstMeasurements.sleeveLengthCm));
        }
      }
    }
    setEstimate(undefined);
  };

  const handleParseUrl = async () => {
    const trimmed = sourceUrl.trim();
    if (!trimmed) {
      setStatus("请先输入商品链接");
      return;
    }
    setParsing(true);
    setStatus("");
    setImportHint("");
    setFallbackHighlight(false);
    setMissingFields([]);
    try {
      const result = await parseItemUrl({ url: trimmed });
      if (result.item) {
        applyParsedItem(result.item);
      }
      setMissingFields(result.missingFields);
      if (result.status === "fallback_required") {
        setFallbackHighlight(true);
        setImportHint(
          result.fallbackHint ?? "目标页面受限或无法直抓，请上传尺码表/商品截图或手动微调。",
        );
      } else if (result.status === "partial") {
        setImportHint(
          result.fallbackHint ?? "已提取基础信息，请上传尺码表截图或手动补全缺失尺寸。",
        );
      } else {
        setImportHint(
          result.sourceMode === "llm_enhanced"
            ? "已智能解析链接并回填尺码参数。"
            : "已按网页规则提取商品参数，请核对微调。",
        );
      }
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setParsing(false);
    }
  };

  const handleParseImage = async () => {
    if (!sizePhotoId) {
      setStatus("请先选择衣服或尺码表截图");
      return;
    }
    setParsing(true);
    setStatus("");
    setImportHint("");
    setFallbackHighlight(false);
    setMissingFields([]);
    try {
      const assetId = await uploadPhotoAsset(sizePhotoId);
      if (!assetId) {
        throw new Error("截图读取失败");
      }
      const result = await parseItemImage({
        assetId,
        hints: parseHints.trim() || undefined,
      });
      if (result.item) {
        applyParsedItem(result.item);
      }
      setMissingFields(result.missingFields);
      if (result.status === "fallback_required" || result.status === "failed") {
        setImportHint(
          result.fallbackHint ?? result.message ?? "未能识别有效尺码，请手动微调录入。",
        );
      } else {
        setImportHint(
          result.status === "partial"
            ? (result.fallbackHint ?? "已回填部分尺寸，请核对下方缺失项。")
            : `已识别尺码参数（置信度 ${Math.round(result.confidence * 100)}%），该图片已同步作为试穿参考图。`,
        );
      }
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setParsing(false);
    }
  };

  const selectedPurchase = purchases.find((purchase) => purchase.id === purchaseId);

  const applySizeRow = (label: string) => {
    setSelectedSizeLabel(label);
    setManualSizeEdited(false);
    const matched = parsedSizeRows.find(
      (row) => row.label.trim().toLowerCase() === label.trim().toLowerCase(),
    );
    if (matched) {
      const len = matched.measurements.lengthCm ?? matched.measurements.garmentLengthCm;
      if (len && len > 0) setGarmentLengthText(String(len));
      if (matched.measurements.shoulderWidthCm && matched.measurements.shoulderWidthCm > 0) {
        setGarmentShoulderText(String(matched.measurements.shoulderWidthCm));
      }
      if (matched.measurements.chestCm && matched.measurements.chestCm > 0) {
        setGarmentChestText(String(matched.measurements.chestCm));
      }
      if (matched.measurements.sleeveLengthCm && matched.measurements.sleeveLengthCm > 0) {
        setSleeveLengthText(String(matched.measurements.sleeveLengthCm));
      }
    }
    setEstimate(undefined);
  };

  const selectPurchase = (id: string) => {
    setPurchaseId(id);
    setEstimate(undefined);
    const purchase = purchases.find((record) => record.id === id);
    if (purchase) {
      setTitle(purchase.title ?? "");
      setBrand(purchase.brand ?? "");
      if (purchase.sizeLabel) {
        applySizeRow(purchase.sizeLabel);
      }
    }
  };

  const proportionPayload: PreviewProportionPayload | undefined = useMemo(() => {
    if (!proportion) {
      return undefined;
    }
    return {
      ...proportion,
      garmentLengthCm: garmentMetrics.garmentLengthCm,
      ...(garmentMetrics.sleeveLengthCm !== undefined
        ? { sleeveLengthCm: garmentMetrics.sleeveLengthCm }
        : {}),
    };
  }, [proportion, garmentMetrics.garmentLengthCm, garmentMetrics.sleeveLengthCm]);

  const handleSaveToWardrobe = async () => {
    const itemTitle = title.trim();
    if (!itemTitle) {
      setStatus("存入单品库前请先填写商品名称");
      return;
    }
    setSavingWardrobe(true);
    setStatus("");
    setNotice("");
    try {
      const assetId = sizePhotoId ? await uploadPhotoAsset(sizePhotoId) : undefined;
      const saved = await upsertWardrobeItem({
        category: "top",
        title: itemTitle,
        brand: brand.trim() || undefined,
        sourceUrl: validHttpUrl(sourceUrl),
        assetId,
        measurements: {
          lengthCm: garmentMetrics.garmentLengthCm,
          chestCm: garmentMetrics.garmentChestCm,
          shoulderWidthCm: garmentMetrics.garmentShoulderCm,
          sleeveLengthCm: garmentMetrics.sleeveLengthCm,
          sizeLabel: sizeResolution.selectedSize ?? (selectedPurchase?.sizeLabel || undefined),
          sizeChart: parsedSizeRows.length > 0 ? parsedSizeRows : undefined,
        },
        proportion: proportionPayload
          ? {
              widthRatio: proportionPayload.overlayWidthRatio,
              heightRatio: proportionPayload.overlayHeightRatio,
              anchorX: proportionPayload.anchor.centerX,
              anchorY: proportionPayload.anchor.topY,
              metrics: {
                pxPerCmY: proportionPayload.pxPerCmY,
                hemOffsetFromWaistCm: proportionPayload.hemOffsetFromWaistCm,
              },
              notes: proportionPayload.hemPlacementDescription,
            }
          : undefined,
        tags: [fitStyle, fabric.trim()].filter((tag): tag is string => Boolean(tag)),
      });
      setNotice(`已存入个人单品库：「${saved.title}」，可在综合搭配画布中直接选用。`);
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setSavingWardrobe(false);
    }
  };

  const handleAdviseFit = async () => {
    setAdvising(true);
    setStatus("");
    try {
      const result = await adviseItemFit({
        item: {
          title: title.trim() || undefined,
          brand: brand.trim() || undefined,
          category: "apparel",
          garmentLengthCm: garmentMetrics.garmentLengthCm,
          garmentChestCm: garmentMetrics.garmentChestCm,
          garmentShoulderCm: garmentMetrics.garmentShoulderCm,
          sleeveLengthCm: garmentMetrics.sleeveLengthCm,
          fitStyle: fitStyle || undefined,
          fabric: fabric.trim() || undefined,
          sizeChart: parsedSizeRows,
        },
        selectedSize: sizeResolution.selectedSize ?? (selectedPurchase?.sizeLabel || undefined),
      });
      setLlmAdvice(result);
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setAdvising(false);
    }
  };

  const prepareApparelAssets = async () => {
    if (!portraitId) {
      throw new Error("请先在左侧镜面画布选择本人照片");
    }
    const subjectAssetId = await uploadPhotoAsset(portraitId);
    if (!subjectAssetId) {
      throw new Error("本人照片读取失败");
    }
    const garmentAssetId = await uploadPhotoAsset(sizePhotoId);
    const referenceRoles: ReferenceRoleEntry[] = [
      { assetId: subjectAssetId, role: "subject", label: "本人照" },
    ];
    if (garmentAssetId) {
      referenceRoles.push({
        assetId: garmentAssetId,
        role: garmentRefRole,
        label: garmentRefRole === "size_chart" ? "尺码表截图" : title.trim() || "商品款式图",
      });
    }
    if (selectedPurchase?.sizeAssetId) {
      referenceRoles.push({
        assetId: selectedPurchase.sizeAssetId,
        role: "history_tag",
        label: selectedPurchase.sizeLabel ?? "历史尺码牌",
      });
    }
    return {
      subjectAssetId,
      referenceAssetIds: garmentAssetId ? [garmentAssetId] : [],
      referenceRoles,
    };
  };

  const buildApparelPreviewPayload = (
    uploaded: Awaited<ReturnType<typeof prepareApparelAssets>>,
  ) => {
    const garmentSpec: GarmentSpecPayload = {
      fit: fitStyle || undefined,
      fabric: fabric.trim() || undefined,
      selectedSize: sizeResolution.selectedSize,
      sizeSource: sizeResolution.sizeSource,
      garmentLengthCm: garmentMetrics.garmentLengthCm,
      garmentShoulderCm: garmentMetrics.garmentShoulderCm,
      garmentChestCm: garmentMetrics.garmentChestCm,
      sleeveLengthCm: garmentMetrics.sleeveLengthCm,
    };
    return {
      scene: "apparel" as const,
      subjectAssetId: uploaded.subjectAssetId,
      purchaseId: selectedPurchase?.id,
      referenceAssetIds: uploaded.referenceAssetIds,
      referenceRoles: uploaded.referenceRoles,
      hasCompositeBase: false,
      title: title.trim() || undefined,
      brand: brand.trim() || undefined,
      sizeLabel: sizeResolution.selectedSize,
      sizeChart: parsedSizeRows,
      effectiveHeightCm: effectiveHeightCm ?? bodyMetrics?.heightCm,
      garment: garmentSpec,
      proportion: proportionPayload,
      width: photoSize?.width,
      height: photoSize?.height,
      forceRefresh,
    };
  };

  const checkEstimate = async () => {
    if (!portraitId) {
      setStatus("请先在左侧镜面画布选择本人照片");
      return;
    }
    setEstimating(true);
    setStatus("");
    try {
      const uploaded = await prepareApparelAssets();
      const nextEstimate = await estimatePreview(buildApparelPreviewPayload(uploaded));
      setEstimate(nextEstimate);
      if (nextEstimate.error) {
        setStatus(formatPreviewFailureMessage(nextEstimate.message, nextEstimate.error));
      }
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setEstimating(false);
    }
  };

  const activeResult = useMemo(
    () =>
      generatedResults.find((item) => item.id === activeGeneratedId) ??
      generatedResults[0] ??
      undefined,
    [generatedResults, activeGeneratedId],
  );

  const recordGeneratedResult = (
    id: string,
    snapshotProportion: PreviewProportionPayload | undefined,
    isPlaceholder = false,
  ) => {
    const lengthLabel = `${garmentMetrics.garmentLengthCm}cm`;
    const entry: GeneratedResultEntry = {
      id,
      createdAt: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      label: title.trim() ? `${title.trim()} · ${lengthLabel}` : `衣长 ${lengthLabel}`,
      portraitId,
      photoSize,
      proportion: snapshotProportion,
      isPlaceholder,
    };
    setGeneratedResults((previous) => [entry, ...previous].slice(0, 12));
    setActiveGeneratedId(id);
  };

  const composePlaceholder = async () => {
    const blob = await composePairPreview({
      title: "衣服合身示意",
      note: proportion?.hemPlacementDescription ?? "示意图（占位）：真实试穿合成待后端接入",
      backgroundPhotoId: portraitId,
      insetPhotoId: sizePhotoId,
      insetLabel: "衣服参考",
    });
    const savedId = await savePhoto(blob, "generated");
    recordGeneratedResult(savedId, proportionPayload, true);
  };

  const generate = async () => {
    if (!portraitId) {
      setStatus("请先在左侧镜面画布选择本人照片");
      return;
    }
    if (!sizePhotoId && !selectedPurchase?.sizeAssetId) {
      setStatus("请先选择衣服图片或购买记录");
      return;
    }

    const sizeRows = parsedSizeRows;
    setPending(true);
    setStatus("");
    setNotice("");
    try {
      let generated = false;

      if (previewStatus?.configured) {
        const uploaded = await prepareApparelAssets();
        const basePayload = buildApparelPreviewPayload(uploaded);

        const preflight = await estimatePreview(basePayload);
        setEstimate(preflight);
        if (preflight.error) {
          setStatus(formatPreviewFailureMessage(preflight.message, preflight.error));
          return;
        }

        const confirmMessage = formatConfirmEstimateMessage(
          preflight,
          forceRefresh,
          1 + uploaded.referenceAssetIds.length,
        );

        const result = await generatePreview(basePayload, { confirmMessage });

        if (result.status === "succeeded") {
          const savedId = await saveGeneratedImage(result.url);
          recordGeneratedResult(savedId, basePayload.proportion, false);
          setNotice(
            result.cached
              ? `已免费复用本地缓存（${result.label ?? result.provider}）`
              : `已由 ${result.label ?? result.provider} 按物理比例生成`,
          );
          generated = true;
        } else if (result.status === "failed") {
          setStatus(`真实合成失败：${formatPreviewFailureMessage(result.message, result.error)}`);
        } else {
          setNotice("未配置生图服务，已生成本地占位。");
        }
      } else if (previewStatus) {
        setNotice("未配置生图服务，已生成本地占位。");
      }

      if (!generated && previewStatus?.configured !== true) {
        await composePlaceholder();
      }

      if (sizeRows.length > 0) {
        const offer = {
          kind: "product",
          id: `local-${Date.now()}`,
          category: "apparel",
          title: title.trim() || "本地商品",
          brand: brand.trim() || undefined,
          sizeChart: { unit: "cm", rows: sizeRows },
          images: [],
          attributes: {},
        };
        const result = await callCapability<FitAdvice>("fit.recommend", {
          category: "apparel",
          offer,
        });
        setAdvice(result);
      } else {
        setAdvice(null);
      }
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setPending(false);
    }
  };

  const estimateSummary = formatEstimateBadgeText(estimate, previewStatus);

  return (
    <section className="section workbench-page">
      <div className="workbench-head">
        <div>
          <h2>衣服评估 · 线上镜子</h2>
          {hasBody === false && (
            <p className="hint">
              未检测到身体档案，可直接在左图下方填临时身高，或前往{" "}
              <a className="text-link" href="#/profile">
                个人中心
              </a>{" "}
              完善身高围度。
            </p>
          )}
        </div>
      </div>

      <div className="workbench-2col">
        <div className="workbench-left">
          <div className="panel-card mirror-card">
            <div className="panel-card-head">
              <h3>线上镜子主画布</h3>
              <span className="hint">点击选图 · 标定比例 · 拖拽定衣摆</span>
            </div>
            <ProportionMirrorCanvas
              photoId={portraitId}
              onPhotoChange={setPortraitId}
              photoLabel="本人照片"
              emptyText="点击选择本人照片，开启线上镜子与比例标定"
              bodyMetrics={bodyMetrics}
              garmentMetrics={garmentMetrics}
              lockProportion={lockProportion}
              onLockProportionChange={setLockProportion}
              garmentOverlay={activeOverlay}
              onGarmentOverlayChange={(next) => {
                setGarmentOverlay(next);
                setEstimate(undefined);
              }}
              onProportionState={handleProportionState}
            />
          </div>

          {activeResult && (
            <div className="panel-card">
              <div className="panel-card-head">
                <h3>试穿效果</h3>
                <div className="result-toolbar">
                  <label className="mirror-toggle">
                    <input
                      type="checkbox"
                      checked={showResultGuides}
                      disabled={!activeResult.proportion || Boolean(activeResult.isPlaceholder)}
                      onChange={(event) => setShowResultGuides(event.target.checked)}
                    />
                    <span>显示物理落点线</span>
                  </label>
                  <label className="mirror-toggle">
                    <input
                      type="checkbox"
                      checked={compareOriginal}
                      disabled={!activeResult.portraitId}
                      onChange={(event) => setCompareOriginal(event.target.checked)}
                    />
                    <span>对比原图</span>
                  </label>
                </div>
              </div>
              {generatedResults.length > 1 && (
                <div className="result-thumbs">
                  {generatedResults.map((entry) => (
                    <ResultThumbnail
                      key={entry.id}
                      entry={entry}
                      active={entry.id === activeResult.id}
                      onSelect={() => setActiveGeneratedId(entry.id)}
                    />
                  ))}
                </div>
              )}
              <GeneratedPreviewInspector
                key={activeResult.id}
                result={activeResult}
                showGuides={showResultGuides}
                compareOriginal={compareOriginal}
              />
            </div>
          )}
        </div>

        <div className="workbench-right">
          <div className="panel-card">
            <div className="panel-card-head">
              <h3>① 商品导入与单品图</h3>
              <button
                type="button"
                className="button secondary compact-btn"
                onClick={() => void handleSaveToWardrobe()}
                disabled={savingWardrobe}
              >
                {savingWardrobe ? "存入中…" : "存入单品库"}
              </button>
            </div>

            <div className="compact-upload-row">
              <PhotoUpload
                compact
                label={
                  garmentRefRole === "size_chart"
                    ? "尺码表截图（仅读尺寸）"
                    : "商品款式图（试穿参考）"
                }
                photoId={sizePhotoId}
                onChange={(id) => {
                  setSizePhotoId(id);
                  setEstimate(undefined);
                }}
              />
              {sizePhotoId && (
                <div className="mirror-seg">
                  <button
                    type="button"
                    className={
                      garmentRefRole === "garment" ? "mirror-seg-btn active" : "mirror-seg-btn"
                    }
                    onClick={() => {
                      setGarmentRefRole("garment");
                      setEstimate(undefined);
                    }}
                  >
                    商品款式图
                  </button>
                  <button
                    type="button"
                    className={
                      garmentRefRole === "size_chart" ? "mirror-seg-btn active" : "mirror-seg-btn"
                    }
                    onClick={() => {
                      setGarmentRefRole("size_chart");
                      setEstimate(undefined);
                    }}
                  >
                    仅尺码表截图
                  </button>
                </div>
              )}
            </div>

            <div className="import-tabs">
              <button
                type="button"
                className={importTab === "url" ? "mirror-seg-btn active" : "mirror-seg-btn"}
                onClick={() => setImportTab("url")}
              >
                粘贴链接解析
              </button>
              <button
                type="button"
                className={
                  importTab === "image"
                    ? "mirror-seg-btn active"
                    : fallbackHighlight
                      ? "mirror-seg-btn highlight"
                      : "mirror-seg-btn"
                }
                onClick={() => {
                  setImportTab("image");
                  setFallbackHighlight(false);
                }}
              >
                截图提取尺码
              </button>
              {purchases.length > 0 && (
                <select
                  className="compact-select"
                  aria-label="关联购买记录"
                  value={purchaseId}
                  onChange={(event) => selectPurchase(event.target.value)}
                >
                  <option value="">关联购买记录（可选）</option>
                  {purchases.map((purchase) => (
                    <option key={purchase.id} value={purchase.id}>
                      {purchase.title ?? purchase.offerId}
                      {purchase.brand ? ` · ${purchase.brand}` : ""}
                      {purchase.sizeLabel ? ` · ${purchase.sizeLabel}` : ""}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {importTab === "url" ? (
              <div className="import-row">
                <input
                  className="import-input"
                  type="url"
                  value={sourceUrl}
                  placeholder="粘贴商品详情页链接（https://...）"
                  onChange={(event) => setSourceUrl(event.target.value)}
                />
                <button
                  type="button"
                  className="button secondary compact-btn"
                  onClick={() => void handleParseUrl()}
                  disabled={parsing}
                >
                  {parsing ? "解析中…" : "解析链接"}
                </button>
              </div>
            ) : (
              <div className="import-row">
                <input
                  className="import-input"
                  type="text"
                  value={parseHints}
                  placeholder="识别提示（可选，如：重点提取 M 码衣长胸围）"
                  onChange={(event) => setParseHints(event.target.value)}
                />
                <button
                  type="button"
                  className="button secondary compact-btn"
                  onClick={() => void handleParseImage()}
                  disabled={parsing || !sizePhotoId}
                >
                  {parsing ? "识别中…" : "解析截图"}
                </button>
              </div>
            )}

            {importHint && (
              <div className={fallbackHighlight ? "import-hint fallback" : "import-hint"}>
                <span>{importHint}</span>
                {fallbackHighlight && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      setImportTab("image");
                      setFallbackHighlight(false);
                    }}
                  >
                    转截图解析
                  </button>
                )}
              </div>
            )}

            {missingFields.length > 0 && (
              <p className="hint compact-note">
                待核对：{missingFields.map((key) => FIELD_LABELS[key] ?? key).join("、")}
              </p>
            )}
          </div>

          <div className="panel-card">
            <div className="panel-card-head">
              <h3>② 核心尺寸与尺码表</h3>
              <span className="hint">
                {sizeResolution.sizeSource === "selected_row"
                  ? `已套用尺码 ${sizeResolution.selectedSize ?? ""}`
                  : sizeResolution.sizeSource === "first_row"
                    ? `兜底尺码行 ${sizeResolution.selectedSize ?? ""}`
                    : "手动输入优先"}
              </span>
            </div>

            <div className="compact-info-grid">
              <label className="compact-field span-2">
                <span>商品名称</span>
                <input
                  value={title}
                  placeholder="如：宽松棉质衬衫"
                  onChange={(event) => {
                    setTitle(event.target.value);
                    setEstimate(undefined);
                  }}
                />
              </label>
              <label className="compact-field">
                <span>品牌</span>
                <input
                  value={brand}
                  placeholder="参考历史反馈"
                  onChange={(event) => {
                    setBrand(event.target.value);
                    setEstimate(undefined);
                  }}
                />
              </label>
              <label className="compact-field">
                <span>版型</span>
                <select
                  value={fitStyle}
                  onChange={(event) => setFitStyle(event.target.value as FitStyle | "")}
                >
                  <option value="">未指定</option>
                  <option value="slim">修身</option>
                  <option value="regular">合身</option>
                  <option value="oversized">宽松</option>
                </select>
              </label>
              <label className="compact-field">
                <span>面料</span>
                <input
                  value={fabric}
                  placeholder="纯棉 / 羊毛"
                  onChange={(event) => setFabric(event.target.value)}
                />
              </label>
            </div>

            <div className="compact-metrics-grid">
              <label className="compact-field">
                <span>衣长 (cm)</span>
                <input
                  type="number"
                  min="20"
                  max="180"
                  step="0.5"
                  value={garmentLengthText}
                  onChange={(event) => {
                    setGarmentLengthText(event.target.value);
                    setManualSizeEdited(true);
                    setEstimate(undefined);
                  }}
                />
              </label>
              <label className="compact-field">
                <span>肩宽 (cm)</span>
                <input
                  type="number"
                  min="25"
                  max="80"
                  step="0.5"
                  value={garmentShoulderText}
                  onChange={(event) => {
                    setGarmentShoulderText(event.target.value);
                    setManualSizeEdited(true);
                    setEstimate(undefined);
                  }}
                />
              </label>
              <label className="compact-field">
                <span>胸围 (cm)</span>
                <input
                  type="number"
                  min="60"
                  max="180"
                  step="0.5"
                  value={garmentChestText}
                  onChange={(event) => {
                    setGarmentChestText(event.target.value);
                    setManualSizeEdited(true);
                    setEstimate(undefined);
                  }}
                />
              </label>
              <label className="compact-field">
                <span>袖长 (cm)</span>
                <input
                  type="number"
                  min="10"
                  max="100"
                  step="0.5"
                  placeholder="可选"
                  value={sleeveLengthText}
                  onChange={(event) => {
                    setSleeveLengthText(event.target.value);
                    setManualSizeEdited(true);
                    setEstimate(undefined);
                  }}
                />
              </label>
            </div>

            {parsedSizeRows.length > 0 && (
              <div className="mirror-seg" style={{ marginTop: 8 }}>
                <span className="hint">切换尺码行：</span>
                {parsedSizeRows.map((row) => (
                  <button
                    key={row.label}
                    type="button"
                    className={
                      !manualSizeEdited && sizeResolution.selectedSize === row.label.trim()
                        ? "mirror-seg-btn active"
                        : "mirror-seg-btn"
                    }
                    onClick={() => applySizeRow(row.label)}
                  >
                    {row.label}
                  </button>
                ))}
              </div>
            )}

            <details
              className="details compact-details"
              open={chartOpen}
              onToggle={(event) => setChartOpen(event.currentTarget.open)}
            >
              <summary>
                精确尺码表（{parseSizeChartRows(rows, APPAREL_CHART_FIELDS).length} 行有效）
              </summary>
              <SizeChartEditor fields={APPAREL_CHART_FIELDS} rows={rows} onChange={setRows} />
            </details>
          </div>

          <div className="workbench-sticky-bar">
            <div className="sticky-meta-row">
              {estimateSummary && (
                <span className={estimate?.cacheHit ? "estimate-pill cached" : "estimate-pill"}>
                  {estimateSummary}
                </span>
              )}
              <label className="mirror-toggle">
                <input
                  type="checkbox"
                  checked={forceRefresh}
                  onChange={(event) => {
                    setForceRefresh(event.target.checked);
                    setEstimate(undefined);
                  }}
                />
                <span>强制重新生成</span>
              </label>
              {previewStatus?.configured && (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => void checkEstimate()}
                  disabled={estimating || pending}
                >
                  {estimating ? "估算中…" : "预估费用"}
                </button>
              )}
            </div>
            <div className="sticky-actions-row">
              <button
                type="button"
                className="button"
                onClick={() => void generate()}
                disabled={pending}
              >
                {pending ? "生成中…" : "评估并生成"}
              </button>
              <button
                type="button"
                className="button secondary"
                onClick={() => void handleAdviseFit()}
                disabled={advising}
              >
                {advising ? "分析中…" : "获取 AI 合身点评"}
              </button>
            </div>
            {(() => {
              const displayHeightCm = effectiveHeightCm ?? bodyMetrics?.heightCm;
              const heightText = displayHeightCm ? `${displayHeightCm}cm` : "未填";
              const chestText = bodyMetrics?.chestCm ? `${bodyMetrics.chestCm}cm` : "未填";
              const shoulderText = bodyMetrics?.shoulderWidthCm
                ? `${bodyMetrics.shoulderWidthCm}cm`
                : "未填";
              const cameraDistCm = proportion?.cameraPerspective?.estimatedDistanceCm;
              const cameraText = cameraDistCm ? `${(cameraDistCm / 100).toFixed(1)}m` : "未指定";
              const refCount =
                (portraitId ? 1 : 0) +
                (sizePhotoId ? 1 : 0) +
                (selectedPurchase?.sizeAssetId ? 1 : 0);
              return (
                <details className="details compact-details params-observability">
                  <summary className="params-observability-summary">
                    已带入参数：身高 {heightText} · 胸围 {chestText} · 衣长{" "}
                    {garmentMetrics.garmentLengthCm}cm · 镜头 {cameraText} · {refCount} 张参考图
                  </summary>
                  <div className="params-observability-body">
                    <div>
                      身体数据：身高 {heightText} · 胸围 {chestText} · 肩宽 {shoulderText}
                    </div>
                    <div>
                      衣物尺寸：衣长 {garmentMetrics.garmentLengthCm}cm · 肩宽{" "}
                      {garmentMetrics.garmentShoulderCm}cm · 胸围 {garmentMetrics.garmentChestCm}cm
                      {garmentMetrics.sleeveLengthCm !== undefined
                        ? ` · 袖长 ${garmentMetrics.sleeveLengthCm}cm`
                        : ""}
                    </div>
                    <div>
                      镜头透视：距离 {cameraText}（
                      {proportion?.cameraPerspective?.source ?? "未标定"}）
                      {proportion?.cameraPerspective?.focalLength35mm !== undefined
                        ? ` · 焦距 ${proportion.cameraPerspective.focalLength35mm}mm`
                        : ""}
                      {proportion?.cameraPerspective?.pitchAngle
                        ? ` · 俯仰 ${proportion.cameraPerspective.pitchAngle}`
                        : ""}
                    </div>
                    <div>
                      比例落点：
                      {proportion
                        ? `${proportion.hemPlacementDescription}（比例 ${Math.round(proportion.overlayHeightRatio * 100)}%×${Math.round(proportion.overlayWidthRatio * 100)}%）`
                        : "待加载照片与身高后自动计算"}
                    </div>
                    <div>
                      参考原图（{garmentRefRole === "size_chart" ? "尺码表模式" : "款式图模式"}）：
                      {[
                        portraitId ? "本人原图 (subject)" : "未选本人照",
                        sizePhotoId
                          ? garmentRefRole === "size_chart"
                            ? "尺码表截图 (size_chart)"
                            : "商品款式图 (garment)"
                          : undefined,
                        selectedPurchase?.sizeAssetId ? "历史尺码牌 (history_tag)" : undefined,
                      ]
                        .filter(Boolean)
                        .join(" + ")}
                    </div>
                  </div>
                </details>
              );
            })()}
            {status && <p className="error">{status}</p>}
            {notice && <p className="notice">{notice}</p>}
          </div>

          {llmAdvice && (
            <div className="advice fit-advise-card">
              <div className="advise-head">
                <span className={`badge verdict-${llmAdvice.verdict}`}>
                  {VERDICT_LABEL[llmAdvice.verdict]}
                </span>
                {llmAdvice.recommendedSize && <strong>推荐尺码 {llmAdvice.recommendedSize}</strong>}
                <span className={llmAdvice.mode === "llm" ? "badge active" : "badge"}>
                  {llmAdvice.mode === "llm" ? "LLM 建议" : "规则兜底"}
                </span>
              </div>
              <p className="advise-summary">{llmAdvice.summary}</p>
              <ul className="reasons">
                {llmAdvice.riskPoints.chest && (
                  <li>
                    <span>胸围风险：{llmAdvice.riskPoints.chest}</span>
                    <code>chest</code>
                  </li>
                )}
                {llmAdvice.riskPoints.shoulder && (
                  <li>
                    <span>肩宽风险：{llmAdvice.riskPoints.shoulder}</span>
                    <code>shoulder</code>
                  </li>
                )}
                {llmAdvice.riskPoints.length && (
                  <li>
                    <span>衣长风险：{llmAdvice.riskPoints.length}</span>
                    <code>length</code>
                  </li>
                )}
                {llmAdvice.riskPoints.general.map((point) => (
                  <li key={point}>
                    <span>{point}</span>
                    <code>note</code>
                  </li>
                ))}
              </ul>
              {llmAdvice.pitfallTips.length > 0 && (
                <div className="advise-pitfalls">
                  <span className="advice-meta">历史穿着避坑提示</span>
                  <ul>
                    {llmAdvice.pitfallTips.map((tip) => (
                      <li key={tip}>{tip}</li>
                    ))}
                  </ul>
                </div>
              )}
              {formatCacheTelemetryLabel(llmAdvice) && (
                <div className="advise-telemetry">
                  <span className="badge configured">{formatCacheTelemetryLabel(llmAdvice)}</span>
                </div>
              )}
            </div>
          )}

          {advice && <FitAdviceView advice={advice} />}
        </div>
      </div>
    </section>
  );
}
