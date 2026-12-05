import { defineCapability, defineModule, ModuleManifest, ProfileView, z } from "@freestyle/sdk";
import rawManifest from "../manifest.json";

const manifest = ModuleManifest.parse(rawManifest);

const getProfile = defineCapability({
  id: "profile.get",
  risk: "read",
  input: z.object({ domains: z.array(z.string()).optional() }).optional(),
  output: ProfileView,
  handler: () => ({}),
});

export default defineModule({
  manifest,
  register(registrar) {
    registrar.capability(getProfile);
  },
});
