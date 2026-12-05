import {
  BodyDomain,
  defineCapability,
  defineModule,
  FootDomain,
  HandWristDomain,
  HeadFaceDomain,
  ModuleManifest,
  ProfileDomainId,
  ProfileView,
  type Repository,
  type SqlMigration,
  z,
} from "@freestyle/sdk";
import rawManifest from "../manifest.json";

const manifest = ModuleManifest.parse(rawManifest);

const SCHEMA_VERSION = 1;

const domainSchemas = {
  body: BodyDomain,
  foot: FootDomain,
  head_face: HeadFaceDomain,
  hand_wrist: HandWristDomain,
} satisfies Record<ProfileDomainId, z.ZodTypeAny>;

interface StoredDomainRow {
  readonly domain: string;
  readonly data: string;
}

const migrations: readonly SqlMigration[] = [
  {
    version: 1,
    up: [
      `CREATE TABLE IF NOT EXISTS profile_domains (
        domain TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        schema_version INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    ],
  },
];

async function readProfile(
  repository: Repository,
  domains?: readonly ProfileDomainId[],
): Promise<ProfileView> {
  const rows = await repository.all<StoredDomainRow>(
    "SELECT domain, data FROM profile_domains ORDER BY domain",
  );
  const wanted = domains && domains.length > 0 ? new Set<ProfileDomainId>(domains) : undefined;
  const view: ProfileView = {};
  for (const row of rows) {
    if (!Object.hasOwn(domainSchemas, row.domain)) {
      continue;
    }
    const domain = row.domain as ProfileDomainId;
    if (wanted && !wanted.has(domain)) {
      continue;
    }
    const parsed = domainSchemas[domain].parse(JSON.parse(row.data));
    Object.assign(view, { [domain]: parsed });
  }
  return view;
}

export default defineModule({
  manifest,
  migrations,
  register(registrar) {
    const repository = registrar.repository;

    registrar.capability(
      defineCapability({
        id: "profile.get",
        risk: "read",
        input: z.object({ domains: z.array(ProfileDomainId).min(1).optional() }).optional(),
        output: ProfileView,
        handler: async (input) => readProfile(repository, input?.domains),
      }),
    );

    registrar.capability(
      defineCapability({
        id: "profile.update",
        risk: "write",
        input: z.object({ domain: ProfileDomainId, data: z.unknown() }),
        output: ProfileView,
        handler: async (input, ctx) => {
          const parsed = domainSchemas[input.domain].safeParse(input.data);
          if (!parsed.success) {
            throw new Error(`profile_data_invalid:${input.domain}: ${parsed.error.message}`);
          }
          const updatedAt = ctx.now().toISOString();
          await repository.run(
            `INSERT INTO profile_domains (domain, data, schema_version, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(domain) DO UPDATE SET
               data = excluded.data,
               schema_version = excluded.schema_version,
               updated_at = excluded.updated_at`,
            [input.domain, JSON.stringify(parsed.data), SCHEMA_VERSION, updatedAt],
          );
          ctx.emit("ProfileUpdated", { domain: input.domain, at: updatedAt });
          return readProfile(repository);
        },
      }),
    );
  },
});
