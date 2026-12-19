import { createHash } from "node:crypto";
import { once } from "node:events";
import { rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { VisualGuideResponse, z } from "../../packages/core/src/index";

export const matrixEvaluatorUrl = "http://127.0.0.1:8765";
const composePath = "/v1/guide/compose";
const evaluatorPaths = new Set([
  composePath,
  "/v1/score/candidates",
  "/v1/face/compare",
  "/v1/preferences/summarize",
  "/v1/eval/contact-sheet",
]);
const ComposeInput = z.object({ subjectBase64: z.string(), garmentBase64: z.string() });

export function referenceSha256(value: string) {
  return createHash("sha256")
    .update(Buffer.from(value.replace(/^data:[^,]+,/, ""), "base64"))
    .digest("hex");
}

export function guideRecord(home: string, references: readonly string[]) {
  if (references.length !== 2 || !references.every((sha) => /^[0-9a-f]{64}$/.test(sha))) {
    throw new Error("matrix_invalid_guide_reference_hashes");
  }
  return join(home, `guide-${references.join("-")}.sha256`);
}

async function requestBody(request: IncomingMessage) {
  const parts: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > 32 * 1024 * 1024) throw new Error("matrix_evaluator_request_too_large");
    parts.push(bytes);
  }
  return Buffer.concat(parts);
}

export async function startMatrixEvaluatorRelay(home: string) {
  const relay = createServer(async (request, response) => {
    const path = request.url ?? "";
    if (request.method !== "POST" || !evaluatorPaths.has(path)) {
      response.writeHead(404).end();
      return;
    }
    try {
      const body = await requestBody(request);
      let record: string | undefined;
      if (path === composePath) {
        const { subjectBase64, garmentBase64 } = ComposeInput.parse(JSON.parse(body.toString()));
        record = guideRecord(home, [
          referenceSha256(subjectBase64),
          referenceSha256(garmentBase64),
        ]);
        await rm(record, { force: true });
      }
      const result = await fetch(new URL(path, matrixEvaluatorUrl), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: request.headers.accept ?? "application/json",
        },
        body: new Uint8Array(body),
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
      });
      const bytes = Buffer.from(await result.arrayBuffer());
      if (record && result.ok) {
        const guide = VisualGuideResponse.parse(JSON.parse(bytes.toString()));
        await writeFile(record, referenceSha256(guide.imageBase64));
      }
      response.writeHead(result.status, {
        "content-type": result.headers.get("content-type") ?? "application/octet-stream",
      });
      response.end(bytes);
    } catch {
      response.writeHead(502).end();
    }
  }).listen(0, "127.0.0.1");
  await once(relay, "listening");
  const address = relay.address();
  if (!address || typeof address === "string") throw new Error("matrix_evaluator_port_unavailable");
  return {
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      await new Promise<void>((done) => {
        relay.close(() => done());
        relay.closeAllConnections();
      });
    },
  };
}
