export interface StudioOverlayLayer {
  readonly id: string;
  readonly itemId?: string;
  readonly name: string;
  readonly category: string;
  readonly rawSrc: string;
  readonly cutoutSrc: string;
  readonly cutoutAspect?: number;
  readonly offsetXNorm: number;
  readonly offsetYNorm: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly opacity: number;
  readonly visible: boolean;
  readonly zIndex: number;
}

export interface OverlayDragPayload {
  readonly itemId?: string;
  readonly name: string;
  readonly category: string;
  readonly rawSrc: string;
  readonly brand?: string;
  readonly selectedSize?: string;
  readonly garmentLengthCm?: number;
  readonly garmentShoulderCm?: number;
  readonly garmentChestCm?: number;
  readonly sleeveLengthCm?: number;
}

export interface NormalizedOverlayBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly centerX: number;
  readonly bottom: number;
}

export interface ContainRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface StudioOverlayLayerInput {
  readonly itemId?: string;
  readonly name: string;
  readonly category: string;
  readonly rawSrc: string;
  readonly cutoutSrc?: string;
  readonly id?: string;
  readonly zIndex?: number;
}
