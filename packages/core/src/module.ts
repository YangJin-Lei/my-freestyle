import { z } from "zod";
import type { AnyCapability, EventHandler } from "./capability";
import type { Filter, Scorer } from "./pipeline";
import type { Repository } from "./ports/repository";
import type { PackRegistry } from "./registry";

export const ModuleManifest = z.object({
  kind: z.literal("module"),
  id: z.string().regex(/^[a-z][a-z0-9_]*$/),
  version: z.string().min(1),
  apiVersion: z.string().min(1),
  description: z.string().optional(),
  requires: z
    .object({
      ports: z.array(z.string()).default([]),
      optionalPorts: z.array(z.string()).default([]),
      capabilities: z.array(z.string()).default([]),
    })
    .default({ ports: [], optionalPorts: [], capabilities: [] }),
  events: z
    .object({
      subscribes: z.array(z.string()).default([]),
      publishes: z.array(z.string()).default([]),
    })
    .default({ subscribes: [], publishes: [] }),
  storage: z.object({ tablePrefix: z.string().min(1) }).optional(),
});
export type ModuleManifest = z.infer<typeof ModuleManifest>;

export interface SqlMigration {
  readonly version: number;
  readonly up: readonly string[];
}

export interface PortRegistry {
  get<T = unknown>(name: string): T | undefined;
}

export interface ModuleRegistrar {
  readonly repository: Repository;
  readonly packs: PackRegistry;
  readonly ports: PortRegistry;
  capability(capability: AnyCapability): void;
  on(eventName: string, handler: EventHandler): void;
  scorer(scorer: Scorer): void;
  filter(filter: Filter): void;
}

export interface ModuleDefinition {
  readonly manifest: ModuleManifest;
  register(registrar: ModuleRegistrar): void;
  readonly migrations?: readonly SqlMigration[];
}

export function defineModule<M extends ModuleDefinition>(definition: M): M {
  return definition;
}
