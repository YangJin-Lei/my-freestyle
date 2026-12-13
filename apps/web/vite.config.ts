import react from "@vitejs/plugin-react";
import { defineConfig, type ProxyOptions } from "vite";

const API_TARGET = process.env.VITE_API_TARGET?.trim() || "http://127.0.0.1:3456";

function createApiProxy(): ProxyOptions {
  return {
    target: API_TARGET,
    changeOrigin: true,
    configure(proxy) {
      proxy.on("error", (error, _req, res) => {
        if (!("writeHead" in res) || res.headersSent || res.writableEnded) {
          return;
        }
        const code = (error as NodeJS.ErrnoException).code;
        res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            error: "backend_unreachable",
            target: API_TARGET,
            code,
            message: `后端服务（${API_TARGET}）未启动或暂不可达，请使用根目录 pnpm dev 同时启动前后端。`,
          }),
        );
      });
    },
  };
}

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": createApiProxy(),
      "/healthz": createApiProxy(),
    },
  },
});
