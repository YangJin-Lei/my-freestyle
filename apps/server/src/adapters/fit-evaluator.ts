import { lookup } from "node:dns";
import * as http from "node:http";
import * as https from "node:https";
import { BlockList, isIP, type TcpNetConnectOpts } from "node:net";
import {
  CandidateObjectiveScore,
  EvaluatorPreferenceSummary,
  FaceCosineSimilarity,
  FaceEngine,
  type FitEvaluatorPort,
  HemDeltaComparison,
  VisualGuideResponse,
  z,
} from "@freestyle/core";
import { DEFAULT_EVALUATOR_TIMEOUT_MS, type EvaluatorConfig } from "@freestyle/platform";

const localAddresses = new BlockList();
localAddresses.addSubnet("127.0.0.0", 8);
localAddresses.addSubnet("10.0.0.0", 8);
localAddresses.addSubnet("172.16.0.0", 12);
localAddresses.addSubnet("192.168.0.0", 16);
localAddresses.addAddress("::1", "ipv6");
localAddresses.addSubnet("fc00::", 7, "ipv6");

const httpAgent = new http.Agent({ keepAlive: false });
const httpsAgent = new https.Agent({ keepAlive: false });
const maxResponseBytes = 1024 * 1024;
const maxImageResponseBytes = 24 * 1024 * 1024;
const maxRequestBytes = 32 * 1024 * 1024;

const WireScores = z.object({
  scores: z.array(CandidateObjectiveScore.extend({ variantIndex: z.number().int().min(0).max(1) })),
  recommendedVariantIndex: z.number().int().min(0).max(1).optional(),
  hemDeltaComparison: HemDeltaComparison.optional(),
});

const WireFaces = z.object({
  subjectCropBase64: z.string().min(1).optional(),
  candidates: z.array(
    z.object({
      variantIndex: z.number().int().nonnegative(),
      faceEngine: FaceEngine,
      faceScore: z.number(),
      cosineSimilarity: FaceCosineSimilarity.optional(),
      alignedCropBase64: z.string().min(1).optional(),
      landmarkDriftNorm: z.number().nonnegative().optional(),
      toneShiftLab: z.number().nonnegative().nullish(),
      sharpnessRatio: z.number().nonnegative().optional(),
      verdict: z.enum(["pass", "warn", "fail"]).optional(),
      warnings: z.array(z.string()).optional(),
    }),
  ),
});

function isLocal(address: string): boolean {
  return localAddresses.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

function getBaseUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password) {
      return url;
    }
  } catch {
    // Invalid evaluator configuration degrades to an unavailable evaluator.
  }
}

