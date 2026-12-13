import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { FitModel, FitQuery, HttpClient, HttpRequest } from "@freestyle/core";
import { describe, expect, it } from "vitest";
import {
  createPythonFitModel,
  DEFAULT_PYTHON_MODEL_ID,
  PythonFitModelError,
  type SpawnLike,
} from "../src/index";

interface FetchCall {
  readonly url: string;
  readonly init?: RequestInit;
}

function fakeFetch(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): { calls: FetchCall[]; fetchImpl: typeof fetch } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return await handler(url, init);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function fakeHttpClient(
  handler: (
    req: HttpRequest,
  ) => { status: number; body: string } | Promise<{ status: number; body: string }>,
): { calls: HttpRequest[]; http: HttpClient } {
  const calls: HttpRequest[] = [];
  const http: HttpClient = {
    async request(req) {
      calls.push(req);
      const res = await handler(req);
      return {
        status: res.status,
        headers: { "content-type": "application/json" },
        body: res.body,
      };
    },
  };
  return { calls, http };
}

const sampleQuery: FitQuery = {
  category: "apparel",
  offer: {
    kind: "product",
    id: "shirt-1",
    category: "apparel",
    title: "牛津纺纯棉衬衫",
    brand: "Sample",
    images: [],
    attributes: { fit: "regular" },
    sizeChart: {
      unit: "cm",
      rows: [
        { label: "M", measurements: { chestCm: 112, shoulderWidthCm: 47 } },
        { label: "L", measurements: { chestCm: 116, shoulderWidthCm: 49 } },
      ],
    },
  },
};

