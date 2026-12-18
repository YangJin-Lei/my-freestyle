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

  it("removes a pale hem fringe and feathers the two surrounding alpha rows", () => {
    const width = 80;
    const data = createRgbaBuffer(width, 80, [250, 250, 250, 255]);
    paintRect(data, width, 15, 15, 64, 62, [72, 67, 61, 255]);
    paintRect(data, width, 15, 63, 64, 63, [215, 214, 214, 255]);
    const alpha = (y: number) => data[(y * width + 40) * 4 + 3];
    expect(processGarmentRgba(data, width, 80).shouldTrimAndKey).toBe(true);
    expect(alpha(63)).toBe(0);
    expect(alpha(62)).toBeGreaterThan(0);
    expect(alpha(62)).toBeLessThan(255);
    expect(alpha(61)).toBe(255);
  });

  it("keys a softly shaded neutral grey catalog backdrop around a dark jacket", () => {
    const width = 100;
    const data = createRgbaBuffer(width, 100, [192, 190, 191, 255]);
    paintRect(data, width, 0, 70, 99, 99, [186, 183, 185, 255]);
    paintRect(data, width, 15, 21, 84, 76, [75, 65, 50, 255]);
    paintRect(data, width, 15, 77, 84, 77, [152, 151, 152, 255]);
    expect(processGarmentRgba(data, width, 100).crop).toMatchObject({ width: 70, maxY: 76 });
    expect(data[(77 * width + 50) * 4 + 3]).toBe(0);
  });

  it("keeps light shoes against a darker floor in the stage portrait matte", () => {
    const width = 100;
    const data = createRgbaBuffer(width, 100, [192, 191, 192, 255]);
    paintRect(data, width, 0, 83, 99, 99, [157, 154, 153, 255]);
    paintRect(data, width, 32, 18, 67, 87, [59, 59, 54, 255]);
    paintRect(data, width, 34, 85, 49, 95, [207, 206, 205, 255]);
    const result = processGarmentRgba(data, width, 100, { allowShadedFloor: true });
    expect(result.shouldTrimAndKey).toBe(true);
    expect(data[(91 * width + 40) * 4 + 3]).toBe(255);
    expect(data[(91 * width + 24) * 4 + 3]).toBe(0);
  });

  it("纯白无轮廓空图导致前景占比过低时安全回退", () => {
    const width = 20;
    const height = 20;
    const data = createRgbaBuffer(width, height, [255, 255, 255, 255]);

    const res = processGarmentRgba(data, width, height);
    expect(res.shouldTrimAndKey).toBe(false);
  });

  it("纯白衣身+深色 Logo、米白衣+底边阴影、浅灰衣+暗边均安全回退原图，不抠穿只剩碎块", () => {
    const scenarios: Array<{
      name: string;
      garmentColor: readonly [number, number, number, number];
      detailRect: readonly [number, number, number, number];
      detailColor: readonly [number, number, number, number];
    }> = [
      {
        name: "纯白衣 + 深色 Logo",
        garmentColor: [255, 255, 255, 255],
        detailRect: [35, 32, 64, 46], // 30x15 (4.5%)
        detailColor: [30, 35, 45, 255],
      },
      {
        name: "米白衣 + 下缘阴影",
        garmentColor: [244, 239, 226, 255],
        detailRect: [25, 72, 74, 79],
        detailColor: [185, 180, 170, 255],
      },
      {
        name: "浅灰衣 + 侧边暗纹",
        garmentColor: [232, 232, 232, 255],
        detailRect: [20, 60, 49, 74],
        detailColor: [110, 110, 115, 255],
      },
    ];

    for (const s of scenarios) {
      const width = 100;
      const height = 100;
      const data = createRgbaBuffer(width, height, [253, 253, 253, 255]);
      // 60x60 浅色衣身 [20..79, 20..79]
      paintRect(data, width, 20, 20, 79, 79, s.garmentColor);
      // 局部深色 Logo / 阴影 / 暗边
      paintRect(
        data,
        width,
        s.detailRect[0],
        s.detailRect[1],
        s.detailRect[2],
        s.detailRect[3],
        s.detailColor,
      );

      const res = processGarmentRgba(data, width, height);
      expect(res.shouldTrimAndKey, s.name).toBe(false);
    }
  });

  it("深灰衣物在白底上正常裁切白边且保留完整 60x60 衣身", () => {
    const width = 100;
    const height = 100;
    const data = createRgbaBuffer(width, height, [252, 252, 252, 255]);
    paintRect(data, width, 20, 18, 79, 77, [75, 78, 82, 255]);

    const res = processGarmentRgba(data, width, height);
    expect(res.shouldTrimAndKey).toBe(true);
    expect(res.crop).toEqual({
      minX: 20,
      minY: 18,
      maxX: 79,
      maxY: 77,
      width: 60,
      height: 60,
    });
  });
});
