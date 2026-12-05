import type {
  AnyCapability,
  CapabilityDescriptor,
  CapabilityRegistry,
  CategoryPack,
  Ctx,
  EventHandler,
  Logger,
  PackRegistry,
} from "@freestyle/core";

export class CapabilityRegistryImpl implements CapabilityRegistry {
  private readonly capabilities = new Map<string, AnyCapability>();

  register(capability: AnyCapability): void {
    if (this.capabilities.has(capability.id)) {
      throw new Error(`capability_duplicate:${capability.id}`);
    }
    this.capabilities.set(capability.id, capability);
  }

  get(id: string): AnyCapability | undefined {
    return this.capabilities.get(id);
  }

  list(): CapabilityDescriptor[] {
    return [...this.capabilities.values()].map((capability) => ({
      id: capability.id,
      risk: capability.risk,
    }));
  }

  async call(id: string, input: unknown, ctx: Ctx): Promise<unknown> {
    const capability = this.capabilities.get(id);
    if (!capability) {
      throw new Error(`capability_not_found:${id}`);
    }

    const parsedInput = capability.input.safeParse(input);
    if (!parsedInput.success) {
      throw new Error(`capability_input_invalid:${id}: ${parsedInput.error.message}`);
    }

    const result = await capability.handler(parsedInput.data, ctx);
    const parsedOutput = capability.output.safeParse(result);
    if (!parsedOutput.success) {
      throw new Error(`capability_output_invalid:${id}: ${parsedOutput.error.message}`);
    }
    return parsedOutput.data;
  }
}

export class PackRegistryImpl implements PackRegistry {
  private readonly packs = new Map<string, CategoryPack>();

  register(pack: CategoryPack): void {
    if (this.packs.has(pack.id)) {
      throw new Error(`pack_duplicate:${pack.id}`);
    }
    this.packs.set(pack.id, pack);
  }

  get(id: string): CategoryPack | undefined {
    return this.packs.get(id);
  }

  list(): readonly CategoryPack[] {
    return [...this.packs.values()];
  }
}

export class EventBus {
  private readonly handlers = new Map<string, EventHandler[]>();

  constructor(private readonly logger: Logger) {}

  on(eventName: string, handler: EventHandler): void {
    const existing = this.handlers.get(eventName);
    if (existing) {
      existing.push(handler);
    } else {
      this.handlers.set(eventName, [handler]);
    }
  }

  async emit(eventName: string, payload: unknown): Promise<void> {
    for (const handler of this.handlers.get(eventName) ?? []) {
      try {
        await handler(payload);
      } catch (error) {
        this.logger.error(`event_handler_failed:${eventName}`, error);
      }
    }
  }
}
