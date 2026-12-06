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
  createSqliteRepository,
  listImageProviders,
  loadConfig,
  loadModules,
  openDatabase,
  platformMigrations,
  resolveImageProvider,
  runMigrations,
} from "@freestyle/platform";
import { serve } from "@hono/node-server";
import { runCommand } from "citty";

const logger = createLogger("server");

async function main(): Promise<void> {
  const loadedConfig = loadConfig();
  const db = openDatabase(loadedConfig.databasePath);
  const assets = createAssetStore(db, loadedConfig.dataDir);
  const providers = listImageProviders(loadedConfig.config);
  const activeProvider = resolveImageProvider(loadedConfig.config);
  const imageGenerator = activeProvider?.apiKey
    ? createOpenAIImageGenerator({
        id: activeProvider.id,
        label: activeProvider.label,
        baseURL: activeProvider.baseURL,
        model: activeProvider.model,
        apiKey: activeProvider.apiKey,
        mode: activeProvider.mode,
        referenceField: activeProvider.referenceField,
        size: activeProvider.size,
        extra: activeProvider.extra,
      })
    : undefined;

  logger.info(
    imageGenerator ? `image_provider_enabled ${imageGenerator.id}` : "image_provider_unconfigured",
    {
      envFile: loadedConfig.envLoaded ? loadedConfig.envPath : undefined,
      providers: providers.map((provider) => ({
        id: provider.id,
        model: provider.model,
        configured: provider.configured,
        apiKeyEnv: provider.apiKeyEnv,
      })),
    },
  );

  const loaded = loadModules({
    modules: [profile, history, fitAdvisor, preview, recommend],
    packs: [apparel, footwear],
    enabledModules: loadedConfig.config.modules.enabled,
    enabledPacks: loadedConfig.config.packs.enabled,
    availablePorts: ["Repository"],
    ports: {
      AssetStore: assets,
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
