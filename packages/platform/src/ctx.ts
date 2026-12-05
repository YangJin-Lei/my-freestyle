import type { Ctx } from "@freestyle/core";
import type { CapabilityRegistryImpl, EventBus } from "./registry";

export function createCtx(registry: CapabilityRegistryImpl, events: EventBus): Ctx {
  const ctx: Ctx = {
    call: (capabilityId, input) => registry.call(capabilityId, input, ctx),
    emit: (eventName, payload) => {
      void events.emit(eventName, payload);
    },
    now: () => new Date(),
  };
  return ctx;
}
