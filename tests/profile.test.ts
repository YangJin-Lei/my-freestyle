import { describe, expect, it } from "vitest";
import type { Logger } from "../packages/core/src/index";
import profile from "../packages/module-profile/src/index";
import {
  createSqliteRepository,
  loadModules,
  openDatabase,
  platformMigrations,
  runMigrations,
} from "../packages/platform/src/index";

const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function setup() {
  const db = openDatabase(":memory:");
  const loaded = loadModules({
    modules: [profile],
    packs: [],
    availablePorts: ["Repository"],
    createRepository: (_moduleId, tablePrefix) => createSqliteRepository(db, tablePrefix),
    logger: silentLogger,
  });
  runMigrations(
    db,
    [{ id: "platform", migrations: platformMigrations }, ...loaded.migrations],
    silentLogger,
  );
  return { db, loaded };
}

describe("profile 持久化", () => {
  it("写入后按域读取", async () => {
    const { db, loaded } = setup();

    const updated = await loaded.capabilities.call(
      "profile.update",
      { domain: "body", data: { heightCm: 175, weightKg: 68 } },
      loaded.ctx,
    );
    expect(updated).toEqual({ body: { heightCm: 175, weightKg: 68 } });

    const view = await loaded.capabilities.call("profile.get", {}, loaded.ctx);
    expect(view).toEqual({ body: { heightCm: 175, weightKg: 68 } });
    db.close();
  });

  it("可只读取请求的域", async () => {
    const { db, loaded } = setup();

    await loaded.capabilities.call(
      "profile.update",
      { domain: "body", data: { heightCm: 175, weightKg: 68 } },
      loaded.ctx,
    );
    await loaded.capabilities.call(
      "profile.update",
      { domain: "foot", data: { lengthMm: 250 } },
      loaded.ctx,
    );

    const view = await loaded.capabilities.call("profile.get", { domains: ["foot"] }, loaded.ctx);
    expect(view).toEqual({ foot: { lengthMm: 250 } });
    db.close();
  });

  it("拒绝不符合域 schema 的数据", async () => {
    const { db, loaded } = setup();

    await expect(
      loaded.capabilities.call(
        "profile.update",
        { domain: "body", data: { heightCm: 0, weightKg: 68 } },
        loaded.ctx,
      ),
    ).rejects.toThrow(/profile_data_invalid:body/);
    db.close();
  });

  it("head_face 域完整持久化菱形脸与发型扩展字段", async () => {
    const { db, loaded } = setup();

    const headFace = {
      faceShape: "diamond",
      headCircumferenceCm: 56,
      hairDensity: "sparse",
      hairTexture: "fine_soft",
      hairline: "receding_m",
      crownHeight: "flat",
    };

    const updated = await loaded.capabilities.call(
      "profile.update",
      { domain: "head_face", data: headFace },
      loaded.ctx,
    );
    expect(updated).toEqual({ head_face: headFace });

    const view = await loaded.capabilities.call(
      "profile.get",
      { domains: ["head_face"] },
      loaded.ctx,
    );
    expect(view).toEqual({ head_face: headFace });
    db.close();
  });
});
