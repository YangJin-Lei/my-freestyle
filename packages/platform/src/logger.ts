import type { Logger } from "@freestyle/core";

export function createLogger(scope = "freestyle"): Logger {
  const write = (level: string, message: string, detail?: unknown): void => {
    const line = `${new Date().toISOString()} ${level} [${scope}] ${message}`;
    if (detail === undefined) {
      console.error(line);
    } else {
      console.error(line, detail);
    }
  };

  return {
    info: (message, detail) => write("info", message, detail),
    warn: (message, detail) => write("warn", message, detail),
    error: (message, detail) => write("error", message, detail),
  };
}