async function post(
  baseUrl: URL,
  path: string,
  payload: unknown,
  timeoutMs: number,
  responseLimit: number,
  format: "json" | "png",
): Promise<unknown> {
  const target = new URL(path, baseUrl);
  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname) && !isLocal(hostname)) return undefined;
  const secure = target.protocol === "https:";
  const request = secure ? https.request : http.request;
  const body = JSON.stringify(payload);
  const length = Buffer.byteLength(body);
  if (length > maxRequestBytes) return undefined;
  const options: http.RequestOptions & Pick<TcpNetConnectOpts, "autoSelectFamily"> = {
    agent: secure ? httpsAgent : httpAgent,
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      "content-type": "application/json",
      "content-length": length,
      accept: format === "png" ? "image/png" : "application/json",
    },
    autoSelectFamily: false,
    lookup: (host, _options, callback) => {
      lookup(host, { all: true }, (error, addresses) => {
        const allowed = addresses?.filter(({ address }) => isLocal(address));
        const entry = allowed?.find(({ family }) => family === 4) ?? allowed?.[0];
        if (!entry) {
          callback(error ?? new Error("evaluator_address_not_local"), "", 0);
          return;
        }
        callback(null, entry.address, entry.family);
      });
    },
  };
  return new Promise((resolve, reject) => {
    const outgoing = request(target, options, async (response) => {
      if (
        response.statusCode !== 200 ||
        (format === "png" && response.headers["content-type"] !== "image/png")
      ) {
        response.destroy();
        resolve(undefined);
        return;
      }
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of response) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buffer.length;
          if (size > responseLimit) {
            response.destroy();
            resolve(undefined);
            return;
          }
          chunks.push(buffer);
        }
        const bytes = Buffer.concat(chunks);
        resolve(format === "png" ? bytes : JSON.parse(bytes.toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

export function createFitEvaluator(
  config: Omit<EvaluatorConfig, "timeoutMs"> & { readonly timeoutMs?: number },
): FitEvaluatorPort | undefined {
  if (!config.enabled) return undefined;
  const baseUrl = getBaseUrl(config.baseUrl);
  async function call(
    path: string,
    payload: unknown,
    responseLimit = maxResponseBytes,
    format: "json" | "png" = "json",
  ): Promise<unknown> {
    if (!baseUrl) return undefined;
    try {
      return await post(
        baseUrl,
        path,
        payload,
        config.timeoutMs ?? DEFAULT_EVALUATOR_TIMEOUT_MS,
        responseLimit,
        format,
      );
    } catch {
      return undefined;
    }
  }

  return {
    async composeVisualGuide(input) {
      const parsed = VisualGuideResponse.safeParse(
        await call("/v1/guide/compose", input, maxImageResponseBytes),
      );
      return parsed.success ? parsed.data : undefined;
    },
    async scoreCandidates({ batchId, stage, reference, garment, candidates, preserveBackground }) {
      const parsed = WireScores.safeParse(
        await call("/v1/score/candidates", {
          batchId,
          stage,
          subjectBase64: reference.imageBase64,
          garmentBase64: stage === "apparel" ? garment?.imageBase64 : undefined,
          preserveBackground,
          candidates: candidates.map(({ mime: _mime, ...candidate }) => candidate),
        }),
      );
      if (!parsed.success) return undefined;
      return {
        candidates: parsed.data.scores.map(({ variantIndex, ...objectiveScore }) => ({
          variantIndex,
          objectiveScore,
        })),
        recommendedVariantIndex: parsed.data.recommendedVariantIndex,
        hemDeltaComparison: parsed.data.hemDeltaComparison,
      };
    },
    async summarizePreferences({ category, feedback }) {
      const parsed = EvaluatorPreferenceSummary.safeParse(
        await call("/v1/preferences/summarize", { category, records: feedback }),
      );
      return parsed.success ? parsed.data : undefined;
    },
    async compareFaces({ subject, candidates, subjectHeadTopY, returnCrops }) {
      const parsed = WireFaces.safeParse(
        await call(
          "/v1/face/compare",
          {
            subjectBase64: subject.imageBase64,
            headTopY: subjectHeadTopY,
            returnCrops,
            candidates: candidates.map(({ assetId, imageBase64 }, variantIndex) => ({
              assetId,
              imageBase64,
              variantIndex,
            })),
          },
          returnCrops ? maxImageResponseBytes : maxResponseBytes,
        ),
      );
      if (!parsed.success) return undefined;
      return {
        available: true,
        subjectCropBase64: returnCrops ? parsed.data.subjectCropBase64 : undefined,
        candidates: parsed.data.candidates.flatMap(
          ({
            variantIndex,
            alignedCropBase64,
            cosineSimilarity,
            faceScore,
            toneShiftLab,
            ...metrics
          }) => {
            const assetId = candidates[variantIndex]?.assetId;
            return assetId
              ? [
                  {
                    ...metrics,
                    assetId,
                    faceCosineSimilarity: cosineSimilarity,
                    faceStability: faceScore,
                    toneShiftLab: toneShiftLab ?? undefined,
                    cropBase64: returnCrops ? alignedCropBase64 : undefined,
                  },
                ]
              : [];
          },
        ),
      };
    },
    async renderContactSheet({ stage, subject, garment, headTopY, anchorTopY, candidates }) {
      const png = await call(
        "/v1/eval/contact-sheet",
        {
          stage,
          subjectBase64: subject.imageBase64,
          garmentBase64: garment?.imageBase64,
          headTopY,
          anchorTopY,
          candidates: candidates.map(({ mime: _mime, ...candidate }) => candidate),
        },
        maxImageResponseBytes,
        "png",
      );
      return Buffer.isBuffer(png) ? { pngBase64: png.toString("base64") } : undefined;
    },
  };
}
