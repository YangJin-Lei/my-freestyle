import type { Ctx } from "./capability";
import type { Reason } from "./models/fit";

export interface Score {
  readonly value: number;
  readonly reasons: readonly Reason[];
}

export interface Filter {
  readonly id: string;
  apply(ctx: Ctx, items: readonly unknown[]): readonly unknown[] | Promise<readonly unknown[]>;
}

export interface Scorer {
  readonly id: string;
  readonly defaultWeight: number;
  score(ctx: Ctx, item: unknown): Score | Promise<Score>;
}

export function defineFilter<F extends Filter>(filter: F): F {
  return filter;
}

export function defineScorer<S extends Scorer>(scorer: S): S {
  return scorer;
}
