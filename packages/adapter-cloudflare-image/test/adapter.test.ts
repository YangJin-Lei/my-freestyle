import { describe, expect, it } from "vitest";
import { type CloudflareImageGeneratorOptions, createCloudflareImageGenerator } from "../src/index";

interface FetchCall {
  readonly url: string;
  readonly init?: RequestInit;
}

function fakeFetch(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): { calls: FetchCall[]; fetchImpl: typeof fetch } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return await handler(url, init);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function options(fetchImpl: typeof fetch): CloudflareImageGeneratorOptions {
  return {
    id: "cloudflare",
    label: "Cloudflare Workers AI",
    baseURL: "https://api.cloudflare.com/client/v4/accounts/demo/ai/",
    model: "@cf/black-forest-labs/flux-1-schnell",
    apiKey: "secret",
    fetch: fetchImpl,
  };
}

describe("createCloudflareImageGenerator", () => {
  it("调用 Workers AI 并解析 JSON 中的 base64 图片", async () => {
    const imageBase64 = Buffer.from("cloudflare-image").toString("base64");
    const { calls, fetchImpl } = fakeFetch(() =>
      Response.json({ result: { image: imageBase64 }, success: true }),
    );
    const generator = createCloudflareImageGenerator(options(fetchImpl));

    const images = await generator.generate({ prompt: "virtual try on", tier: 1 });

    expect(calls[0]?.url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/demo/ai/run/@cf/black-forest-labs/flux-1-schnell",
    );
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(body.prompt).toBe("virtual try on");
    expect(images).toEqual([{ mime: "image/png", base64: imageBase64 }]);
  });

  it("支持二进制图片响应", async () => {
    const { fetchImpl } = fakeFetch(
      () =>
        new Response(new Uint8Array([9, 8, 7]), {
          headers: { "content-type": "image/png" },
        }),
    );
    const generator = createCloudflareImageGenerator(options(fetchImpl));

    const images = await generator.generate({ prompt: "look", tier: 1 });

    expect(images[0]).toEqual({
      mime: "image/png",
      base64: Buffer.from([9, 8, 7]).toString("base64"),
    });
  });

  it("img2img 模型会把参考图转成字节数组", async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      Response.json({ result: { image: Buffer.from("x").toString("base64") } }),
    );
    const generator = createCloudflareImageGenerator({
      ...options(fetchImpl),
      model: "@cf/runwayml/stable-diffusion-v1-5-img2img",
    });

    await generator.generate({
      prompt: "hairstyle",
      references: [
        {
          id: "portrait",
          kind: "user_photo",
          uri: `data:image/png;base64,${Buffer.from([1, 2, 3]).toString("base64")}`,
        },
      ],
      tier: 1,
    });

    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(body.image).toEqual([1, 2, 3]);
  });

  it("非 2xx 响应转换为可读错误", async () => {
    const { fetchImpl } = fakeFetch(
      () =>
        new Response(JSON.stringify({ errors: [{ message: "quota exceeded" }], success: false }), {
          status: 429,
        }),
    );
    const generator = createCloudflareImageGenerator(options(fetchImpl));

    await expect(generator.generate({ prompt: "x", tier: 1 })).rejects.toThrow(/免费额度已用完/);
  });

  it("img2img 无权访问时自动回退到 flux 文生图", async () => {
    const imageBase64 = Buffer.from("fallback-image").toString("base64");
    const { calls, fetchImpl } = fakeFetch((url) => {
      if (url.endsWith("stable-diffusion-v1-5-img2img")) {
        return new Response(
          JSON.stringify({
            errors: [
              {
                message:
                  "Ai: This account is not allowed to access @cf/runwayml/stable-diffusion-v1-5-img2img.",
              },
            ],
            success: false,
          }),
          { status: 403 },
        );
      }
      return Response.json({ result: { image: imageBase64 } });
    });
    const generator = createCloudflareImageGenerator({
      ...options(fetchImpl),
      model: "@cf/runwayml/stable-diffusion-v1-5-img2img",
    });

    const images = await generator.generate({
      prompt: "virtual try on",
      references: [
        {
          id: "portrait",
          kind: "user_photo",
          uri: `data:image/png;base64,${Buffer.from([1, 2, 3]).toString("base64")}`,
        },
      ],
      tier: 1,
    });

    expect(calls).toHaveLength(2);
    expect(calls[1]?.url).toContain("flux-1-schnell");
    const fallbackBody = JSON.parse(String(calls[1]?.init?.body)) as Record<string, unknown>;
    expect(fallbackBody.image).toBeUndefined();
    expect(fallbackBody.prompt).toBe("virtual try on");
    expect(images).toEqual([{ mime: "image/png", base64: imageBase64 }]);
  });
});
