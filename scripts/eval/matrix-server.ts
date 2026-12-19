import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { VisualGuideMode } from "../../packages/core/src/index";
import type { resolveProxyConfig } from "../../packages/platform/src/index";
import { startMatrixEvaluatorRelay } from "./matrix-evaluator";

export interface MatrixModel {
  id: string;
  model: string;
  quality?: "medium";
  resolution?: "1K" | "2K";
  complexity?: "low" | "medium" | "high";
  visualGuideMode?: VisualGuideMode;
  maxPerImageUsd: number;
  optional?: boolean;
}

async function loopbackPort() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  await new Promise<void>((done) => socket.close(() => done()));
  if (!address || typeof address === "string") throw new Error("matrix_port_unavailable");
  return address.port;
}

export async function startMatrixServer(
  model: MatrixModel,
  key: string,
  proxy: ReturnType<typeof resolveProxyConfig>,
) {
  const port = await loopbackPort();
  const home = await mkdtemp(join(tmpdir(), "freestyle-matrix-"));
  const token = randomBytes(32).toString("hex");
  const base = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;
  let evaluatorRelay: Awaited<ReturnType<typeof startMatrixEvaluatorRelay>> | undefined;
  const close = async () => {
    if (child && child.exitCode === null && child.signalCode === null && child.pid) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await evaluatorRelay?.close();
    await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  };
  try {
    evaluatorRelay = await startMatrixEvaluatorRelay(home);
    await writeFile(
      join(home, "config.toml"),
      [
        "[server]",
        'host = "127.0.0.1"',
        `port = ${port}`,
        "[evaluator]",
        "enabled = true",
        "timeoutMs = 15000",
        "[image]",
        'default = "openrouter"',
        "[image.providers.openrouter]",
        'baseURL = "https://openrouter.ai/api/v1"',
        `model = ${JSON.stringify(model.model)}`,
        'apiKeyEnv = "EVAL_MATRIX_IMAGE_KEY"',
        'flavor = "openrouter"',
        'aspectRatio = "2:3"',
        ...(model.quality ? [`quality = "${model.quality}"`] : []),
        "[image.providers.openrouter.extra]",
        ...(model.resolution ? [`resolution = "${model.resolution}"`] : []),
        ...(model.complexity ? [`complexity = "${model.complexity}"`] : []),
      ].join("\n"),
    );
    const env = {
      ...process.env,
      FREESTYLE_HOME: home,
      FREESTYLE_IMAGE_PROVIDER: "openrouter",
      FREESTYLE_EVALUATOR_URL: evaluatorRelay.url,
      FREESTYLE_EVAL_CONFIRMATION_KEY: token,
      EVAL_MATRIX_IMAGE_KEY: key,
      EVAL_MATRIX_PROXY: proxy.proxyUrl,
      EVAL_MATRIX_NO_PROXY: proxy.noProxy,
    } as NodeJS.ProcessEnv;
    for (const name of Object.keys(env)) {
      if (/^(?:https?|all|no)_proxy$/i.test(name)) delete env[name];
    }
    child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        "--import",
        pathToFileURL(resolve(import.meta.dirname, "matrix-egress.ts")).href,
        resolve(import.meta.dirname, "../../apps/server/src/main.ts"),
      ],
      { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    const processHandle = child;
    await new Promise<void>((done, fail) => {
      let tail = "";
      const timer = setTimeout(() => fail(new Error("matrix_server_start_timeout")), 25_000);
      const ready = (chunk: Buffer) => {
        tail = (tail + chunk.toString()).slice(-4096);
        if (tail.includes(`listening on ${base}`)) {
          clearTimeout(timer);
          done();
        }
      };
      processHandle.stdout?.on("data", ready);
      processHandle.stderr?.on("data", ready);
      processHandle.once("error", (error) => {
        clearTimeout(timer);
        fail(error);
      });
      processHandle.once("exit", (code) => {
        clearTimeout(timer);
        fail(new Error(`matrix_server_exited:${code}`));
      });
    });
    return { home, base, token, close };
  } catch (error) {
    await close();
    throw error;
  }
}
