import { lookup } from "node:dns";
import * as http from "node:http";
import * as https from "node:https";
import { BlockList, isIP, type TcpNetConnectOpts } from "node:net";
import {
  CandidateObjectiveScore,
  EvaluatorPreferenceSummary,
  type FitEvaluatorPort,
  z,
} from "@freestyle/core";
import type { EvaluatorConfig } from "@freestyle/platform";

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
const maxRequestBytes = 32 * 1024 * 1024;

const WireScores = z.object({
  scores: z.array(CandidateObjectiveScore.extend({ variantIndex: z.number().int().min(0).max(1) })),
  recommendedVariantIndex: z.number().int().min(0).max(1).optional(),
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
    headers: { "content-type": "application/json", "content-length": length },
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
      if (response.statusCode !== 200) {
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
          if (size > maxResponseBytes) {
            response.destroy();
            resolve(undefined);
            return;
          }
          chunks.push(buffer);
        }
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

export function createFitEvaluator(config: EvaluatorConfig): FitEvaluatorPort | undefined {
  if (!config.enabled) return undefined;
  const baseUrl = getBaseUrl(config.baseUrl);
  async function call(path: string, payload: unknown): Promise<unknown> {
    if (!baseUrl) return undefined;
    try {
      return await post(baseUrl, path, payload, config.timeoutMs);
    } catch {
      return undefined;
    }
  }

  return {
    async scoreCandidates({ batchId, stage, reference, candidates, preserveBackground }) {
      const parsed = WireScores.safeParse(
        await call("/v1/score/candidates", {
          batchId,
          stage,
          subjectBase64: reference.imageBase64,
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
      };
    },
    async summarizePreferences({ category, feedback }) {
      const parsed = EvaluatorPreferenceSummary.safeParse(
        await call("/v1/preferences/summarize", { category, records: feedback }),
      );
      return parsed.success ? parsed.data : undefined;
    },
  };
}
