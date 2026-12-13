import { definePack, PackManifest } from "@freestyle/sdk";
import rawManifest from "../manifest.json";
import { HairAttributes, requiredDomains } from "./contracts";
import { feedback } from "./feedback";
import { fit } from "./fit";
import { usage } from "./usage";

const manifest = PackManifest.parse(rawManifest);

export {
  BangsType,
  CoreFaceShape,
  CrownHeight,
  HairAttributes,
  HairDensity,
  HairFaceShape,
  HairHeadFaceProfile,
  HairLayering,
  HairLength,
  HairlineType,
  HairTexture,
  HairVolume,
  HEAD_FACE_FIELDS,
  MaintenanceDifficulty,
  parseHairAttributes,
  parseHeadFaceProfile,
  requiredDomains,
} from "./contracts";
export { feedback, HAIR_FEEDBACK_OPTIONS, isNegativeHairFeedback } from "./feedback";
export { evaluateHairFit, fit, type HairFitInput } from "./fit";
export {
  evaluateDeterministicRules,
  FACE_SHAPE_LABEL,
  type RuleEvaluation,
  type RuleSignal,
} from "./rules";
export { usage } from "./usage";

export default definePack({
  manifest,
  pack: {
    id: "hair",
    requiredDomains: [...requiredDomains],
    attributeSchema: HairAttributes,
    fit,
    feedback,
    usage,
  },
});
