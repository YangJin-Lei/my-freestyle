import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPythonFitModel } from "@freestyle/adapter-fit-python";
import { createCli } from "@freestyle/interface-cli";
import { createHttpApp } from "@freestyle/interface-http";
import { serveMcpStdio } from "@freestyle/interface-mcp";
import fitAdvisor from "@freestyle/module-fit-advisor";
import history from "@freestyle/module-history";
import itemParser from "@freestyle/module-item-parser";
import { createPreviewModule } from "@freestyle/module-preview";
import profile from "@freestyle/module-profile";
import recommend from "@freestyle/module-recommend";
import valueScore from "@freestyle/module-value-score";
import wardrobe from "@freestyle/module-wardrobe";
import apparel from "@freestyle/pack-apparel";
import footwear from "@freestyle/pack-footwear";
import hair from "@freestyle/pack-hair";
import {
  clearServerLock,
  createAssetStore,
  createAuditingFetch,
  createConfirmationIssuer,
  createDynamicLLMProxy,
  createJobStore,
  createLogger,
  createProviderRuntime,
  createProviderStore,
  createSqliteRepository,
  exportData,
  loadConfig,
  loadModules,
  openDatabase,
  platformMigrations,
  resolveOutboundFetch,
  runMigrations,
  wipeData,
  writeServerLock,
} from "@freestyle/platform";
import { serve } from "@hono/node-server";
import { runCommand } from "citty";
import { createFitEvaluator } from "./adapters/fit-evaluator";
import { createVideoGenAdapter } from "./adapters/video-gen";
import { buildImageGenerator } from "./image-factory";
import { buildLLMProvider } from "./llm-factory";

const logger = createLogger("server");

