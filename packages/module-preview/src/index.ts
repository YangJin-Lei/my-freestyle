import {
  type AssetStore,
  type Ctx,
  defineCapability,
  defineModule,
  type HistoryView,
  type ImageGenerator,
  type ImageRef,
  type JobStore,
  ModuleManifest,
  type ProfileView,
  type ProviderRuntime,
  type PurchaseRecord,
  z,
} from "@freestyle/sdk";
import rawManifest from "../manifest.json";
import { buildPrompt } from "./prompts";

const manifest = ModuleManifest.parse(rawManifest);

const SizeChartInputRow = z.object({
  label: z.string().min(1),
  measurements: z.record(z.string(), z.number().positive()),
});

const GenerateInput = z.object({
  scene: z.enum(["apparel", "hair", "outfit"]),
  subjectAssetId: z.string().min(1),
  purchaseId: z.string().min(1).optional(),
  referenceAssetIds: z.array(z.string().min(1)).max(8).default([]),
  itemNames: z.array(z.string().min(1)).max(16).default([]),
  itemCategories: z.array(z.string().min(1)).max(16).default([]),
  title: z.string().optional(),
  brand: z.string().optional(),
  sizeLabel: z.string().optional(),
  sizeChart: z.array(SizeChartInputRow).max(10).default([]),
  notes: z.string().optional(),
});

const PreviewStatus = z.object({
  configured: z.boolean(),
  provider: z.string().optional(),
  label: z.string().optional(),
  model: z.string().optional(),
  message: z.string().optional(),
});

const PreviewResult = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("succeeded"),
    assetId: z.string().min(1),
    url: z.string().min(1),
    mime: z.string().min(1),
    provider: z.string().min(1),
    label: z.string().optional(),
    prompt: z.string().min(1),
  }),
  z.object({
    status: z.literal("unconfigured"),
    message: z.string().min(1),
  }),
  z.object({
    status: z.literal("failed"),
    message: z.string().min(1),
  }),
]);

const UNCONFIGURED_MESSAGE =
  "未配置生图服务：在「设置」中填写生图 API Key，或配置 config.toml / 环境变量。";

const JobView = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  status: z.enum(["pending", "running", "succeeded", "failed"]),
  payload: z.unknown().optional(),
  result: z.unknown().optional(),
  attempts: z.number().int().min(0),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

const JobsResult = z.object({ jobs: z.array(JobView) });

async function loadReferences(assets: AssetStore, ids: readonly string[]): Promise<ImageRef[]> {
  const seen = new Set<string>();
  const references: ImageRef[] = [];
  for (const id of ids) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const asset = await assets.get(id);
    if (!asset) {
      throw new Error(`preview_asset_not_found:${id}`);
    }
    references.push({
      id,
      kind: "user_photo",
      uri: `data:${asset.info.mime};base64,${Buffer.from(asset.bytes).toString("base64")}`,
    });
  }
  return references;
}

export default defineModule({
  manifest,
  register(registrar) {
    const assets = registrar.ports.get<AssetStore>("AssetStore");
    if (!assets) {
      throw new Error("preview_asset_store_missing");
    }
    const runtime = registrar.ports.get<ProviderRuntime>("ProviderRuntime");
    const fixedGenerator = registrar.ports.get<ImageGenerator>("ImageGenerator");
    const jobStore = registrar.ports.get<JobStore>("JobStore");
    const currentGenerator = (): ImageGenerator | undefined =>
      runtime ? runtime.image() : fixedGenerator;

    registrar.capability(
      defineCapability({
        id: "preview.status",
        risk: "read",
        input: z.object({}).optional(),
        output: PreviewStatus,
        handler: () => {
          const generator = currentGenerator();
          return generator
            ? {
                configured: true,
                provider: generator.id,
                label: generator.label,
                model: generator.model,
              }
            : { configured: false, message: UNCONFIGURED_MESSAGE };
        },
      }),
    );

    const execute = async (
      input: z.infer<typeof GenerateInput>,
      ctx: Ctx,
    ): Promise<z.infer<typeof PreviewResult>> => {
      const generator = currentGenerator();
      if (!generator) {
        return { status: "unconfigured" as const, message: UNCONFIGURED_MESSAGE };
      }

      try {
        const profile = (await ctx.call("profile.get", {})) as ProfileView;
        let purchase: PurchaseRecord | undefined;
        if (input.purchaseId) {
          const history = (await ctx.call("history.list", {})) as HistoryView;
          purchase = history.purchases.find((record) => record.id === input.purchaseId);
          if (!purchase) {
            throw new Error(`preview_purchase_not_found:${input.purchaseId}`);
          }
        }

        const assetIds = [
          input.subjectAssetId,
          ...(purchase?.sizeAssetId ? [purchase.sizeAssetId] : []),
          ...input.referenceAssetIds,
        ];
        const references = await loadReferences(assets, assetIds);
        const prompt = buildPrompt({ ...input, purchase }, profile);
        const images = await generator.generate({ prompt, references, tier: 1 });
        const first = images[0];
        if (!first) {
          throw new Error("image_generation_empty");
        }

        const info = await assets.put(Buffer.from(first.base64, "base64"), first.mime);
        return {
          status: "succeeded" as const,
          assetId: info.id,
          url: info.url,
          mime: info.mime,
          provider: generator.id,
          label: generator.label,
          prompt,
        };
      } catch (error) {
        return {
          status: "failed" as const,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    };

    registrar.capability(
      defineCapability({
        id: "preview.generate",
        risk: "side_effect",
        input: GenerateInput,
        output: PreviewResult,
        handler: async (input, ctx) => {
          let jobId: string | undefined;
          if (jobStore) {
            try {
              const record = await jobStore.create("preview.generate", {
                scene: input.scene,
                purchaseId: input.purchaseId,
                itemNames: input.itemNames,
                title: input.title,
                brand: input.brand,
                sizeLabel: input.sizeLabel,
              });
              jobId = record.id;
              await jobStore.update(jobId, { status: "running" });
            } catch {
              jobId = undefined;
            }
          }

          const result = await execute(input, ctx);

          if (jobId && jobStore) {
            await jobStore
              .update(jobId, {
                status: result.status === "failed" ? "failed" : "succeeded",
                result,
              })
              .catch(() => undefined);
          }
          return result;
        },
      }),
    );

    registrar.capability(
      defineCapability({
        id: "preview.jobs",
        risk: "read",
        input: z.object({ limit: z.number().int().min(1).max(200).optional() }).optional(),
        output: JobsResult,
        handler: async (input) => {
          if (!jobStore) {
            return { jobs: [] };
          }
          return {
            jobs: [
              ...(await jobStore.list({
                kind: "preview.generate",
                limit: input?.limit ?? 20,
              })),
            ],
          };
        },
      }),
    );
  },
});
