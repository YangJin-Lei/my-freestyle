import { z } from "zod";

export const ProviderKind = z.enum(["image", "text", "video"]);
export type ProviderKind = z.infer<typeof ProviderKind>;

export const ProviderFlavor = z.enum(["openai", "cloudflare", "gemini", "openrouter"]);
export type ProviderFlavor = z.infer<typeof ProviderFlavor>;

export const ProviderMode = z.enum(["generations", "edits"]);
export type ProviderMode = z.infer<typeof ProviderMode>;

export const ProviderSource = z.enum(["settings", "config"]);
export type ProviderSource = z.infer<typeof ProviderSource>;

export const ProviderKeySource = z.enum(["settings", "env", "none"]);
export type ProviderKeySource = z.infer<typeof ProviderKeySource>;

export const ProviderView = z.object({
  id: z.string().min(1),
  kind: ProviderKind,
  label: z.string().min(1),
  baseURL: z.string(),
  model: z.string().min(1),
  flavor: ProviderFlavor,
  accountId: z.string().optional(),
  mode: ProviderMode,
  referenceField: z.string().min(1),
  size: z.string().optional(),
  quality: z.string().optional(),
  aspectRatio: z.string().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
  sharedText: z.boolean(),
  apiKeyEnv: z.string(),
  keySource: ProviderKeySource,
  keyMasked: z.string().optional(),
  configured: z.boolean(),
  source: ProviderSource,
  editable: z.boolean(),
  isDefault: z.boolean(),
});
export type ProviderView = z.infer<typeof ProviderView>;

export const SaveProviderInput = z.object({
  kind: ProviderKind,
  label: z.string().min(1),
  baseURL: z.string().optional(),
  model: z.string().min(1),
  flavor: ProviderFlavor.optional(),
  accountId: z.string().optional(),
  apiKey: z.string().optional(),
  clearApiKey: z.boolean().optional(),
  apiKeyEnv: z.string().optional(),
  mode: ProviderMode.optional(),
  referenceField: z.string().optional(),
  size: z.string().optional(),
  quality: z.string().optional(),
  aspectRatio: z.string().optional(),
  sharedText: z.boolean().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
  makeDefault: z.boolean().optional(),
});
export type SaveProviderInput = z.infer<typeof SaveProviderInput>;

export const ProviderTestResult = z.object({
  ok: z.boolean(),
  message: z.string(),
  status: z.number().int().optional(),
  models: z.array(z.string()).optional(),
});
export type ProviderTestResult = z.infer<typeof ProviderTestResult>;

export const ProviderListResponse = z.object({
  providers: z.array(ProviderView),
});
export type ProviderListResponse = z.infer<typeof ProviderListResponse>;

export const SetDefaultProviderInput = z.object({
  kind: ProviderKind,
  id: z.string().min(1).optional(),
});
export type SetDefaultProviderInput = z.infer<typeof SetDefaultProviderInput>;

export const ConfirmationRequest = z.object({
  capabilityId: z.string().min(1),
});
export type ConfirmationRequest = z.infer<typeof ConfirmationRequest>;

export const ConfirmationResponse = z.object({
  token: z.string().min(1),
});
export type ConfirmationResponse = z.infer<typeof ConfirmationResponse>;
