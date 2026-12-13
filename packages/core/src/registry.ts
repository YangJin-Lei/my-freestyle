import type { AnyCapability, Ctx, RiskLevel } from "./capability";
import type { CategoryPack } from "./pack";

export interface CapabilityDescriptor {
  readonly id: string;
  readonly risk: RiskLevel;
}

export interface CapabilityRegistry {
  list(): CapabilityDescriptor[];
  get(id: string): AnyCapability | undefined;
  call(id: string, input: unknown, ctx: Ctx): Promise<unknown>;
}

export interface PackRegistry {
  get(id: string): CategoryPack | undefined;
  list(): readonly CategoryPack[];
}
