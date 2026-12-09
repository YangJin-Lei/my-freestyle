import { createInterface } from "node:readline";
import type { CapabilityDescriptor } from "@freestyle/core";
import type { ExportSummary, ModuleInfo, PackInfo, WipeSummary } from "@freestyle/platform";
import { defineCommand } from "citty";

export interface CliDeps {
  readonly modules: readonly ModuleInfo[];
  readonly packs: readonly PackInfo[];
  readonly capabilities: readonly CapabilityDescriptor[];
  readonly exportData?: (outDir?: string) => Promise<ExportSummary>;
  readonly wipeData?: () => Promise<WipeSummary>;
}

function confirmWipe(): Promise<boolean> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.question(
      "将删除全部用户数据（数据库、图片资产与本地导出），config 与密钥保留。输入 yes 确认：",
      (answer) => {
        rl.close();
        resolve(answer.trim().toLowerCase() === "yes");
      },
    );
  });
}

export function createCli(deps: CliDeps) {
  const info = defineCommand({
    meta: {
      name: "info",
      description: "显示已加载的模块、品类包与能力",
    },
    run() {
      console.log(`modules (${deps.modules.length})`);
      for (const module of deps.modules) {
        console.log(`  ${module.id} ${module.version} ${module.description ?? ""}`);
      }
      console.log(`packs (${deps.packs.length})`);
      for (const pack of deps.packs) {
        console.log(`  ${pack.id} ${pack.version} ${pack.description ?? ""}`);
      }
      console.log(`capabilities (${deps.capabilities.length})`);
      for (const capability of deps.capabilities) {
        console.log(`  ${capability.id} [${capability.risk}]`);
      }
    },
  });

  const exportCommand = defineCommand({
    meta: {
      name: "export",
      description: "导出全部数据（export.json + assets/）到本地目录",
    },
    args: {
      path: {
        type: "string",
        description: "输出目录，默认为 <dataDir>/exports/freestyle-export-<时间戳>",
        required: false,
      },
    },
    async run({ args }) {
      if (!deps.exportData) {
        console.error("export_unavailable");
        process.exitCode = 1;
        return;
      }
      const summary = await deps.exportData(args.path || undefined);
      console.log(`exported ${summary.path}`);
      console.log(`tables: ${summary.tables.length}, assets: ${summary.assetsCopied}`);
    },
  });

  const wipe = defineCommand({
    meta: {
      name: "wipe",
      description: "清除全部用户数据（需交互确认或 --yes）",
    },
    args: {
      yes: {
        type: "boolean",
        description: "跳过交互确认",
        required: false,
      },
    },
    async run({ args }) {
      if (!deps.wipeData) {
        console.error("wipe_unavailable");
        process.exitCode = 1;
        return;
      }
      const confirmed = args.yes === true || (await confirmWipe());
      if (!confirmed) {
        console.log("wipe_cancelled");
        return;
      }
      try {
        const summary = await deps.wipeData();
        console.log(`wiped ${summary.removed.length} paths`);
        for (const path of summary.removed) {
          console.log(`  ${path}`);
        }
        if (summary.failed.length > 0) {
          console.error("wipe_incomplete");
          for (const item of summary.failed) {
            console.error(`  ${item.path}: ${item.error}`);
          }
          process.exitCode = 1;
        }
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    },
  });

  return defineCommand({
    meta: {
      name: "freestyle",
      version: "0.1.0",
      description: "本地优先的个人风格与选型助手",
    },
    subCommands: {
      info,
      export: exportCommand,
      wipe,
    },
  });
}