async function main(): Promise<void> {
  const loadedConfig = loadConfig();
  const outboundProxy = resolveOutboundFetch({
    env: process.env,
    config: loadedConfig.config,
  });
  if (outboundProxy.proxyOrigin) {
    logger.info(`Outbound proxy enabled: ${outboundProxy.proxyOrigin}`);
  }
  const db = openDatabase(loadedConfig.databasePath);
  const assets = createAssetStore(db, loadedConfig.dataDir);
  const jobStore = createJobStore(db);
  const evaluator = createFitEvaluator(loadedConfig.config.evaluator);
  const video = createVideoGenAdapter(loadedConfig.config.video, {
    env: process.env,
    fetch: createAuditingFetch(db, {
      adapter: "video-i2v",
      dataClasses: ["photos", "product_images"],
      baseFetch: outboundProxy.fetch,
      log: (message, detail) => logger.info(message, detail),
    }),
  });
  const configuredScenesDir =
    process.env.FREESTYLE_SCENES_DIR?.trim() || loadedConfig.config.scenes.dir?.trim();
  const preview = createPreviewModule({
    scenesDir:
      configuredScenesDir && resolve(dirname(loadedConfig.configPath), configuredScenesDir),
  });
  const providerStore = createProviderStore({
    homeDir: loadedConfig.homeDir,
    config: loadedConfig.config,
    fetch: createAuditingFetch(db, {
      adapter: "provider-test",
      dataClasses: [],
      baseFetch: outboundProxy.fetch,
      log: (message, detail) => logger.info(message, detail),
    }),
  });

  const providerRuntime = createProviderRuntime({
    store: providerStore,
    createImageGenerator: (provider) =>
      buildImageGenerator(provider, {
        assets,
        jobStore,
        createAuditedFetch: (adapter, dataClasses) =>
          createAuditingFetch(db, {
            adapter,
            dataClasses: [...dataClasses],
            baseFetch: outboundProxy.fetch,
            log: (message, detail) => logger.info(message, detail),
          }),
      }),
    createLLMProvider: (provider) =>
      buildLLMProvider(provider, {
        assets,
        createAuditedFetch: (adapter, dataClasses) =>
          createAuditingFetch(db, {
            adapter,
            dataClasses: [...dataClasses],
            baseFetch: outboundProxy.fetch,
            log: (message, detail) => logger.info(message, detail),
          }),
      }),
  });
  const imageGenerator = providerRuntime.image();
  const initialLlm = providerRuntime.llm();
  const urlParserFetch = createAuditingFetch(db, {
    adapter: "item-parser-url",
    dataClasses: ["product_images"],
    baseFetch: outboundProxy.fetch,
    log: (message, detail) => logger.info(message, detail),
  });

  const pythonFitUrl = process.env.PYTHON_FIT_URL?.trim();
  const pythonFitStdio = process.env.PYTHON_FIT_STDIO?.trim();
  const defaultPythonScript = join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../workers/fit-model-python/server.py",
  );
  const fitModel = pythonFitUrl
    ? createPythonFitModel({
        mode: "http",
        baseURL: pythonFitUrl,
        fetch: createAuditingFetch(db, {
          adapter: "fit-python",
          dataClasses: ["body_metrics", "purchase_history"],
          baseFetch: outboundProxy.fetch,
          log: (message, detail) => logger.info(message, detail),
        }),
      })
    : pythonFitStdio && pythonFitStdio !== "0" && pythonFitStdio.toLowerCase() !== "false"
      ? createPythonFitModel({
          mode: "stdio",
          pythonPath: process.env.PYTHON_PATH?.trim() || undefined,
          scriptPath:
            pythonFitStdio === "1" || pythonFitStdio.toLowerCase() === "true"
              ? defaultPythonScript
              : pythonFitStdio,
        })
      : undefined;

  logger.info(
    imageGenerator ? `image_provider_enabled ${imageGenerator.id}` : "image_provider_unconfigured",
    {
      envFile: loadedConfig.envLoaded ? loadedConfig.envPath : undefined,
      secretsFile: providerStore.secretsPath,
      llmEnabled: Boolean(initialLlm),
      providers: providerStore.list().map((provider) => ({
        id: provider.id,
        kind: provider.kind,
        model: provider.model,
        configured: provider.configured,
        source: provider.source,
      })),
    },
  );

  const loaded = loadModules({
    modules: [profile, history, fitAdvisor, preview, recommend, wardrobe, itemParser, valueScore],
    packs: [apparel, footwear, hair],
    enabledModules: loadedConfig.config.modules.enabled,
    enabledPacks: loadedConfig.config.packs.enabled,
    availablePorts: [
      "Repository",
      "ProviderRuntime",
      "JobStore",
      "AssetStore",
      "Fetch",
      "FitEvaluatorPort",
      ...(video ? ["VideoGenPort"] : []),
      ...(initialLlm ? ["LLMProvider"] : []),
      ...(fitModel ? ["FitModel"] : []),
    ],
    ports: {
      AssetStore: assets,
      ProviderRuntime: providerRuntime,
      JobStore: jobStore,
      Fetch: urlParserFetch,
      ...(video ? { VideoGenPort: video } : {}),
      ...(evaluator ? { FitEvaluatorPort: evaluator } : {}),
      ...(imageGenerator ? { ImageGenerator: imageGenerator } : {}),
      ...(initialLlm ? { LLMProvider: createDynamicLLMProxy(providerRuntime) } : {}),
      ...(fitModel ? { FitModel: fitModel } : {}),
    },
    createRepository: (_moduleId, tablePrefix) => createSqliteRepository(db, tablePrefix),
    logger,
  });
  runMigrations(
    db,
    [{ id: "platform", migrations: platformMigrations }, ...loaded.migrations],
    logger,
  );
  const interrupted = await jobStore.failInterrupted();
  if (interrupted > 0) {
    logger.warn(`jobs_interrupted ${interrupted}`);
  }

  const argv = process.argv.slice(2);
  if (argv[0] === "mcp") {
    serveMcpStdio({ registry: loaded.capabilities, ctx: loaded.ctx });
    return;
  }
  if (argv[0] && argv[0] !== "serve") {
    const cli = createCli({
      modules: loaded.modules,
      packs: loaded.packs,
      capabilities: loaded.capabilities.list(),
      exportData: (outDir) => exportData(db, loadedConfig.dataDir, outDir),
      wipeData: async () => {
        db.close();
        return wipeData(loadedConfig.databasePath, loadedConfig.dataDir);
      },
    });
    await runCommand(cli, { rawArgs: argv });
    return;
  }

  const webDist = join(dirname(fileURLToPath(import.meta.url)), "../../web/dist");
  const app = createHttpApp({
    registry: loaded.capabilities,
    modules: loaded.modules,
    packs: loaded.packs,
    ctx: loaded.ctx,
    assets,
    settings: providerStore,
    confirmations: createConfirmationIssuer(),
    evalConfirmationKey: process.env.FREESTYLE_EVAL_CONFIRMATION_KEY?.trim(),
    logger,
    webDist: existsSync(join(webDist, "index.html")) ? webDist : undefined,
  });

  const { host, port } = loadedConfig.config.server;
  let shuttingDown = false;
  const closeDb = (): void => {
    try {
      db.close();
    } catch {
      // 重复关闭或已损坏时仍要退出进程。
    }
  };

  writeServerLock(loadedConfig.dataDir);
  const server = serve({ fetch: app.fetch, hostname: host, port }, () => {
    logger.info(`listening on http://${host}:${port}`, {
      config: loadedConfig.configPath,
      database: loadedConfig.databasePath,
      webDist: existsSync(join(webDist, "index.html")) ? webDist : undefined,
    });
  });
  server.on("error", (error) => {
    logger.error("server_listen_failed", { host, port, error: String(error) });
    clearServerLock(loadedConfig.dataDir);
    closeDb();
    process.exitCode = 1;
  });

  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info(`shutting_down ${signal}`);
    const forceTimer = setTimeout(() => {
      logger.warn("shutdown_timeout");
      clearServerLock(loadedConfig.dataDir);
      closeDb();
      process.exit(1);
    }, 3000);
    forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      clearServerLock(loadedConfig.dataDir);
      closeDb();
      process.exit(0);
    });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("unhandledRejection", (reason) => {
    logger.error("unhandled_rejection", reason);
  });
  process.on("uncaughtException", (error) => {
    logger.error("uncaught_exception", error);
    process.exitCode = 1;
  });
}

void main().catch((error) => {
  logger.error("startup_failed", error);
  process.exitCode = 1;
});
