import { createCli } from "@freestyle/interface-cli";
import { createHttpApp } from "@freestyle/interface-http";
import fitAdvisor from "@freestyle/module-fit-advisor";
import history from "@freestyle/module-history";
import profile from "@freestyle/module-profile";
import apparel from "@freestyle/pack-apparel";
import footwear from "@freestyle/pack-footwear";
import {
  createLogger,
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
  const loaded = loadModules({
    modules: [profile, history, fitAdvisor],
    packs: [apparel, footwear],
    enabledModules: loadedConfig.config.modules.enabled,
    enabledPacks: loadedConfig.config.packs.enabled,
    availablePorts: [],
    logger,
  });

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

  const db = openDatabase(loadedConfig.databasePath);
  runMigrations(
    db,
    [{ id: "platform", migrations: platformMigrations }, ...loaded.migrations],
    logger,
  );

  const app = createHttpApp({
    registry: loaded.capabilities,
    modules: loaded.modules,
    packs: loaded.packs,
    ctx: loaded.ctx,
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
