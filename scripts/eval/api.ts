import { basename } from "node:path";
import {
  AssetInfo,
  type CompareFacesInput,
  CompareFacesResult,
  PreviewGenerateResult,
  z,
} from "../../packages/core/src/index";
import { maxImageBytes } from "./images";

const money = z.number().nonnegative();
export const CostRange = z.object({ min: money, max: money }).refine(({ min, max }) => max >= min);
const Quote = z.object({
  configured: z.boolean(),
  provider: z.string().optional(),
  model: z.string().optional(),
  cacheHit: z.boolean(),
  estimatedCostUsd: CostRange.optional(),
  costBreakdown: z.object({ referenceImageCount: z.number().int().nonnegative() }).optional(),
  error: z.object({ code: z.string() }).optional(),
  warnings: z.array(z.string()).optional(),
});

export type GenerationCapability = "preview.generate" | "preview.derivePose";

export function localServerUrl(raw: string): URL {
  const url = new URL(raw);
  if (
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("server_must_be_loopback_http_origin");
  }
  return url;
}

export function createEvalApi(server: URL, confirmationKey?: string) {
  const uploads = new Map<string, string>();

  async function request(
    path: string,
    options: RequestInit,
    timeoutMs = 30_000,
  ): Promise<Response> {
    const response = await fetch(new URL(path, server), {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`server_http_${response.status}:${path}`);
    }
    return response;
  }

  async function post(path: string, body: unknown, timeoutMs?: number, authorization?: string) {
    const headers = { "content-type": "application/json", ...(authorization && { authorization }) };
    const response = await request(
      path,
      { method: "POST", headers, body: JSON.stringify(body) },
      timeoutMs,
    );
    return response.json() as Promise<unknown>;
  }

  return {
    async upload(photo: {
      readonly path: string;
      readonly mime: string;
      readonly bytes: Buffer;
      readonly sha256: string;
    }) {
      const key = `${photo.mime}:${photo.sha256}`;
      const existing = uploads.get(key);
      if (existing) return existing;
      const form = new FormData();
      form.set(
        "file",
        new Blob([new Uint8Array(photo.bytes)], { type: photo.mime }),
        basename(photo.path),
      );
      const response = await request("/api/assets", { method: "POST", body: form });
      const asset = AssetInfo.parse(await response.json());
      if (asset.sha256 !== photo.sha256) throw new Error("asset_upload_hash_mismatch");
      uploads.set(key, asset.id);
      return asset.id;
    },
    async estimate(capability: GenerationCapability, input: unknown) {
      const endpoint =
        capability === "preview.generate" ? "preview.estimate" : "preview.estimatePose";
      const quote = Quote.parse(await post(`/api/capabilities/${endpoint}`, input));
      if (!quote.configured || quote.error || !quote.estimatedCostUsd || quote.warnings?.length) {
        throw new Error(
          `quote_unavailable:${endpoint}:${quote.error?.code ?? "missing_or_incomplete_price"}`,
        );
      }
      return { ...quote, estimatedCostUsd: quote.estimatedCostUsd };
    },
    async confirm(capabilityId: GenerationCapability) {
      const auth = confirmationKey ? `Bearer ${confirmationKey}` : undefined;
      return z
        .object({ token: z.string().min(1), capabilityId: z.literal(capabilityId) })
        .parse(await post("/api/confirmations", { capabilityId }, undefined, auth)).token;
    },
    async generate(
      capability: GenerationCapability,
      input: Record<string, unknown>,
      confirmToken: string,
    ) {
      return PreviewGenerateResult.parse(
        await post(`/api/capabilities/${capability}`, { ...input, confirmToken }, 300_000),
      );
    },
    async compareFaces(input: CompareFacesInput) {
      return CompareFacesResult.parse(
        await post("/api/capabilities/preview.compareFaces", input, 30_000),
      );
    },
    async download(assetId: string) {
      const response = await request(`/api/assets/${encodeURIComponent(assetId)}`, {});
      const mime = response.headers.get("content-type")?.split(";")[0];
      if (!mime?.startsWith("image/") || !response.body) {
        await response.body?.cancel();
        throw new Error("asset_not_image");
      }
      const parts: Uint8Array[] = [];
      let length = 0;
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > maxImageBytes) {
            await reader.cancel();
            throw new Error("asset_too_large");
          }
          parts.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      return { bytes: Buffer.concat(parts, length), mime };
    },
  };
}
