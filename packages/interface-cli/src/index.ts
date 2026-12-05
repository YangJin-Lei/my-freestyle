import type { CapabilityDescriptor } from "@freestyle/core";
import type { ModuleInfo, PackInfo } from "@freestyle/platform";
import { defineCommand } from "citty";

export interface CliDeps {
  readonly modules: readonly ModuleInfo[];
  readonly packs: readonly PackInfo[];
  readonly capabilities: readonly CapabilityDescriptor[];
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

  return defineCommand({
    meta: {
      name: "freestyle",
      version: "0.1.0",
      description: "本地优先的个人风格与选型助手",
    },
    subCommands: {
      info,
    },
  });
}
