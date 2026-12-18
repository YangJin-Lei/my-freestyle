import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createProxyAwareFetch } from "../../packages/platform/src/index";

const home = process.env.FREESTYLE_HOME;
if (!home) throw new Error("matrix_isolated_home_required");
const { fetch: remote } = createProxyAwareFetch({
  proxyUrl: process.env.EVAL_MATRIX_PROXY,
  noProxy: process.env.EVAL_MATRIX_NO_PROXY,
});
const sha = (value: string) =>
  createHash("sha256")
    .update(Buffer.from(value.replace(/^data:[^,]+,/, ""), "base64"))
    .digest("hex");
const localGuides = new Map<string, string>();

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    if (
      url.origin !== "http://127.0.0.1:8765" ||
      url.pathname !== "/v1/guide/compose" ||
      request.method !== "POST"
    ) {
      return remote(request);
    }
    const { subjectBase64, garmentBase64 } = (await request.clone().json()) as {
      subjectBase64: string;
      garmentBase64: string;
    };
    const key = [sha(subjectBase64), sha(garmentBase64)].join("/");
    localGuides.delete(key);
    const response = await remote(request);
    if (response.ok) {
      const guide = (await response.clone().json()) as { imageBase64?: string };
      if (guide.imageBase64) localGuides.set(key, sha(guide.imageBase64));
    }
    return response;
  }
  if (request.method === "GET" && url.protocol === "https:") return remote(request);
  if (
    request.method !== "POST" ||
    url.origin !== "https://openrouter.ai" ||
    url.pathname !== "/api/v1/images"
  ) {
    throw new Error("matrix_external_request_blocked");
  }
  const payload = (await request.clone().json()) as {
    model?: string;
    prompt?: string;
    n?: number;
    quality?: string;
    resolution?: string;
    aspect_ratio?: string;
    provider?: { options?: { openai?: { complexity?: string } } };
    input_references?: { image_url: { url: string } }[];
  };
  const permit = JSON.parse(readFileSync(join(home, "permit.json"), "utf8")) as {
    id: string;
    model: string;
    complexity?: string;
    quality?: string;
    resolution?: string;
    references: string[];
    visualGuideMode?: "off" | "auto_server" | "client_composite";
    promptSha256?: string;
  };
  const promptSha256 = createHash("sha256")
    .update(payload.prompt ?? "", "utf8")
    .digest("hex");
  const complexity = payload.provider?.options?.openai?.complexity;
  const references = payload.input_references?.map(({ image_url }) => sha(image_url.url));
  const expectedReferences = [...permit.references];
  if (permit.visualGuideMode === "auto_server") {
    const guide = localGuides.get(expectedReferences.join("/"));
    if (!guide) throw new Error("matrix_local_visual_guide_missing");
    expectedReferences.push(guide);
  }
  if (
    !/^[a-z0-9_-]+$/i.test(permit.id) ||
    payload.model !== permit.model ||
    (payload.n ?? 1) !== 1 ||
    payload.quality !== permit.quality ||
    payload.resolution !== permit.resolution ||
    payload.aspect_ratio !== "2:3" ||
    complexity !== permit.complexity ||
    JSON.stringify(references) !== JSON.stringify(expectedReferences) ||
    !payload.prompt ||
    (permit.promptSha256 && promptSha256 !== permit.promptSha256)
  )
    throw new Error("matrix_outbound_payload_mismatch");
  const match = join(home, permit.id);
  writeFileSync(`${match}.attempt`, new Date().toISOString(), { flag: "wx" });
  const start = performance.now();
  const detail = {
    model: payload.model,
    quality: payload.quality,
    resolution: payload.resolution,
    complexity,
    visualGuideMode: permit.visualGuideMode ?? "off",
    referenceSha256: expectedReferences,
    promptSha256,
  };
  const save = (fields: object) =>
    writeFileSync(
      `${match}.receipt.json`,
      JSON.stringify({ ...detail, ...fields, durationMs: Math.round(performance.now() - start) }),
    );
  try {
    const response = await remote(request);
    const parsed = (await response
      .clone()
      .json()
      .catch(() => undefined)) as
      | {
          usage?: { cost?: number };
          data?: { b64_json?: string }[];
          error?: { code?: number; message?: string };
        }
      | undefined;
    const image = parsed?.data?.[0]?.b64_json;
    const message =
      typeof parsed?.error?.message === "string" ? parsed.error.message.toLowerCase() : "";
    const errorCategory = response.ok
      ? undefined
      : /region|country|location/.test(message)
        ? "region"
        : /credits|balance|payment/.test(message)
          ? "billing"
          : /key|permission|authoriz/.test(message)
            ? "authorization"
            : message
              ? "provider_error"
              : undefined;
    save({
      httpStatus: response.status,
      costUsd: parsed?.usage?.cost,
      sha256: image ? sha(image) : undefined,
      errorCategory,
      providerErrorCode: typeof parsed?.error?.code === "number" ? parsed.error.code : undefined,
    });
    return response;
  } catch (error) {
    const type = error instanceof Error ? error.name : "Unknown";
    save({ error: type });
    throw error;
  }
};
