import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "@freestyle/core";
import { parse as parseToml } from "smol-toml";

export const Config = z.object({
  server: z
    .object({
      host: z.string().default("127.0.0.1"),
      port: z.number().int().min(1).max(65535).default(3456),
    })
    .default({ host: "127.0.0.1", port: 3456 }),
  storage: z
    .object({
      dataDir: z.string().optional(),
      databaseFile: z.string().default("freestyle.db"),
    })
    .default({ databaseFile: "freestyle.db" }),
  modules: z.object({ enabled: z.array(z.string()).default([]) }).default({ enabled: [] }),
  packs: z.object({ enabled: z.array(z.string()).default([]) }).default({ enabled: [] }),
});
export type Config = z.infer<typeof Config>;

export interface LoadedConfig {
  readonly config: Config;
  readonly homeDir: string;
  readonly dataDir: string;
  readonly databasePath: string;
  readonly configPath: string;
}

export interface LoadConfigOptions {
  readonly homeDir?: string;
  readonly configPath?: string;
}

export function loadConfig(options: LoadConfigOptions = {}): LoadedConfig {
  const homeDir = options.homeDir ?? process.env.FREESTYLE_HOME ?? join(homedir(), ".my-freestyle");
  const configPath = options.configPath ?? join(homeDir, "config.toml");

  let raw: unknown = {};
  if (existsSync(configPath)) {
    raw = parseToml(readFileSync(configPath, "utf8"));
  }

  const config = Config.parse(raw);
  const dataDir = config.storage.dataDir ? resolve(homeDir, config.storage.dataDir) : homeDir;
  mkdirSync(dataDir, { recursive: true });

  const databasePath = resolve(dataDir, config.storage.databaseFile);
  mkdirSync(dirname(databasePath), { recursive: true });

  return { config, homeDir, dataDir, databasePath, configPath };
}
