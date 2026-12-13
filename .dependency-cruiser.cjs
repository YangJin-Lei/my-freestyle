/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "core-independent",
      severity: "error",
      from: { path: "^packages/core/" },
      to: { path: "^packages/", pathNot: "^packages/core/" },
    },
    {
      name: "modules-independent",
      severity: "error",
      from: { path: "^packages/module-([^/]+)/" },
      to: { path: "^packages/module-", pathNot: "^packages/module-$1/" },
    },
    {
      name: "packs-independent",
      severity: "error",
      from: { path: "^packages/pack-([^/]+)/" },
      to: { path: "^packages/pack-", pathNot: "^packages/pack-$1/" },
    },
    {
      name: "modules-and-packs-isolated",
      severity: "error",
      from: { path: "^packages/(module|pack)-" },
      to: { path: "^packages/(adapter|interface)-" },
    },
    {
      name: "module-pack-no-cross",
      severity: "error",
      from: { path: "^packages/module-" },
      to: { path: "^packages/pack-" },
    },
    {
      name: "web-contracts-only",
      severity: "error",
      from: { path: "^apps/web/" },
      to: {
        path: "^packages/",
        pathNot: "^packages/(core/src/(contracts\\.ts|models/)|fit-kit/src/)",
      },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)(node_modules|dist|coverage|\\.idea)/" },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default"],
    },
  },
};
