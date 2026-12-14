import { describe, expect, it } from "vitest";
import { processGarmentRgba } from "./garmentTrim";

function createRgbaBuffer(
  width: number,
  height: number,
  fill: readonly [number, number, number, number],
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = fill[0];
    data[i * 4 + 1] = fill[1];
    data[i * 4 + 2] = fill[2];
    data[i * 4 + 3] = fill[3];
  }
  return data;
}

function paintRect(
  data: Uint8ClampedArray,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rgba: readonly [number, number, number, number],
) {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const idx = (y * width + x) * 4;
      data[idx] = rgba[0];
      data[idx + 1] = rgba[1];
      data[idx + 2] = rgba[2];
      data[idx + 3] = rgba[3];
    }
  }
}

describe("processGarmentRgba", () => {
  it("自动检测白底商品图紧凑包围盒、抠除边缘连通白底并保留衣物内部白色图案", () => {
    const width = 40;
    const height = 40;
    const data = createRgbaBuffer(width, height, [252, 252, 250, 255]);

    // 衣服外框（深色布料）：x=[10..29], y=[8..31]
    paintRect(data, width, 10, 8, 29, 31, [35, 45, 70, 255]);
    // 衣服内部白色印花：x=[16..23], y=[14..21]，不能被误抠
    paintRect(data, width, 16, 14, 23, 21, [255, 255, 255, 255]);

    const res = processGarmentRgba(data, width, height);
    expect(res.shouldTrimAndKey).toBe(true);
    expect(res.crop).toEqual({
      minX: 10,
      minY: 8,
      maxX: 29,
      maxY: 31,
      width: 20,
      height: 24,
    });

    // 外围白底已被透明化
    expect(data[3]).toBe(0);
    // 内部白色印花 alpha 依然为 255
    const innerWhiteIdx = (17 * width + 18) * 4;
    expect(data[innerWhiteIdx + 3]).toBe(255);
  });

  it("遇到复杂非纯色实拍背景时安全回退原图，不误抠前景", () => {
    const width = 20;
    const height = 20;
    const data = createRgbaBuffer(width, height, [145, 120, 95, 255]);
    paintRect(data, width, 5, 4, 14, 15, [210, 40, 40, 255]);

    const res = processGarmentRgba(data, width, height);
    expect(res.shouldTrimAndKey).toBe(false);
    expect(res.crop).toBeUndefined();
  });

  it("纯白无轮廓空图导致前景占比过低时安全回退", () => {
    const width = 20;
    const height = 20;
    const data = createRgbaBuffer(width, height, [255, 255, 255, 255]);

    const res = processGarmentRgba(data, width, height);
    expect(res.shouldTrimAndKey).toBe(false);
  });
});
