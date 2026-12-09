import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DATA_CLASSES as CLOUDFLARE_IMAGE_DATA_CLASSES,
  createCloudflareImageGenerator,
} from "@freestyle/adapter-cloudflare-image";
import {
  createOpenAIImageGenerator,
  DATA_CLASSES as OPENAI_IMAGE_DATA_CLASSES,
} from "@freestyle/adapter-openai-image";
import { createCli } from "@freestyle/interface-cli";
import { createHttpApp } from "@freestyle/interface-http";
import { serveMcpStdio } from "@freestyle/interface-mcp";
import fitAdvisor from "@freestyle/module-fit-advisor";
import history from "@freestyle/module-history";
import preview from "@freestyle/module-preview";
import profile from "@freestyle/module-profile";
import recommend from "@freestyle/module-recommend";
import apparel from "@freestyle/pack-apparel";
import footwear from "@freestyle/pack-footwear";
import {
  createAssetStore,
  createAuditingFetch,
  createConfirmationIssuer,
  createJobStore,
  createLogger,
  createProviderRuntime,
  clearServerLock,
  createProviderStore,
  createSqliteRepository,
  exportData,
  loadConfig,
  loadModules,
  openDatabase,
  platformMigrations,
  runMigrations,
  wipeData,
  writeServerLock,
} from "@freestyle/platform";
import { serve } from "@hono/node-server";
import { runCommand } from "citty";

const logger = createLogger("server");

async function main(): Promise<void> {
  const loadedConfig = loadConfig();
  const db = openDatabase(loadedConfig.databasePath);
  const assets = createAssetStore(db, loadedConfig.dataDir);
  const jobStore = createJobStore(db);
  const providerStore = createProviderStore({
    homeDir: loadedConfig.homeDir,
    config: loadedConfig.config,
    fetch: createAuditingFetch(db, {
      adapter: "provider-test",
      dataClasses: [],
      log: (message, detail) => logger.info(message, detail),
    }),
  });

  const providerRuntime = createProviderRuntime({
    store: providerStore,
    createImageGenerator: (provider) => {
      const common = {
        id: provider.id,
        label: provider.label,
        baseURL: provider.baseURL,
        model: provider.model,
        apiKey: provider.apiKey,
        size: provider.size,
        extra: provider.extra,
        fetch: createAuditingFetch(db, {
          adapter: provider.id,
          dataClasses: [
            ...(provider.flavor === "cloudflare"
              ? CLOUDFLARE_IMAGE_DATA_CLASSES
              : OPENAI_IMAGE_DATA_CLASSES),
          ],
          log: (message, detail) => logger.info(message, detail),
        }),
        jobs: jobStore,
      };
      return provider.flavor === "cloudflare"
        ? createCloudflareImageGenerator(common)
        : createOpenAIImageGenerator({
            ...common,
            mode: provider.mode,
            referenceField: provider.referenceField,
          });
    },
  });
  const imageGenerator = providerRuntime.image();

  logger.info(
    imageGenerator ? `image_provider_enabled ${imageGenerator.id}` : "image_provider_unconfigured",
    {
      envFile: loadedConfig.envLoaded ? loadedConfig.envPath : undefined,
      secretsFile: providerStore.secretsPath,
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
    modules: [profile, history, fitAdvisor, preview, recommend],
    packs: [apparel, footwear],
    enabledModules: loadedConfig.config.modules.enabled,
    enabledPacks: loadedConfig.config.packs.enabled,
    availablePorts: ["Repository", "ProviderRuntime", "JobStore"],
    ports: {
      AssetStore: assets,
      ProviderRuntime: providerRuntime,
      JobStore: jobStore,
      ...(imageGenerator ? { ImageGenerator: imageGenerator } : {}),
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
    webDist: existsSync(join(webDist, "index.html")) ? webDist : undefined,
  });

  const { host, port } = loadedConfig.config.server;
  writeServerLock(loadedConfig.dataDir);
  const server = serve({ fetch: app.fetch, hostname: host, port });
  logger.info(`listening http://${host}:${port}`, {
    config: loadedConfig.configPath,
    database: loadedConfig.databasePath,
    webDist: existsSync(join(webDist, "index.html")) ? webDist : undefined,
  });

  let shuttingDown = false;
  const closeDb = (): void => {
    try {
      db.close();
    } catch {
      // 重复关闭或已损坏时仍要退出进程。
    }
  };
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
