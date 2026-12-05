import { defineCapability, defineModule, HistoryView, ModuleManifest, z } from "@freestyle/sdk";
import rawManifest from "../manifest.json";

const manifest = ModuleManifest.parse(rawManifest);

const listHistory = defineCapability({
  id: "history.list",
  risk: "read",
  input: z.object({ category: z.string().optional() }).optional(),
  output: HistoryView,
  handler: () => ({ purchases: [], feedback: [] }),
});

export default defineModule({
  manifest,
  register(registrar) {
    registrar.capability(listHistory);
  },
});
