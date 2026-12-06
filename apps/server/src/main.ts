import { createCloudflareImageGenerator } from "@freestyle/adapter-cloudflare-image";
import { createOpenAIImageGenerator } from "@freestyle/adapter-openai-image";
import { createCli } from "@freestyle/interface-cli";
import { createHttpApp } from "@freestyle/interface-http";
import fitAdvisor from "@freestyle/module-fit-advisor";
import history from "@freestyle/module-history";
import preview from "@freestyle/module-preview";
import profile from "@freestyle/module-profile";
import recommend from "@freestyle/module-recommend";
import apparel from "@freestyle/pack-apparel";
import footwear from "@freestyle/pack-footwear";
import {
  createAssetStore,
  createLogger,
  createProviderRuntime,
  createProviderStore,
  createSqliteRepository,
  loadConfig,
  loadModules,
  openDatabase,
  platformMigrations,
  runMigrations,
} from "@freestyle/platform";
import { serve } from "@hono/node-server";
import { runCommand } from "citty";

const logger = createLogger("server");

async function main(): Promise<void> {
  const loadedConfig = loadConfig();
  const db = openDatabase(loadedConfig.databasePath);
  const assets = createAssetStore(db, loadedConfig.dataDir);
  const providerStore = createProviderStore({
    homeDir: loadedConfig.homeDir,
    config: loadedConfig.config,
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
    availablePorts: ["Repository", "ProviderRuntime"],
    ports: {
      AssetStore: assets,
      ProviderRuntime: providerRuntime,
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

  const argv = process.argv.slice(2);
  if (argv[0] && argv[0] !== "serve") {
    const cli = createCli({
      modules: loaded.modules,
      packs: loaded.packs,
      capabilities: loaded.capabilities.list(),
    });
    await runCommand(cli, { rawArgs: argv });
    return;
  }

  const app = createHttpApp({
    registry: loaded.capabilities,
    modules: loaded.modules,
    packs: loaded.packs,
    ctx: loaded.ctx,
    assets,
    settings: providerStore,
  });

  const { host, port } = loadedConfig.config.server;
  serve({ fetch: app.fetch, hostname: host, port });
  logger.info(`listening http://${host}:${port}`, {
    config: loadedConfig.configPath,
    database: loadedConfig.databasePath,
  });
}

void main().catch((error) => {
  logger.error("startup_failed", error);
  process.exitCode = 1;
});
