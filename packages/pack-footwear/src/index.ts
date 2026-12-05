import { definePack, PackManifest } from "@freestyle/sdk";
import rawManifest from "../manifest.json";
import { FootwearAttributes, requiredDomains } from "./contracts";
import { feedback } from "./feedback";
import { fit } from "./fit";
import { usage } from "./usage";

const manifest = PackManifest.parse(rawManifest);

export default definePack({
  manifest,
  pack: {
    id: "footwear",
    requiredDomains: [...requiredDomains],
    attributeSchema: FootwearAttributes,
    fit,
    feedback,
    usage,
  },
});
