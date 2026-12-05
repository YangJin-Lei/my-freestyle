import type { FileRef } from "../models/preview";

export interface FaceAnalysis {
  readonly faceShape?: "oval" | "round" | "square" | "heart" | "long";
  readonly confidence: number;
}

export interface HairSegmentation {
  readonly mask: FileRef;
}

export interface VisionAnalyzer {
  readonly id: string;
  readonly dataLeavesDevice: false;
  analyzeFace(image: FileRef): Promise<FaceAnalysis>;
  segmentHair(image: FileRef): Promise<HairSegmentation>;
}
