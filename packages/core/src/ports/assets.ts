export interface AssetInfo {
  readonly id: string;
  readonly mime: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly createdAt: string;
  readonly url: string;
}

export interface StoredAsset {
  readonly info: AssetInfo;
  readonly bytes: Uint8Array;
}

export interface AssetStore {
  put(bytes: Uint8Array, mime: string): Promise<AssetInfo>;
  get(id: string): Promise<StoredAsset | undefined>;
}