describe("createPythonFitModel (HTTP 侧车模式)", () => {
  it("正常打分并解析 featureContributions、recommendedSize 与 modelVersion", async () => {
    const { calls, fetchImpl } = fakeFetch((url) => {
      if (url.endsWith("/fit/train")) {
        return Response.json({ id: DEFAULT_PYTHON_MODEL_ID, version: "py-fit-v1.0.0+n2" });
      }
      return Response.json({
        score: 0.91,
        recommendedSize: "M",
        confidence: 0.84,
        modelVersion: "py-fit-v1.0.0",
        featureContributions: [
          {
            feature: "chestCm",
            weight: 0.42,
            contribution: 0.4,
            detail: "胸围余量 +8.0cm，得分 0.95",
          },
          {
            feature: "shoulderWidthCm",
            weight: 0.26,
            contribution: 0.24,
            detail: "肩宽余量 +1.0cm，得分 0.92",
          },
        ],
        notes: ["推荐优先试穿 M 码"],
      });
    });

    const model = createPythonFitModel({
      fetch: fetchImpl,
      resolveContext: async () => ({
        profile: { body: { heightCm: 175, weightKg: 70, chestCm: 104, shoulderWidthCm: 46 } },
        history: { feedback: [{ brand: "Sample", feedback: "合适" }] },
      }),
    });

    const trained = await model.train([
      { offerId: "shirt-1", category: "apparel", inputs: { chestCm: 104 }, actual: "M" },
      { offerId: "shirt-2", category: "apparel", inputs: { chestCm: 108 }, actual: "L" },
    ]);
    expect(trained).toEqual({ id: DEFAULT_PYTHON_MODEL_ID, version: "py-fit-v1.0.0+n2" });

    const scored = await model.score({ query: sampleQuery });
    expect(scored.model).toEqual({ id: DEFAULT_PYTHON_MODEL_ID, version: "py-fit-v1.0.0" });
    expect(scored.result.score).toBe(0.91);
    expect(scored.result.confidence).toBe(0.84);
    expect(scored.result.pick).toEqual({ kind: "size", label: "M", value: "M" });
    expect(scored.featureContributions).toHaveLength(2);
    expect(scored.result.reasons[0]?.code).toBe("python.feature.chestCm");

    const prediction = await model.predict(trained, sampleQuery);
    expect(prediction.result.pick?.value).toBe("M");
    expect(calls[1]?.url).toBe("http://127.0.0.1:8765/fit/score");

    const { calls: httpCalls, http } = fakeHttpClient(() => ({
      status: 200,
      body: JSON.stringify({
        score: 0.88,
        recommendedSize: "L",
        confidence: 0.78,
        modelVersion: "py-fit-v1.0.0",
        featureContributions: [],
      }),
    }));
    const viaHttp = createPythonFitModel({ http });
    const httpPred = await viaHttp.predict(trained, sampleQuery);
    expect(httpCalls).toHaveLength(1);
    expect(httpPred.result.pick?.value).toBe("L");
  });

  it("拦截非 loopback 远程地址以防 SSRF，不发起任何网络请求", async () => {
    let called = 0;
    const { fetchImpl } = fakeFetch(() => {
      called += 1;
      return Response.json({});
    });

    for (const remoteUrl of [
      "http://192.168.1.50:8765",
      "http://169.254.169.254:8765",
      "https://evil.example.com:8765",
      "file:///tmp/sidecar",
    ]) {
      const model = createPythonFitModel({ baseURL: remoteUrl, fetch: fetchImpl });
      await expect(model.score({ query: sampleQuery })).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(PythonFitModelError);
        expect((err as PythonFitModelError).code).toBe("non_loopback_blocked");
        return true;
      });
    }
    expect(called).toBe(0);
  });

  it("超时熔断并在连续失败后打开断路器，支持安全回退 fallback", async () => {
    const { fetchImpl } = fakeFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
            { once: true },
          );
        }),
    );

    const model = createPythonFitModel({
      fetch: fetchImpl,
      timeoutMs: 40,
      maxConsecutiveFailures: 2,
      cooldownMs: 5_000,
    });

    await expect(model.score({ query: sampleQuery })).rejects.toMatchObject({ code: "timeout" });
    await expect(model.score({ query: sampleQuery })).rejects.toMatchObject({ code: "timeout" });
    await expect(model.score({ query: sampleQuery })).rejects.toMatchObject({
      code: "circuit_open",
    });

    const fallback: FitModel = {
      async train() {
        return { id: "ts-fallback", version: "1.0.0" };
      },
      async predict() {
        return {
          model: { id: "ts-fallback", version: "1.0.0" },
          result: {
            score: 0.75,
            confidence: 0.6,
            pick: { kind: "size", label: "L", value: "L" },
            reasons: [{ code: "ts.rule", message: "TS 规则兜底" }],
          },
        };
      },
    };
    const modelWithFallback = createPythonFitModel({
      fetch: fetchImpl,
      timeoutMs: 30,
      fallback,
    });
    const safeRes = await modelWithFallback.predict({ id: "py", version: "1" }, sampleQuery);
    expect(safeRes.model.id).toBe("ts-fallback");
    expect(safeRes.result.pick?.value).toBe("L");
  });

  it("拒绝畸形 JSON 与不符合 Zod 契约的脏数据", async () => {
    const badJsonFetch = fakeFetch(() => new Response("{not-json", { status: 200 })).fetchImpl;
    const badJsonModel = createPythonFitModel({ fetch: badJsonFetch });
    await expect(badJsonModel.score({ query: sampleQuery })).rejects.toMatchObject({
      code: "invalid_json",
    });

    const badSchemaFetch = fakeFetch(() =>
      Response.json({ score: 2.5, confidence: "high" }),
    ).fetchImpl;
    const badSchemaModel = createPythonFitModel({ fetch: badSchemaFetch });
    await expect(badSchemaModel.score({ query: sampleQuery })).rejects.toMatchObject({
      code: "schema_validation_failed",
    });
  });

  it("healthCheck 返回侧车状态并在不可达时无异常降级", async () => {
    const okFetch = fakeFetch(() =>
      Response.json({
        ok: true,
        status: "ready",
        modelVersion: "py-fit-v1.0.0",
        algorithm: "weighted-margin-shrinkage",
      }),
    ).fetchImpl;
    const okModel = createPythonFitModel({ fetch: okFetch });
    const okStatus = await okModel.healthCheck();
    expect(okStatus.ok).toBe(true);
    expect(okStatus.modelVersion).toBe("py-fit-v1.0.0");
    expect(okStatus.algorithm).toBe("weighted-margin-shrinkage");

    const downFetch = fakeFetch(() => {
      throw new Error("ECONNREFUSED");
    }).fetchImpl;
    const downModel = createPythonFitModel({ fetch: downFetch });
    const downStatus = await downModel.healthCheck();
    expect(downStatus.ok).toBe(false);
    expect(downStatus.error).toContain("ECONNREFUSED");
  });
});

