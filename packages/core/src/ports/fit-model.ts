import type { FitQuery, FitResult } from "../models/fit";

export interface FitSample {
  readonly offerId: string;
  readonly category: string;
  readonly inputs: Record<string, number>;
  readonly actual: string;
}

export interface ModelRef {
  readonly id: string;
  readonly version: string;
}

export interface FitPrediction {
  readonly result: FitResult;
  readonly model: ModelRef;
}

export interface FitModel {
  train(samples: readonly FitSample[]): Promise<ModelRef>;
  predict(model: ModelRef, query: FitQuery): Promise<FitPrediction>;
}
