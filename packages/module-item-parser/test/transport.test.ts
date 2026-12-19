import "./offline-dns";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import { fetchHtmlSafely } from "../src/ssrf";

const seen = vi.hoisted(() => ({ ip: "", host: "" }));
vi.mock("node:https", () => ({
  request(
    url: URL,
    options: {
      lookup: (host: string, opts: object, done: (err: null, address: string) => void) => void;
    },
    callback: (res: Readable) => void,
  ) {
    seen.host = url.hostname;
    options.lookup(url.hostname, {}, (_err, ip) => {
      seen.ip = ip;
    });
    return Object.assign(new EventEmitter(), {
      destroy() {},
      end() {
        queueMicrotask(() =>
          callback(
            Object.assign(Readable.from([Buffer.from("ok")]), {
              rawHeaders: ["Content-Type", "text/html"],
              rawTrailers: [],
              statusCode: 200,
              statusMessage: "OK",
            }),
          ),
        );
      },
    });
  },
}));
it("原生 Fetch 维持 TLS 域名并固定已校验地址，无需联网", async () => {
  expect(
    await fetchHtmlSafely({
      rawUrl: "https://shop.example.com/item",
      fetchImpl: fetch,
      timeoutMs: 1200,
    }),
  ).toMatchObject({ ok: true, html: "ok" });
  expect(seen).toEqual({ ip: "93.184.216.34", host: "shop.example.com" });
});