function createMockSpawn(
  behavior: (
    line: string,
    child: { stdout: PassThrough; stderr: PassThrough; emitExit: (c: number) => void },
  ) => void,
): { spawnImpl: SpawnLike; killed: () => boolean } {
  let wasKilled = false;
  const spawnImpl: SpawnLike = () => {
    const emitter = new EventEmitter() as EventEmitter & {
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
      killed: boolean;
      kill: (sig?: string) => boolean;
    };
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    emitter.stdin = stdin;
    emitter.stdout = stdout;
    emitter.stderr = stderr;
    emitter.killed = false;
    emitter.kill = () => {
      wasKilled = true;
      emitter.killed = true;
      return true;
    };

    let reqData = "";
    stdin.on("data", (chunk: Buffer | string) => {
      reqData += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (reqData.includes("\n")) {
        behavior(reqData.trim(), {
          stdout,
          stderr,
          emitExit: (code: number) => emitter.emit("exit", code),
        });
      }
    });

    return emitter as unknown as ReturnType<SpawnLike>;
  };

  return { spawnImpl, killed: () => wasKilled };
}

describe("createPythonFitModel (JSON-Lines stdio 子进程模式)", () => {
  it("通过 stdio 子进程完成 healthCheck 与打分，并在超时时强制回收进程", async () => {
    const { spawnImpl } = createMockSpawn((line, io) => {
      const req = JSON.parse(line) as { id: string; action: string };
      if (req.action === "health") {
        io.stdout.write(
          `${JSON.stringify({
            id: req.id,
            ok: true,
            result: {
              ok: true,
              modelVersion: "py-fit-v1.0.0",
              algorithm: "weighted-margin-shrinkage",
            },
          })}\n`,
        );
        return;
      }
      io.stdout.write(
        `${JSON.stringify({
          id: req.id,
          ok: true,
          result: {
            score: 0.86,
            recommendedSize: "M",
            confidence: 0.8,
            modelVersion: "py-fit-v1.0.0",
            featureContributions: [{ feature: "chestCm", weight: 0.42, contribution: 0.38 }],
          },
        })}\n`,
      );
    });

    const stdioModel = createPythonFitModel({
      mode: "stdio",
      scriptPath: "workers/fit-model-python/server.py",
      spawn: spawnImpl,
    });

    const health = await stdioModel.healthCheck();
    expect(health.ok).toBe(true);
    expect(health.mode).toBe("stdio");

    const scored = await stdioModel.score({ query: sampleQuery });
    expect(scored.result.score).toBe(0.86);
    expect(scored.result.pick?.value).toBe("M");

    const hangMock = createMockSpawn(() => {
      // 模拟子进程卡死不响应
    });
    const hangModel = createPythonFitModel({
      mode: "stdio",
      scriptPath: "workers/fit-model-python/server.py",
      spawn: hangMock.spawnImpl,
      timeoutMs: 30,
    });
    await expect(hangModel.score({ query: sampleQuery })).rejects.toMatchObject({
      code: "timeout",
    });
    expect(hangMock.killed()).toBe(true);
  });
});
