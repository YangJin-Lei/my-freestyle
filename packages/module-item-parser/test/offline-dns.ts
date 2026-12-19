import { vi } from "vitest";

// Only used with simulated HTTP transports. The mirror journey also injects a
// Fetch stand-in and uses shop.example.com, which has no public DNS record.
vi.mock("node:dns/promises", () => ({
  lookup: async (host: string) =>
    host === "private.example.com"
      ? [{ address: "93.184.216.34" }, { address: "10.1.2.3" }]
      : [{ address: "93.184.216.34" }],
}));
