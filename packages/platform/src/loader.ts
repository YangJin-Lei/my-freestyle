import {
  type AnyCapability,
  type Ctx,
  type EventHandler,
  type Filter,
  type Logger,
  type ModuleDefinition,
  ModuleManifest,
  type ModuleRegistrar,
  type PackDefinition,
  PackManifest,
  type PortRegistry,
  type Repository,
  type Scorer,
} from "@freestyle/core";
import { createCtx } from "./ctx";
import { createLogger } from "./logger";
import type { MigrationSource } from "./migrations";
import { CapabilityRegistryImpl, EventBus, PackRegistryImpl } from "./registry";
import { unavailableRepository } from "./repository";

export interface ModuleInfo {
  readonly id: string;
  readonly version: string;
  readonly description?: string;
}

export interface PackInfo {
  readonly id: string;
  readonly version: string;
  readonly description?: string;
  readonly parent?: string;
}

export interface LoadedModules {
  readonly modules: readonly ModuleInfo[];
  readonly packs: readonly PackInfo[];
  readonly capabilities: CapabilityRegistryImpl;
  readonly packsRegistry: PackRegistryImpl;
  readonly events: EventBus;
  readonly ctx: Ctx;
  readonly migrations: readonly MigrationSource[];
  readonly scorers: readonly Scorer[];
  readonly filters: readonly Filter[];
}

export interface LoadModulesOptions {
  readonly modules: readonly ModuleDefinition[];
  readonly packs: readonly PackDefinition[];
  readonly enabledModules?: readonly string[];
  readonly enabledPacks?: readonly string[];
  readonly availablePorts?: readonly string[];
  readonly ports?: Readonly<Record<string, unknown>>;
  readonly createRepository?: (moduleId: string, tablePrefix: string) => Repository;
  readonly logger?: Logger;
}

function assertUnique(definitions: readonly { manifest: { id: string } }[], kind: string): void {
  const seen = new Set<string>();
  for (const definition of definitions) {
    const id = definition.manifest.id;
    if (seen.has(id)) {
      throw new Error(`${kind}_duplicate:${id}`);
    }
    seen.add(id);
  }
}

function selectEnabled<T extends { manifest: { id: string } }>(
  definitions: readonly T[],
  enabled: readonly string[] | undefined,
  kind: string,
): T[] {
  const byId = new Map(definitions.map((definition) => [definition.manifest.id, definition]));
  if (!enabled || enabled.length === 0) {
    return [...byId.values()];
  }
  return enabled.map((id) => {
    const definition = byId.get(id);
    if (!definition) {
      throw new Error(`${kind}_not_found:${id}`);
    }
    return definition;
  });
}

function resolveRepository(
  definition: ModuleDefinition,
  createRepository: LoadModulesOptions["createRepository"],
): Repository {
  const manifest = definition.manifest;
  if (!manifest.requires.ports.includes("Repository")) {
    return unavailableRepository(manifest.id);
  }
  const tablePrefix = manifest.storage?.tablePrefix;
  if (!tablePrefix) {
    throw new Error(`module_storage_missing:${manifest.id}`);
  }
  if (!createRepository) {
    throw new Error(`repository_factory_missing:${manifest.id}`);
  }
  return createRepository(manifest.id, tablePrefix);
}

