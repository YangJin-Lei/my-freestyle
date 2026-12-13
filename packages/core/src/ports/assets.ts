import type { AssetInfo } from "../models/asset";

export type { AssetInfo };

export interface StoredAsset {
  readonly info: AssetInfo;
  readonly bytes: Uint8Array;
}

export interface AssetStore {
  put(bytes: Uint8Array, mime: string): Promise<AssetInfo>;
  get(id: string): Promise<StoredAsset | undefined>;
}
