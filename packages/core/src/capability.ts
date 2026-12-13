import type { z } from "zod";

export type RiskLevel = "read" | "write" | "side_effect";

export interface Logger {
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
}

export interface Ctx {
  call(capabilityId: string, input: unknown): Promise<unknown>;
  emit(eventName: string, payload: unknown): void;
  now(): Date;
}

export interface Capability<
  I extends z.ZodTypeAny = z.ZodTypeAny,
  O extends z.ZodTypeAny = z.ZodTypeAny,
  R extends RiskLevel = RiskLevel,
> {
  readonly id: string;
  readonly risk: R;
  readonly input: I;
  readonly output: O;
  readonly handler: (input: z.infer<I>, ctx: Ctx) => z.infer<O> | Promise<z.infer<O>>;
}

export type AnyCapability = Capability<z.ZodTypeAny, z.ZodTypeAny>;

export interface EventDefinition<S extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly name: string;
  readonly version: number;
  readonly payload: S;
}

export type EventHandler = (payload: unknown) => void | Promise<void>;

export function defineCapability<
  I extends z.ZodTypeAny,
  O extends z.ZodTypeAny,
  R extends RiskLevel,
>(capability: Capability<I, O, R>): Capability<I, O, R> {
  return capability;
}

export function defineEvent<S extends z.ZodTypeAny>(event: EventDefinition<S>): EventDefinition<S> {
  return event;
}