export function loadModules(options: LoadModulesOptions): LoadedModules {
  const logger = options.logger ?? createLogger("loader");
  assertUnique(options.modules, "module");
  assertUnique(options.packs, "pack");

  const selectedModules = selectEnabled(options.modules, options.enabledModules, "module");
  const selectedPacks = selectEnabled(options.packs, options.enabledPacks, "pack");

  for (const definition of selectedModules) {
    const parsed = ModuleManifest.safeParse(definition.manifest);
    if (!parsed.success) {
      throw new Error(`module_manifest_invalid:${definition.manifest.id}: ${parsed.error.message}`);
    }
  }

  for (const definition of selectedPacks) {
    const parsed = PackManifest.safeParse(definition.manifest);
    if (!parsed.success) {
      throw new Error(`pack_manifest_invalid:${definition.manifest.id}: ${parsed.error.message}`);
    }
    if (definition.pack.id !== parsed.data.id) {
      throw new Error(`pack_id_mismatch:${parsed.data.id}:${definition.pack.id}`);
    }
    const declared = [...parsed.data.requires.domains].sort().join("|");
    const provided = [...definition.pack.requiredDomains].sort().join("|");
    if (declared !== provided) {
      throw new Error(`pack_domains_mismatch:${parsed.data.id}`);
    }
  }

  const collectedCapabilities: AnyCapability[] = [];
  const collectedHandlers: { name: string; handler: EventHandler }[] = [];
  const collectedScorers: Scorer[] = [];
  const collectedFilters: Filter[] = [];

  const packsRegistry = new PackRegistryImpl();
  const portValues = new Map<string, unknown>(Object.entries(options.ports ?? {}));
  const portRegistry: PortRegistry = {
    get: <T>(name: string): T | undefined => portValues.get(name) as T | undefined,
  };
  for (const definition of selectedPacks) {
    packsRegistry.register(definition.pack);
  }
  for (const definition of selectedPacks) {
    const parent = definition.pack.parent;
    if (parent && !packsRegistry.get(parent)) {
      throw new Error(`pack_parent_missing:${definition.pack.id}:${parent}`);
    }
  }

  const createRegistrar = (definition: ModuleDefinition): ModuleRegistrar => ({
    repository: resolveRepository(definition, options.createRepository),
    packs: packsRegistry,
    ports: portRegistry,
    capability(capability: AnyCapability): void {
      collectedCapabilities.push(capability);
    },
    on(eventName: string, handler: EventHandler): void {
      collectedHandlers.push({ name: eventName, handler });
    },
    scorer(scorer: Scorer): void {
      collectedScorers.push(scorer);
    },
    filter(filter: Filter): void {
      collectedFilters.push(filter);
    },
  });

  for (const definition of selectedModules) {
    definition.register(createRegistrar(definition));
  }

  const capabilities = new CapabilityRegistryImpl();
  for (const capability of collectedCapabilities) {
    capabilities.register(capability);
  }

  const availablePorts = new Set([...(options.availablePorts ?? []), ...portValues.keys()]);
  for (const definition of selectedModules) {
    for (const port of definition.manifest.requires.ports) {
      if (!availablePorts.has(port)) {
        throw new Error(`module_port_missing:${definition.manifest.id}:${port}`);
      }
    }
    for (const port of definition.manifest.requires.optionalPorts) {
      if (!availablePorts.has(port)) {
        logger.warn(`module_optional_port_missing ${definition.manifest.id}:${port}`);
      }
    }
    for (const capabilityId of definition.manifest.requires.capabilities) {
      if (!capabilities.get(capabilityId)) {
        throw new Error(`capability_missing:${capabilityId}`);
      }
    }
  }

  const events = new EventBus(logger);
  for (const entry of collectedHandlers) {
    events.on(entry.name, entry.handler);
  }

  const modules: ModuleInfo[] = selectedModules.map((definition) => ({
    id: definition.manifest.id,
    version: definition.manifest.version,
    description: definition.manifest.description,
  }));
  const packs: PackInfo[] = selectedPacks.map((definition) => ({
    id: definition.manifest.id,
    version: definition.manifest.version,
    description: definition.manifest.description,
    parent: definition.manifest.parent,
  }));

  const migrations: MigrationSource[] = selectedModules
    .filter((definition) => (definition.migrations?.length ?? 0) > 0)
    .map((definition) => ({
      id: definition.manifest.id,
      migrations: definition.migrations ?? [],
    }));

  return {
    modules,
    packs,
    capabilities,
    packsRegistry,
    events,
    ctx: createCtx(capabilities, events),
    migrations,
    scorers: collectedScorers,
    filters: collectedFilters,
  };
}
