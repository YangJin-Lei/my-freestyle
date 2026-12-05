import { z } from "zod";

export const DataClass = z.enum([
  "body_metrics",
  "foot_metrics",
  "head_face_metrics",
  "photos",
  "face_biometrics",
  "purchase_history",
  "product_images",
]);
export type DataClass = z.infer<typeof DataClass>;
