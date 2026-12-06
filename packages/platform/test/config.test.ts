import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/index";

const ENV_KEY = "FREESTYLE_ENV_FILE_TEST_KEY";
const tempDirs: string[] = [];

afterEach(async () => {
  delete process.env[ENV_KEY];
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("loadConfig 密钥文件", () => {
  it("自动读取 homeDir/.env", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "freestyle-config-"));
    tempDirs.push(homeDir);
    await writeFile(join(homeDir, ".env"), `${ENV_KEY}=from-file\n`, "utf8");
    delete process.env[ENV_KEY];

    const loaded = loadConfig({ homeDir });

    expect(loaded.envLoaded).toBe(true);
    expect(loaded.envPath).toBe(join(homeDir, ".env"));
    expect(process.env[ENV_KEY]).toBe("from-file");
  });

  it("已有环境变量优先于 .env", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "freestyle-config-"));
    tempDirs.push(homeDir);
    await writeFile(join(homeDir, ".env"), `${ENV_KEY}=from-file\n`, "utf8");
    process.env[ENV_KEY] = "from-shell";

    loadConfig({ homeDir });

    expect(process.env[ENV_KEY]).toBe("from-shell");
  });

  it("没有 .env 时正常加载配置", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "freestyle-config-"));
    tempDirs.push(homeDir);

    const loaded = loadConfig({ homeDir });

    expect(loaded.envLoaded).toBe(false);
    expect(loaded.config.server.port).toBe(3456);
  });
});
